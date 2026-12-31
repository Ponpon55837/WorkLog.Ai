import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow, ProjectDataValue } from "@work-intelligence/core";
import { prepared } from "./prepared-statements.js";
import { NEXT_VERSION_SQL, renewUnreadable } from "./row-versions.js";

/** `finalizeSessionInputSchema.diagrams` allows no more. */
const MAX_FINALIZE_DIAGRAMS = 5;

/** What a drawing says; of its void, whether there is one. */
export const DRAWN_COLUMNS = ["title", "kind", "format_version", "source", "void_reason", "voided_at"] as const;

/** The keys of the diagrams a Session made under `madeUnder` can be finalized with, by their place in the request. */
export const finalizeDiagramKeys = (madeUnder: string): string[] =>
  Array.from({ length: MAX_FINALIZE_DIAGRAMS }, (_, index) => `${madeUnder}:diagram:${index}`);

/** One text per drawing: two rows with one text are drawn alike. */
const drawnText = (row: ProjectDataRow): string =>
  JSON.stringify(
    DRAWN_COLUMNS.map((column) => (column === "voided_at" ? Boolean(row[column]) : (row[column] ?? null))),
  );

/**
 * G(s) of a Session made under `madeUnder`: each place that has a drawing, and what it says. One text for one G, in a
 * database and in a file: the first count of a Session is made from it (`first-versions.ts`).
 */
export function drawnByPlace(madeUnder: string, drawings: readonly ProjectDataRow[]): string {
  if (drawings.length === 0) return "[]";
  const byKey = new Map(drawings.map((row) => [row.idempotency_key, row]));
  return JSON.stringify(
    finalizeDiagramKeys(madeUnder).flatMap((key, place) =>
      byKey.has(key) ? [[place, drawnText(byKey.get(key)!)]] : [],
    ),
  );
}

/**
 * G(s): the drawings a Session was finalized with, by place. They are part of what the Session says, so a write here
 * that changes G(s) is a change of s (`holdSessionContent`, `database-redaction.ts`). A diagram attached by itself has a
 * key of its own and is no part of it.
 */
export function finalizeDrawings(db: DatabaseSync, sessionId: string): string {
  const rows = prepared(
    db,
    `SELECT ifnull(s.first_idempotency_key, s.idempotency_key) AS madeUnder, d.idempotency_key,
       ${DRAWN_COLUMNS.map((column) => `d.${column}`).join(", ")}
     FROM session_diagrams d JOIN sessions s ON s.id = d.session_id WHERE d.session_id = ?`,
  ).all(sessionId) as ProjectDataRow[];
  return drawnByPlace(String(rows[0]?.madeUnder), rows);
}

/**
 * Counts one change of a Session whose drawings or decisions alone changed. `before` is its vector at the start of the
 * transaction: where the text changed too, the triggers have counted it already.
 */
export function countContentChanged(db: DatabaseSync, sessionId: string, before: ProjectDataValue): void {
  renewUnreadable(db, "sessions", { column: "id", key: sessionId }, before);
  prepared(db, `UPDATE sessions SET vv = ${NEXT_VERSION_SQL} WHERE id = ? AND vv = ?`).run(sessionId, before);
}

/**
 * For a write to the drawings of one Session that moves no time of its content: call it before, and what it returns
 * after.
 */
export function holdDrawings(db: DatabaseSync, sessionId: string): () => void {
  const drawn = finalizeDrawings(db, sessionId);
  const { vv } = db.prepare("SELECT vv FROM sessions WHERE id = ?").get(sessionId) as { vv: string };
  return () => {
    if (finalizeDrawings(db, sessionId) !== drawn) countContentChanged(db, sessionId, vv);
  };
}

/**
 * For a write that may change the drawings of any Session: call it before, and what it returns after, which gives the
 * Sessions whose drawings changed. O(drawings).
 */
export function holdEveryDrawing(db: DatabaseSync): () => string[] {
  const digestOf = (sessionId: string) => createHash("sha256").update(finalizeDrawings(db, sessionId)).digest("base64");
  const held = (
    db.prepare("SELECT id, vv FROM sessions WHERE id IN (SELECT session_id FROM session_diagrams)").all() as Array<{
      id: string;
      vv: string;
    }>
  ).map(({ id, vv }) => ({ id, vv, drawn: digestOf(id) }));
  return () => {
    const changed = held.filter(({ id, drawn }) => digestOf(id) !== drawn);
    for (const { id, vv } of changed) countContentChanged(db, id, vv);
    return changed.map(({ id }) => id);
  };
}
