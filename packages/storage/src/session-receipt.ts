import type { DatabaseSync } from "node:sqlite";

/**
 * The revision a Session write produces at the earliest. It is read before the row's own revision trigger runs, so a
 * Session committed after a reader took the current revision always compares greater than that revision.
 */
export const NEXT_RECEIPT_REVISION_SQL = "(SELECT data_revision + 1 FROM change_revisions WHERE singleton = 1)";

export function currentDataRevision(db: DatabaseSync): number {
  return (
    (
      db.prepare("SELECT data_revision AS revision FROM change_revisions WHERE singleton = 1").get() as
        { revision: number } | undefined
    )?.revision ?? 0
  );
}
