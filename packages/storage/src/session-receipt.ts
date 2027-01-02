import type { DatabaseSync } from "node:sqlite";

import { changedFilesConfirmedSql } from "./changed-files-confirmation.js";
import { sessionNotInProgressSql } from "./query/session-index-sql.js";

/**
 * The revision a Session write produces at the earliest. It is read before the row's own revision trigger runs, so a
 * Session committed after a reader took the current revision always compares greater than that revision.
 */
export const NEXT_RECEIPT_REVISION_SQL = "(SELECT data_revision + 1 FROM change_revisions WHERE singleton = 1)";

/**
 * The one rule that moves `receipt_revision`, as an assignment of the `UPDATE sessions` that changes the row (the
 * right-hand side reads the row as it was): `move <=> visible' and (not visible or completed_at' < completed_at or
 * F' != F)`, visible = not voided and not in progress, F = the set of changed files when the list is confirmed, else
 * unknown. A reader that took a revision before the write then lists the row again when it became readable, moved
 * earlier or names other files. O(1) with the list's text and flag unchanged, else O(f log f), f that row's files.
 *
 * `db:redact` masks neither the file list nor a page's stored basis, so it makes no Session a candidate and moves no
 * revision.
 *
 * `visibleAfter`, `completedAtAfter` and `filesAfter` are the SQL expressions (usually parameters) of the new values;
 * a write that leaves the list alone omits `filesAfter`. With `?` they are bound in the order they appear:
 * `visibleAfter`, `completedAtAfter`, then the list and its confirmed flag, each once.
 */
export function receiptRevisionAssignment(
  visibleAfter: string,
  completedAtAfter: string,
  filesAfter?: { json: string; confirmed: string },
): string {
  const filesChanged = filesAfter ? ` OR ${changedFilesDifferSql(filesAfter.json, filesAfter.confirmed)}` : "";
  return `receipt_revision = CASE WHEN (${visibleAfter})
    AND (NOT (voided_at IS NULL AND ${sessionNotInProgressSql("")}) OR (${completedAtAfter}) < completed_at${filesChanged})
    THEN ${NEXT_RECEIPT_REVISION_SQL} ELSE receipt_revision END`;
}

/**
 * `F' != F` in an `UPDATE sessions`: the same text and flag first, the two sets only when those differ. Of a list that
 * nobody can read it is possible, and that counts.
 */
function changedFilesDifferSql(json: string, confirmed: string): string {
  const before = changedFilesConfirmedSql("changed_files_json", "changed_files_confirmed", "NULL");
  const after = changedFilesConfirmedSql("next.json", "next.confirmed", "NULL");
  const onlyIn = (one: string, other: string) =>
    `EXISTS (SELECT value FROM json_each(${one}) EXCEPT SELECT value FROM json_each(${other}))`;
  return `(SELECT CASE
      WHEN next.json IS changed_files_json AND next.confirmed IS changed_files_confirmed THEN 0
      WHEN (${after}) IS NOT (${before}) OR (${after}) IS NULL THEN 1
      WHEN NOT (${after}) THEN 0
      ELSE ${onlyIn("next.json", "changed_files_json")} OR ${onlyIn("changed_files_json", "next.json")}
    END FROM (SELECT ${json} AS json, ${confirmed} AS confirmed) AS next)`;
}

export function currentDataRevision(db: DatabaseSync): number {
  return (
    (
      db.prepare("SELECT data_revision AS revision FROM change_revisions WHERE singleton = 1").get() as
        { revision: number } | undefined
    )?.revision ?? 0
  );
}
