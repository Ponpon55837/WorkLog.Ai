import type { DatabaseSync } from "node:sqlite";
import { foldForSearch } from "@work-intelligence/core";
import { parseChangedFiles as parseTextList } from "./stored-json.js";

/** Each cap is above the largest row the write limits allow in UTF-8, so only a hand-written row is skipped. */
export const KNOWLEDGE_SEARCH_ROW_BYTES = 256 * 1024;
export const SESSION_SEARCH_ROW_BYTES = 4 * 1024 * 1024;
export const PATH_SEARCH_ROW_BYTES = 4 * 1024;
export const LIST_SEARCH_CHARGE_FUNCTION = "wi_list_search_charge";
const LIST_SEARCH_MORE_FUNCTION = "wi_list_search_more";
const LIST_SEARCH_MORE_AGAIN_FUNCTION = "wi_list_search_more_again";
const LIST_SEARCH_REFUSED_FUNCTION = "wi_list_search_refused";
const RECORD_HOLDS_FUNCTION = "wi_record_holds";

export interface ListSearchScan {
  readonly termCount: number;
  readonly maxRowBytes: number;
  overBound: number;
  charged: number;
  rowsCharged: number;
  bytesCharged: number;
  rowsMeasured: number;
}

/** @internal test-only */
export interface ListSearchScanProbe {
  maxRowBytes?: number;
  scans: ListSearchScan[];
}

const registered = new WeakSet<DatabaseSync>();
let activeScan: ListSearchScan | undefined;
let scanProbe: ListSearchScanProbe | undefined;

/** One scan is active at a time; runListSearchScan saves and restores this with the scan. */
let lastKey: unknown;
let lastLength = 0;
let lastMore: number | undefined;
let lastRefused = false;
function grant(scan: ListSearchScan, length: number, checks: number): void {
  scan.charged += (length + checks) * scan.termCount;
  scan.rowsCharged += checks;
  scan.bytesCharged += length;
}

function chargeRow(bytes: unknown, key?: unknown): number {
  const scan = activeScan;
  if (!scan) return 1;
  const length = typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  lastLength = length;
  if (key !== undefined && key !== null) {
    lastKey = key;
    lastMore = undefined;
    lastRefused = length > scan.maxRowBytes;
  }
  if (length > scan.maxRowBytes) {
    scan.overBound += 1;
    return 0;
  }
  grant(scan, length, 1);
  return 1;
}

function checkMore(scan: ListSearchScan, more: number): number {
  if (lastLength + more > scan.maxRowBytes) {
    scan.overBound += 1;
    return 0;
  }
  grant(scan, more, 0);
  return 1;
}

function chargeMore(bytes: unknown, key: unknown): number {
  const scan = activeScan;
  if (!scan) return 1;
  const more = typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  scan.rowsMeasured += 1;
  // Only reachable after chargeRow granted this row; without its record the row is refused rather than guessed.
  if (key === null || key === undefined || lastKey !== key) {
    scan.overBound += 1;
    return 0;
  }
  lastMore = more;
  return checkMore(scan, more);
}

function countRefused(key: unknown): number {
  const scan = activeScan;
  if (!scan) return 0;
  if (lastKey !== key || !lastRefused) {
    lastKey = key;
    lastMore = undefined;
    lastRefused = true;
    scan.overBound += 1;
  }
  return 0;
}

function chargeMoreAgain(key: unknown): number | null {
  const scan = activeScan;
  if (!scan) return 1;
  if (lastMore === undefined || key === null || lastKey !== key) return null;
  return checkMore(scan, lastMore);
}

let askedWords: unknown;
let askedTerms: string[] = [];

/** Where the first word that none of the texts holds is in `terms`, or -1 when they hold every word. */
const firstMissing = (folded: readonly string[], terms: readonly string[]): number =>
  terms.findIndex((term) => !folded.some((text) => text.includes(term)));

/** The row's charge covers the first word compared with it; each word after that is charged the same again. */
function answerRecord(missing: number): number {
  const more = missing < 0 ? askedTerms.length - 1 : missing;
  if (activeScan && more > 0) grant(activeScan, lastLength * more, more);
  return missing < 0 ? 1 : 0;
}

/**
 * 1 when each word of the JSON list `words` is in one of the columns, of which those past the first `texts` are JSON
 * lists. In JSON without a backslash each value stands as it is: a record whose columns as written lack a word is
 * answered without its lists being read, and the values of a folded list are the folded values.
 */
function recordHolds(words: unknown, texts: unknown, ...columns: unknown[]): number {
  if (askedWords !== words) {
    askedWords = words;
    askedTerms = parseTextList(String(words));
  }
  const stored = columns.map((column) => (typeof column === "string" ? column : ""));
  const escaped = stored.some((column) => column.includes("\\"));
  const written = escaped ? stored : stored.map(foldForSearch);
  const absent = escaped ? -1 : firstMissing(written, askedTerms);
  if (absent >= 0) return answerRecord(absent);
  const values = written.flatMap((column, index) => (index < Number(texts) ? column : parseTextList(column)));
  return answerRecord(firstMissing(escaped ? values.map(foldForSearch) : values, askedTerms));
}

