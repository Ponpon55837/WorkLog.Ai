import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { prepared } from "./prepared-statements.js";
import { NEXT_VERSION_SQL } from "./row-versions.js";

/** `finalizeSessionInputSchema.diagrams` allows no more. */
const MAX_FINALIZE_DIAGRAMS = 5;

/** What a drawing says. Whether it is void is a change of the diagram alone. */
const DRAWN_COLUMNS = ["title", "kind", "format_version", "source"] as const;

/** The keys of the diagrams a Session made under `madeUnder` can be finalized with, by their place in the request. */
export const finalizeDiagramKeys = (madeUnder: string): string[] =>
  Array.from({ length: MAX_FINALIZE_DIAGRAMS }, (_, index) => `${madeUnder}:diagram:${index}`);

/** One text per drawing: two rows with one text are drawn alike. */
export const drawnText = (row: ProjectDataRow): string =>
  JSON.stringify(DRAWN_COLUMNS.map((column) => row[column] ?? null));

/**
 * G(s): the drawings a Session was finalized with, by place. They are part of what the Session says, so a write here
 * that changes G(s) is a change of s (`holdSessionContent`, `database-redaction.ts`). A diagram attached by itself has a
 * key of its own and is no part of it.
 */
export function finalizeDrawings(db: DatabaseSync, sessionId: string): string {
  const rows = prepared(
    db,
    `SELECT ifnull(s.first_idempotency_key, s.idempotency_key) AS madeUnder, d.idempotency_key AS key,
       ${DRAWN_COLUMNS.map((column) => `d.${column}`).join(", ")}
     FROM session_diagrams d JOIN sessions s ON s.id = d.session_id WHERE d.session_id = ?`,
  ).all(sessionId) as Array<ProjectDataRow & { madeUnder: string; key: string }>;
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const places = rows.length === 0 ? [] : finalizeDiagramKeys(rows[0]!.madeUnder);
  return JSON.stringify(places.map((key) => (byKey.has(key) ? drawnText(byKey.get(key)!) : null)));
}

/**
 * Counts one change of a Session whose drawings alone changed. `before` is its vector at the start of the transaction:
 * where the text changed too, the triggers have counted it already.
 */
export function countDrawingsChanged(db: DatabaseSync, sessionId: string, before: string): void {
  prepared(db, `UPDATE sessions SET vv = ${NEXT_VERSION_SQL} WHERE id = ? AND vv = ?`).run(sessionId, before);
}

/** For a write that may change the drawings of any Session: call it before, and what it returns after. O(drawings). */
export function holdEveryDrawing(db: DatabaseSync): () => void {
  const digestOf = (sessionId: string) => createHash("sha256").update(finalizeDrawings(db, sessionId)).digest("base64");
  const held = (
    db.prepare("SELECT id, vv FROM sessions WHERE id IN (SELECT session_id FROM session_diagrams)").all() as Array<{
      id: string;
      vv: string;
    }>
  ).map(({ id, vv }) => ({ id, vv, drawn: digestOf(id) }));
  return () => {
    for (const { id, vv, drawn } of held) if (digestOf(id) !== drawn) countDrawingsChanged(db, id, vv);
  };
}
