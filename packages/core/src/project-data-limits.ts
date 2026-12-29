import { PROJECT_DATA_EXPORT_COLUMNS } from "./project-data-columns.js";

export const MAX_PROJECT_DATA_VALUE_LENGTH = 2_000_000;
// Far below what recursive consumers (JSON.stringify, zod, structured clone) can survive.
export const MAX_STORED_JSON_DEPTH = 100;
export const MAX_PROJECT_DATA_ROW_BYTES = 32 * 1024 * 1024;

const OTHER_VALUE_BYTES = 32;
/** The most bytes one UTF-16 unit takes in JSON: a control character or a lone surrogate, as `\u0001`. */
const MAX_JSON_BYTES_PER_UNIT = 6;

export interface ProjectDataExcess {
  /** Absent for the row as a whole (`bytes`). */
  readonly column?: string;
  readonly limit: "length" | "depth" | "bytes";
  readonly size: number;
  readonly max: number;
}

type Row = Readonly<Record<string, unknown>>;

/** The deepest nesting of `text`, by a linear scan outside strings; stops above `stop`. Safe before JSON.parse. */
function jsonTextDepth(text: string, stop: number): number {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (inString) {
      if (code === 0x5c) {
        index += 1; // A backslash escapes the next character, including a quote.
      } else if (code === 0x22) {
        inString = false;
      }
    } else if (code === 0x22) {
      inString = true;
    } else if (code === 0x5b || code === 0x7b) {
      depth += 1;
      if (depth > deepest) {
        deepest = depth;
        if (deepest > stop) return deepest;
      }
    } else if ((code === 0x5d || code === 0x7d) && depth > 0) {
      depth -= 1;
    }
  }
  return deepest;
}

export function jsonTextExceedsDepth(text: string, limit: number = MAX_STORED_JSON_DEPTH): boolean {
  return jsonTextDepth(text, limit) > limit;
}

/** `jsonTextExceedsDepth` of a parsed value, level by level: no recursion, and at most `limit` + 1 levels are read. */
export function jsonValueExceedsDepth(value: unknown, limit: number = MAX_STORED_JSON_DEPTH): boolean {
  let level: object[] = typeof value === "object" && value !== null ? [value] : [];
  for (let depth = 1; level.length > 0; depth += 1) {
    if (depth > limit) return true;
    const next: object[] = [];
    for (const container of level)
      for (const child of Array.isArray(container) ? (container as unknown[]) : Object.values(container))
        if (typeof child === "object" && child !== null) next.push(child);
    level = next;
  }
  return false;
}

/** Bytes of one UTF-16 unit that is not half of a pair, as JSON.stringify writes it. */
function jsonUnitBytes(code: number): number {
  if (code < 0x20) return code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6;
  if (code === 0x22 || code === 0x5c) return 2;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return code < 0xd800 || code > 0xdfff ? 3 : 6;
}

function isSurrogatePair(high: number, low: number): boolean {
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/** UTF-8 bytes of `JSON.stringify(text)`, without building it. */
function jsonStringBytes(text: string): number {
  let bytes = 2;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (isSurrogatePair(code, text.charCodeAt(index + 1))) {
      bytes += 4;
      index += 1;
    } else bytes += jsonUnitBytes(code);
  }
  return bytes;
}

/** M(row): the bytes of the row as JSON.stringify writes it, with a number or null counted as OTHER_VALUE_BYTES. */
function rowBytes(row: Row, columns: readonly string[]): number {
  return columns.reduce((sum, column) => {
    const value = row[column];
    return sum + column.length + 4 + (typeof value === "string" ? jsonStringBytes(value) : OTHER_VALUE_BYTES);
  }, 2);
}

/**
 * Every way `row` of `table` is over a limit of an import; empty for a row an import takes. A write, an export and an
 * import all ask here, so written ⊆ exported ⊆ imported:
 *
 *   over(row) = {v : |v| > V} ∪ {v ∈ *_json : depth(v) > D} ∪ {row : M(row) > R}
 *
 * |v| is in UTF-16 units. M is at least the bytes written, so an import that fills in a missing value or counts more
 * redactions does not lift a row over R. Linear, and no copy of the row.
 */
export function projectDataRowExcess(table: keyof typeof PROJECT_DATA_EXPORT_COLUMNS, row: Row): ProjectDataExcess[] {
  const columns: readonly string[] = PROJECT_DATA_EXPORT_COLUMNS[table];
  const excess: ProjectDataExcess[] = [];
  let units = 0;
  for (const column of columns) {
    const value = row[column];
    if (typeof value !== "string") continue;
    units += value.length;
    if (value.length > MAX_PROJECT_DATA_VALUE_LENGTH)
      excess.push({ column, limit: "length", size: value.length, max: MAX_PROJECT_DATA_VALUE_LENGTH });
    if (column.endsWith("_json") && jsonTextExceedsDepth(value))
      excess.push({
        column,
        limit: "depth",
        size: jsonTextDepth(value, Number.POSITIVE_INFINITY),
        max: MAX_STORED_JSON_DEPTH,
      });
  }
  // A row whose text could not reach the limit even if every unit were escaped is not measured.
  if (units * MAX_JSON_BYTES_PER_UNIT + columns.length * 64 > MAX_PROJECT_DATA_ROW_BYTES) {
    const size = rowBytes(row, columns);
    if (size > MAX_PROJECT_DATA_ROW_BYTES) excess.push({ limit: "bytes", size, max: MAX_PROJECT_DATA_ROW_BYTES });
  }
  return excess;
}
