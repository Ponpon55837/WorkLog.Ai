import {
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  readStoredJsonTimes,
  readStoredTime,
  spellJsonTimesBack,
  TIME_COLUMNS,
  TIME_JSON_FIELDS,
  type ProjectDataRow,
  type ProjectDataTable,
  type RedactionSummary,
  type StoredJsonTimes,
  type TimeColumnEntry,
  type TimeJsonField,
} from "@work-intelligence/core";
import {
  MAX_PROJECT_DATA_VALUE_LENGTH,
  projectDataValueTooLongMessage,
  reportPresentationStateSchema,
} from "@work-intelligence/schema";
import { redactArchitectureDiagramSource } from "./diagram-source-redaction.js";
import { redactRow } from "./project-data-export.js";

interface StoredListIssue {
  path: (string | number)[];
  message: string;
}

/**
 * A stored time the file spelled another way, kept as the file's spelling only: of a column's time, or of each
 * respelled element's field in a JSON column. Never the column's text, which is unmasked in the file and as long as
 * the value (#659 merge red team M-1, M-2): `spelledBack` puts the spellings back into the stored text.
 */
type RespelledTime =
  | { readonly column: string; readonly entry: TimeColumnEntry; readonly spelling: string }
  | { readonly column: string; readonly field: TimeJsonField; readonly elements: StoredJsonTimes["respelled"] };

/** Per table and row id (`respelledKey`), the times `importedRow` respelled in that row. */
export type RespelledTimes = Map<string, readonly RespelledTime[]>;

export function respelledKey(table: ProjectDataTable, row: ProjectDataRow): string {
  return JSON.stringify([table, String(row.id)]);
}

/**
 * The stored text with the file's spellings of its respelled times put back, or undefined when `stored` no longer
 * holds their stored values. A function of the stored text, which is masked, so a hash carried over the respelling is
 * one over masked values: a 1.7 hash over text the current masker changes is not carried and turns stale (L-5).
 */
export function spelledBack(time: RespelledTime, stored: unknown): string | undefined {
  if (typeof stored !== "string") return undefined;
  if ("elements" in time) return spellJsonTimesBack(time.field, stored, time.elements);
  const read = readStoredTime(time.entry, time.spelling);
  return read.kind === "stored" && read.value === stored ? time.spelling : undefined;
}

/** What `importedRow` gives a file's row: the row to store, or why the import refuses it. */
export type ImportedRow =
  | {
      row: ProjectDataRow;
      redactions: RedactionSummary;
      instantsRewritten: number;
      /** Each column it respelled to a text, for the import to carry the hashes over (`carryTimeHashesOverRespelling`). */
      respelled: RespelledTime[];
      issue?: undefined;
    }
  | { issue: StoredListIssue };

/**
 * Stored lists an import writes in one spelling. The reads' byte bounds are derived from the compact form, so an
 * import stores a list of strings as `JSON.stringify` of its parsed array: whitespace a file added is gone, each string
 * keeps its value, order and repeats, and what every write stores is unchanged. A list with any other entry is kept as
 * the file has it, since re-serializing could change a number or an object's keys.
 *
 * An import may refuse a stored value only by a bound at or above the largest value any write path of any version
 * stores; otherwise it would refuse a file the product wrote. `sessions.changed_files_json` has no such bound (a
 * metadata merge adds to it with no total), so it is compacted and has no bound of its own here, only the 2,000,000
 * characters every stored value has (`storedRowIssue`); a read that meets a list above its load bound says so instead.
 */
const STORED_LISTS: Partial<Record<ProjectDataTable, string>> = {
  knowledge: "applies_to_json",
  knowledge_candidates: "applies_to_json",
  sessions: "changed_files_json",
};

/** Per table, its stored times (`TIME_COLUMNS`) and the stored times inside its JSON (`TIME_JSON_FIELDS`). */
const TABLE_TIMES = new Map<string, { columns: Array<[string, TimeColumnEntry]>; json: TimeJsonField[] }>(
  [...new Set([...Object.keys(TIME_COLUMNS), ...TIME_JSON_FIELDS.map((field) => field.table)])].map((table) => [
    table,
    {
      columns: Object.entries(TIME_COLUMNS[table] ?? {}),
      json: TIME_JSON_FIELDS.filter((field) => field.table === table),
    },
  ]),
);

