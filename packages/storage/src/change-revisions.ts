import type { DatabaseSync } from "node:sqlite";
import { runReadTransaction } from "./sqlite-transaction.js";

/**
 * Which database a file holds and how far it has changed: every write raises a revision through the triggers, and a
 * restore gives the file a new `database_id`. Two equal readings mean nothing was written and nothing replaced the file
 * in between (a write that touches no table with a revision trigger is not seen).
 */
export interface ChangeRevisions {
  readonly databaseId: string;
  readonly dataRevision: number;
  readonly auditRevision: number;
}

export function readChangeRevisions(database: DatabaseSync): ChangeRevisions {
  const exists = database
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'change_revisions'")
    .get();
  if (!exists) return { databaseId: "", dataRevision: 0, auditRevision: 0 };
  const row = database
    .prepare(
      `SELECT database_id AS databaseId, data_revision AS dataRevision, audit_revision AS auditRevision
       FROM change_revisions WHERE singleton = 1`,
    )
    .get() as { databaseId?: string; dataRevision?: number; auditRevision?: number } | undefined;
  return {
    databaseId: String(row?.databaseId ?? ""),
    dataRevision: Number(row?.dataRevision ?? 0),
    auditRevision: Number(row?.auditRevision ?? 0),
  };
}

export function readDataRevision(db: DatabaseSync): number {
  const row = db.prepare("SELECT data_revision AS revision FROM change_revisions WHERE singleton = 1").get() as
    { revision?: number } | undefined;
  return Number(row?.revision ?? 0);
}

/**
 * Reads in a snapshot before a write, so that its cost is not paid under the write lock. The function it gives answers
 * the same while the data is as it was, and reads again once it is not: every table `read` looks at must raise
 * `data_revision`.
 */
export function readAhead<T>(db: DatabaseSync, read: () => T): () => T {
  const ahead = runReadTransaction(db, () => ({ revision: readDataRevision(db), value: read() }));
  return () => (readDataRevision(db) === ahead.revision ? ahead.value : read());
}
