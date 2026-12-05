import {
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  type ProjectDataRow,
  type ProjectDataTable,
} from "@work-intelligence/core";
import { redactArchitectureDiagramSource } from "./diagram-source-redaction.js";
import { redactRow } from "./project-data-export.js";

export interface StoredListIssue {
  path: (string | number)[];
  message: string;
}

/**
 * Stored lists an import writes in one spelling. The reads' byte bounds are derived from the compact form, so an
 * import stores a list of strings as `JSON.stringify` of its parsed array: whitespace a file added is gone, each string
 * keeps its value, order and repeats, and what every write stores is unchanged. A list with any other entry is kept as
 * the file has it, since re-serializing could change a number or an object's keys.
 *
 * An import may refuse a stored value only by a bound at or above the largest value any write path of any version
 * stores; otherwise it would refuse a file the product wrote. `sessions.changed_files_json` has no such bound (a
 * metadata merge adds to it with no total), so it is compacted and never refused here; a read that meets a list above
 * its load bound says so instead.
 */
const STORED_LISTS: Partial<Record<ProjectDataTable, string>> = {
  knowledge: "applies_to_json",
  knowledge_candidates: "applies_to_json",
  sessions: "changed_files_json",
};

/** Redaction is not idempotent (a marker inside a URL is masked again), but it settles in two rounds as measured. */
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
 * The loop exists only because redaction is not idempotent (#675). Once redaction is idempotent, this function becomes
 * `compactStoredLists(table, redacted)`: the loop, IMPORTED_FORM_ROUNDS and the unsettled refusal in storedRowIssue go.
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
 * Why an import refuses the row it would store (`importedForm`'s result), or undefined. appliesTo is checked here,
 * on the stored value, and nowhere before: at most 100 strings of at most 4,096 characters. Within that a compact list
 * is below MAX_STORED_APPLIES_TO_JSON_BYTES (every character at most a six-byte escape), so the reads load every list
 * an import stores, and every row an import stores passes this check again when its export is imported.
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
