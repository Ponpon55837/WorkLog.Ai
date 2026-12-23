import type { DatabaseSync } from "node:sqlite";

import { sessionNotInProgressSql } from "./session-repository.js";

/**
 * The revision a Session write produces at the earliest. It is read before the row's own revision trigger runs, so a
 * Session committed after a reader took the current revision always compares greater than that revision.
 */
export const NEXT_RECEIPT_REVISION_SQL = "(SELECT data_revision + 1 FROM change_revisions WHERE singleton = 1)";

/**
 * The one rule that moves `receipt_revision`, as an assignment of the `UPDATE sessions` that changes the row (the
 * right-hand side reads the row as it was): `move <=> (not visible and visible') or (visible' and completed_at' <
 * completed_at)`, visible = not voided and not in progress. A reader that took a revision before the write then lists the
 * row again when it became readable or moved earlier. O(1), no read of its own.
 *
 * `visibleAfter` and `completedAtAfter` are the SQL expressions (usually parameters) of the new values; with `?` they are
 * bound in the order they appear: `visibleAfter`, then `completedAtAfter`.
 */
export function receiptRevisionAssignment(visibleAfter: string, completedAtAfter: string): string {
  return `receipt_revision = CASE WHEN (${visibleAfter})
    AND (NOT (voided_at IS NULL AND ${sessionNotInProgressSql("")}) OR (${completedAtAfter}) < completed_at)
    THEN ${NEXT_RECEIPT_REVISION_SQL} ELSE receipt_revision END`;
}

export function currentDataRevision(db: DatabaseSync): number {
  return (
    (
      db.prepare("SELECT data_revision AS revision FROM change_revisions WHERE singleton = 1").get() as
        { revision: number } | undefined
    )?.revision ?? 0
  );
}