/**
 * The row with its stored times in their stored value: the instant's one spelling, or by the column's entry NULL or the
 * kept empty text, and how many values that changed. The same function of the value alone as migration 57, so an old
 * file and the upgraded database of its source hold equal values, stored keys compare as text, newer-wins and "content
 * differs" compare instants, and importing the same old file again changes nothing. The same row when nothing changes.
 * The row checker has already refused a value with no stored value, so one it leaves stays for that refusal.
 */
function storedTimesForm(
  table: ProjectDataTable,
  row: ProjectDataRow,
): { row: ProjectDataRow; rewritten: number; respelled: RespelledTime[] } {
  const times = TABLE_TIMES.get(table);
  if (times === undefined) return { row, rewritten: 0, respelled: [] };
  let stored = row;
  let rewritten = 0;
  const respelled: RespelledTime[] = [];
  const set = (column: string, value: ProjectDataRow[string]) => {
    if (stored === row) stored = { ...row };
    stored[column] = value;
  };
  for (const [column, entry] of times.columns) {
    const value = row[column];
    if (typeof value !== "string") continue;
    const read = readStoredTime(entry, value);
    if (read.kind !== "stored" || read.value === value) continue;
    set(column, read.value);
    rewritten += 1;
    if (typeof read.value === "string") respelled.push({ column, entry, spelling: value });
  }
  for (const field of times.json) {
    const value = row[field.column];
    if (typeof value !== "string") continue;
    const read = readStoredJsonTimes(field, value);
    if (read.respelled.length === 0) continue;
    set(field.column, read.value);
    rewritten += read.respelled.length;
    respelled.push({ column: field.column, field, elements: read.respelled });
  }
  return { row: stored, rewritten, respelled };
}

/**
 * Redaction is not idempotent (a marker inside a URL is masked again), but it settles in at most three rounds as
 * measured (about 490,000 fuzzed rows and diagrams, red team round 6), so 8 only guards against a loop that never ends.
 */
const IMPORTED_FORM_ROUNDS = 8;

function parsedList(value: ProjectDataRow[string] | undefined): unknown[] | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function validPresentationState(value: ProjectDataRow[string] | undefined): boolean {
  if (typeof value !== "string") return false;
  try {
    return reportPresentationStateSchema.safeParse(JSON.parse(value)).success;
  } catch {
    return false;
  }
}

/** The row with its stored list in its one spelling; the same row when nothing changes. */
function compactStoredLists(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  const column = STORED_LISTS[table];
  if (column === undefined) return row;
  const value = row[column];
  const list = parsedList(value);
  if (list === undefined || !list.every((entry) => typeof entry === "string")) return row;
  const compact = JSON.stringify(list);
  return compact === value ? row : { ...row, [column]: compact };
}

/**
 * The row an import stores: `redacted` (the file's row after one redaction, which the caller counts) compacted, then
 * redacted and compacted again until redaction changes nothing. The result `y` is a fixed point: an export (which
 * redacts every row) writes `y` itself, so a row an import stored imports again as the same row. Undefined when it
 * has not settled within IMPORTED_FORM_ROUNDS; the import refuses that row. A row the first round left alone is
 * already a fixed point and costs nothing more.
 *
 * The loop exists only because redaction is not idempotent (#675). Delete it when 1.7.29 is merged into the integration
 * branch and #675's test is green there: `redactRow` returns the same row object, with a count of 0, the second time,
 * for every table (architecture diagrams included). Then this function becomes `compactStoredLists(table, redacted)`:
 * the loop, IMPORTED_FORM_ROUNDS and the unsettled refusal in storedRowIssue go.
 */
export function importedForm(
  table: ProjectDataTable,
  input: ProjectDataRow,
  redacted: ProjectDataRow,
): ProjectDataRow | undefined {
  let current = compactStoredLists(table, redacted);
  if (redacted === input && current === input) return input;
  for (let round = 1; round < IMPORTED_FORM_ROUNDS; round += 1) {
    const again = redactRow(table, current, redactArchitectureDiagramSource).row;
    if (again === current) return current;
    current = compactStoredLists(table, again);
  }
  return undefined;
}

