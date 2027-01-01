import { decode } from "@work-intelligence/core";
import { storedCellSql } from "./stored-cell-sql.js";
import { CELLS } from "./stored-cells.js";
import { isTexts, withoutWord } from "./stored-json.js";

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

/** A list nobody can read, or one that holds an entry that is no text, as the record marks it: 1 or 0. O(f). */
export function changedFilesUnreadableSql(json: string): string {
  const { certain, unreadable } = storedCellSql(json, CHANGED_FILES);
  return `CASE WHEN ${certain} THEN EXISTS (SELECT 1 FROM json_each(${json}) WHERE type <> 'text') ELSE ${unreadable} END`;
}

export function isChangedFilesMetadataConfirmed(value: string | null, confirmed: number | undefined): boolean {
  const files = withoutWord(decode(CHANGED_FILES, value), "again");
  return isTexts(files) && (files.length > 0 || confirmed === 1);
}
