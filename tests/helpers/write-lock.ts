import { DatabaseSync } from "node:sqlite";

/** What `read` answers from the database on disk of `db` while another connection holds the write lock: no read catches up. */
export function whileWriteLocked<T>(db: DatabaseSync, read: () => T): T {
  const writer = new DatabaseSync(db.location()!);
  writer.exec("BEGIN IMMEDIATE");
  try {
    return read();
  } finally {
    writer.exec("ROLLBACK");
    writer.close();
  }
}
