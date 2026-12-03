import type { DatabaseSync } from "node:sqlite";

/**
 * Runs `read` in one read transaction, so every statement of it sees the same database state: a page of several
 * statements is correct for the data at one moment. Inside a caller's transaction it runs in that one.
 */
export function inReadSnapshot<T>(db: DatabaseSync, read: () => T): T {
  if (db.isTransaction) return read();
  db.exec("BEGIN");
  try {
    return read();
  } finally {
    if (db.isTransaction) db.exec("COMMIT");
  }
}
