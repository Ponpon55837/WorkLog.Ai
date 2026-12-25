import type { DatabaseSync } from "node:sqlite";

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
