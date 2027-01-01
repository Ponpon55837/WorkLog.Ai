import { storedCellSql } from "./stored-cell-sql.js";
import { CELLS } from "./stored-cells.js";
import { isTexts, readable } from "./stored-json.js";

const CHANGED_FILES = CELLS.sessions.changed_files_json;

/**
 * `isChangedFilesMetadataConfirmed` as SQL over two expressions (the list and the confirmed flag): 1 or 0, never NULL.
 * O(f), f the list's entries.
 */
export function changedFilesConfirmedSql(json: string, confirmed: string): string {
  return `CASE WHEN ${storedCellSql(json, CHANGED_FILES).certain}
    THEN NOT EXISTS (SELECT 1 FROM json_each(${json}) WHERE type <> 'text')
      AND (json_array_length(${json}) > 0 OR ${confirmed} IS 1)
    ELSE 0 END`;
}

export function isChangedFilesMetadataConfirmed(value: string | null, confirmed: number | undefined): boolean {
  const files = readable(CHANGED_FILES, value);
  return isTexts(files) && (files.length > 0 || confirmed === 1);
}
