import { decode } from "@work-intelligence/core";
import { storedCaseSql } from "./stored-cell-sql.js";
import { WHOLE_CHANGED_FILES } from "./stored-cells.js";
import { withoutWord } from "./stored-json.js";

/**
 * `isChangedFilesMetadataConfirmed` as SQL over two expressions (the list and the confirmed flag): 1 or 0, and
 * `unreadable`, by default 0, for a list nobody can read. O(f), f the list's entries.
 */
export function changedFilesConfirmedSql(json: string, confirmed: string, unreadable: "0" | "NULL" = "0"): string {
  const value = `(json_array_length(${json}) > 0 OR ${confirmed} IS 1)`;
  return storedCaseSql(json, WHOLE_CHANGED_FILES, { value, absent: "0", unreadable });
}

export function isChangedFilesMetadataConfirmed(value: string | null, confirmed: number | undefined): boolean {
  const files = withoutWord(decode(WHOLE_CHANGED_FILES, value), "again");
  return files !== undefined && (files.length > 0 || confirmed === 1);
}