/**
 * The one row pipeline of both import paths (the whole file and the stream), run on each row of the file as read, before
 * the stream sets any long value aside: stored times in their stored value (`storedTimesForm`), then redaction to its
 * fixed point (`importedForm`), then `storedRowIssue` on exactly the row that will be stored. `redactions` counts the
 * first redaction, as an export of the file's row would. The respelling runs first so that the refusal bounds see the
 * stored text: a respelled baseline lengthens a page's sections by seven characters each. `respelled` keeps the file's
 * spelling of each time respelled to a text (`spelledBack`).
 */
export function importedRow(table: ProjectDataTable, input: ProjectDataRow, index: number): ImportedRow {
  const timed = storedTimesForm(table, input);
  const redacted = redactRow(table, timed.row, redactArchitectureDiagramSource);
  const stored = importedForm(table, timed.row, redacted.row);
  const issue = storedRowIssue(table, stored, index);
  if (issue) return { issue };
  return {
    row: stored!,
    redactions: redacted.redactions,
    instantsRewritten: timed.rewritten,
    respelled: timed.respelled,
  };
}

/**
 * Why an import refuses the row it would store (`importedForm`'s result), or undefined. Three checks, all on the stored
 * value and none on the file's: a stored value is at most 2,000,000 characters and a report presentation's state is
 * valid (redaction lengthens a value, so the file's own check does not bound what is stored); appliesTo is at most 100
 * strings of at most 4,096 characters. A row that fails would fail the same check when its export is imported, so this
 * refuses nothing that could be exported and imported again. Within the appliesTo bound a compact list is below
 * MAX_STORED_APPLIES_TO_JSON_BYTES (every character at most a six-byte escape), so the reads load every list an import
 * stores. Together: every row an import stores exports and imports again as the same row.
 *
 * Exceptions, known and open (tests/redesign/open, phase 3, to close before 1.8.0): the rule "an import's refusal
 * bound is at least the largest value a write can store" does not hold for three resource bounds, so a write can store
 * what the product's own export then cannot import: 2,000,000 characters per value (a metadata merge or a summary
 * append has no total), 200,000 rows, and 100 levels of JSON nesting. Write-side appliesTo (V2) is open too.
 *
 * @internal test-only (the import paths call it through `importedRow`)
 */
export function storedRowIssue(
  table: ProjectDataTable,
  row: ProjectDataRow | undefined,
  index: number,
): StoredListIssue | undefined {
  if (row === undefined)
    return {
      path: ["tables", table, index],
      message: `tables.${table}[${index}] 遮蔽憑證後在 ${IMPORTED_FORM_ROUNDS} 輪內沒有穩定。`,
    };
  for (const [column, value] of Object.entries(row))
    if (typeof value === "string" && value.length > MAX_PROJECT_DATA_VALUE_LENGTH)
      return {
        path: ["tables", table, index, column],
        message: projectDataValueTooLongMessage(["tables", table, index, column]),
      };
  if (table === "report_presentations" && !validPresentationState(row.state_json))
    return {
      path: ["tables", table, index, "state_json"],
      message: `tables.${table}[${index}].state_json 遮蔽憑證之後不是有效的報告排版設定。`,
    };
  if (table !== "knowledge" && table !== "knowledge_candidates") return undefined;
  const value = row.applies_to_json;
  if (value === undefined || value === null) return undefined;
  const list = parsedList(value);
  if (
    list !== undefined &&
    list.length <= MAX_STORED_APPLIES_TO_ENTRIES &&
    list.every((entry) => typeof entry === "string" && entry.length <= MAX_STORED_APPLIES_TO_ENTRY_LENGTH)
  )
    return undefined;
  return {
    path: ["tables", table, index, "applies_to_json"],
    message: `tables.${table}[${index}].applies_to_json 必須是最多 ${MAX_STORED_APPLIES_TO_ENTRIES} 筆、每筆最多 ${MAX_STORED_APPLIES_TO_ENTRY_LENGTH.toLocaleString("en-US")} 字元的文字清單（遮蔽憑證之後計算）。`,
  };
}