/**
 * SQL for whether a record holds every word of the JSON list bound to its `?`, each in a column of `texts` or in a value
 * of a stored JSON list of `lists`. One call reads the record once for all the words, and compares the values
 * themselves: JSON writes a quote or a backslash in a value as two characters.
 */
export function recordHoldsSql(texts: readonly string[], lists: readonly string[]): string {
  return `${RECORD_HOLDS_FUNCTION}(${["?", texts.length, ...texts, ...lists].join(", ")})`;
}

/** Called when the store opens the database: SQLite refuses to define a function while a statement is active. */
export function registerListSearchFunctions(db: DatabaseSync): void {
  if (registered.has(db)) return;
  db.function(LIST_SEARCH_CHARGE_FUNCTION, { deterministic: false, varargs: true }, chargeRow);
  db.function(LIST_SEARCH_MORE_FUNCTION, { deterministic: false }, chargeMore);
  db.function(LIST_SEARCH_MORE_AGAIN_FUNCTION, { deterministic: false }, chargeMoreAgain);
  db.function(LIST_SEARCH_REFUSED_FUNCTION, { deterministic: false }, countRefused);
  db.function(RECORD_HOLDS_FUNCTION, { deterministic: true, varargs: true }, recordHolds);
  registered.add(db);
}

export function listSearchRowGuard(keySql: string, cheapBytesSql: string, index: number, maxRowBytes: number): string {
  if (index === 0) return `${LIST_SEARCH_CHARGE_FUNCTION}(${cheapBytesSql}, ${keySql})`;
  return `((${cheapBytesSql}) <= ${Math.floor(maxRowBytes)} OR ${LIST_SEARCH_REFUSED_FUNCTION}(${keySql}))`;
}

export function listSearchRowCap(maxRowBytes: number): number {
  return scanProbe?.maxRowBytes ?? maxRowBytes;
}

/** COALESCE evaluates its second argument only when the first is NULL, so later words reuse the recorded sum. */
export function listSearchMoreGuard(keySql: string, moreBytesSql: string): string {
  return `COALESCE(${LIST_SEARCH_MORE_AGAIN_FUNCTION}(${keySql}), ${LIST_SEARCH_MORE_FUNCTION}(${moreBytesSql}, ${keySql}))`;
}

/** @internal test-only */
export function setListSearchScanProbe(probe: ListSearchScanProbe | undefined): void {
  scanProbe = probe;
}

/** The records a warning counts, when the list has more than one page: a sum over its pages would count some twice. */
const COUNTED_RECORDS = {
  list: " This counts the whole list, later pages included, so do not add theirs; total leaves out any match in them.",
  page: " This counts this page only; a first page that gave total already counted them.",
} as const;

/** `next` is the read that finds what this one skipped, when there is one. */
export function listSearchOverBoundWarning(
  scan: Pick<ListSearchScan, "overBound" | "maxRowBytes">,
  next = "",
  counted?: keyof typeof COUNTED_RECORDS,
): string | undefined {
  if (scan.overBound === 0) return undefined;
  return `${scan.overBound} ${scan.overBound === 1 ? "record is" : "records are"} longer than the ${Math.round(scan.maxRowBytes / 1024)} KB a search reads per record and ${scan.overBound === 1 ? "was" : "were"} not searched, so the results may be incomplete.${counted ? COUNTED_RECORDS[counted] : ""}${next}`;
}

/** The longest warning `listSearchOverBoundWarning` can write: what a budgeted page reserves before it reads. */
export function widestOverBoundWarning(maxRowBytes: number, next?: string): string {
  const widest = { overBound: Number.MAX_SAFE_INTEGER, maxRowBytes };
  const forms = (["list", "page"] as const).map((counted) => listSearchOverBoundWarning(widest, next, counted)!);
  return forms.reduce((longest, form) => (form.length > longest.length ? form : longest));
}

/** The SQL must guard each word's test with `CASE WHEN wi_list_search_charge(<bytes>) THEN … ELSE 0 END`. */
export function runListSearchScan<T>(
  db: DatabaseSync,
  termCount: number,
  run: (scan: ListSearchScan) => T,
  maxRowBytes: number,
): { value: T; scan: ListSearchScan } {
  registerListSearchFunctions(db);
  const scan: ListSearchScan = {
    termCount: Math.max(1, termCount),
    maxRowBytes: listSearchRowCap(maxRowBytes),
    overBound: 0,
    charged: 0,
    rowsCharged: 0,
    bytesCharged: 0,
    rowsMeasured: 0,
  };
  scanProbe?.scans.push(scan);
  const previous = { scan: activeScan, key: lastKey, length: lastLength, more: lastMore, refused: lastRefused };
  activeScan = scan;
  lastKey = undefined;
  lastMore = undefined;
  lastRefused = false;
  try {
    return { value: run(scan), scan };
  } finally {
    activeScan = previous.scan;
    lastKey = previous.key;
    lastLength = previous.length;
    lastMore = previous.more;
    lastRefused = previous.refused;
  }
}
