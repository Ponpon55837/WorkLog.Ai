import { Buffer } from "node:buffer";
import {
  MAX_STORED_APPLIES_TO_JSON_BYTES,
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
  type ProjectDataRow,
  type ProjectDataTable,
} from "@work-intelligence/core";

export interface StoredListIssue {
  path: (string | number)[];
  message: string;
}

/**
 * Stored lists an import writes in one spelling, with the byte bound the reads load them under. A read's bound is
 * derived from the compact form, so an import stores each list as `JSON.stringify` of its parsed array: whitespace a
 * file added is gone, entries keep their values, order and repeats, and what every write stores is unchanged.
 */
const STORED_LIST_BOUNDS: Partial<Record<ProjectDataTable, Readonly<Record<string, number>>>> = {
  knowledge: { applies_to_json: MAX_STORED_APPLIES_TO_JSON_BYTES },
  knowledge_candidates: { applies_to_json: MAX_STORED_APPLIES_TO_JSON_BYTES },
  sessions: { changed_files_json: MAX_STORED_CHANGED_FILES_JSON_BYTES },
};

function compactList(value: ProjectDataRow[string] | undefined): ProjectDataRow[string] | undefined {
  if (typeof value !== "string") return value;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value;
  }
  return Array.isArray(parsed) ? JSON.stringify(parsed) : value;
}

/** The row with its stored lists in their one spelling; the same row when nothing changes. Run after redaction. */
export function compactStoredLists(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  const bounds = STORED_LIST_BOUNDS[table];
  if (bounds === undefined) return row;
  let output: ProjectDataRow | undefined;
  for (const column of Object.keys(bounds)) {
    const value = row[column];
    const compact = compactList(value);
    if (compact === value) continue;
    output ??= { ...row };
    output[column] = compact as ProjectDataRow[string];
  }
  return output ?? row;
}

/** A compact list still above its read bound (only redaction can lengthen one that far): the file is refused. */
export function storedListIssue(
  table: ProjectDataTable,
  row: ProjectDataRow,
  index: number,
): StoredListIssue | undefined {
  const bounds = STORED_LIST_BOUNDS[table];
  if (bounds === undefined) return undefined;
  for (const [column, bound] of Object.entries(bounds)) {
    const value = row[column];
    if (typeof value !== "string" || value.length * 3 <= bound) continue;
    const bytes = Buffer.byteLength(value, "utf8");
    if (bytes <= bound) continue;
    return {
      path: ["tables", table, index, column],
      message: `tables.${table}[${index}].${column} 存成緊湊 JSON 後是 ${bytes.toLocaleString("en-US")} 位元組，超過上限 ${bound.toLocaleString("en-US")} 位元組。`,
    };
  }
  return undefined;
}
