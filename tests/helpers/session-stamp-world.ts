import type { DatabaseSync } from "node:sqlite";
import { insertProject } from "./project-rows.js";

const TIME = "2026-02-01T00:00:00.000Z";

/**
 * A non-empty database at any schema from 31: one project, three Sessions (`s1`, `s2`, `s3`), Evidence `e1` of `s1` and
 * `e2` of `s2`, and void records `a1` (target `s1`) and `a2` (target `e1`, of `s1`). Only base columns are written, so
 * it runs before migration 67 and after it.
 */
export function seedSessionStampWorld(db: DatabaseSync): void {
  const project = { id: "p1", name: "P1", root_path: "/fictional/p1", status: "tracked" };
  insertProject(db, { ...project, created_at: TIME, updated_at: TIME }, "as-written");
  for (const id of ["s1", "s2", "s3"]) {
    db.prepare(
      `INSERT INTO sessions (id, project_id, idempotency_key, title, summary, completed_at, status, created_at)
       VALUES (?, 'p1', ?, ?, 'Saved', ?, 'finalized', ?)`,
    ).run(id, `key-${id}`, `Session ${id}`, TIME, TIME);
  }
  for (const [id, sessionId] of [
    ["e1", "s1"],
    ["e2", "s2"],
  ] as const) {
    db.prepare(
      `INSERT INTO evidence (id, session_id, project_id, kind, reference, captured_at)
       VALUES (?, ?, 'p1', 'test', ?, ?)`,
    ).run(id, sessionId, `ref-${id}`, TIME);
  }
  insertVoidAudit(db, "a1", "session", "s1", "s1");
  insertVoidAudit(db, "a2", "evidence", "e1", "s1");
}

export function insertVoidAudit(
  db: DatabaseSync,
  id: string,
  targetType: "session" | "evidence",
  targetId: string,
  sessionId: string,
  action: "voided" | "restored" = "voided",
): void {
  db.prepare(
    `INSERT INTO void_audit (id, target_type, target_id, session_id, project_id, action, reason, occurred_at)
     VALUES (?, ?, ?, ?, 'p1', ?, 'Fictional reason.', ?)`,
  ).run(id, targetType, targetId, sessionId, action, TIME);
}

export const counterOf = (db: DatabaseSync): number =>
  (db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number }).data_revision;

/** Every Session's `change_seq`, by id (only on a schema from 67). */
export function changeSeqs(db: DatabaseSync): Record<string, number> {
  return Object.fromEntries(
    (
      db.prepare("SELECT id, change_seq FROM sessions ORDER BY id").all() as Array<{ id: string; change_seq: number }>
    ).map((row) => [row.id, row.change_seq]),
  );
}
