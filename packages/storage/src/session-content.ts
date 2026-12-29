import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { drawnByPlace, finalizeDrawings } from "./finalize-drawings.js";
import { prepared } from "./prepared-statements.js";

/**
 * What a Session says beside its own columns: the drawings it was finalized with, and who made each decision it lists
 * (their words are in its summary). One text for one content, in a database and in a file: it is held over a write
 * (`holdSessionContent`), made into the first count (`first-versions.ts`) and compared by an import.
 */
export function sessionParts(drawn: string, decisions: readonly ProjectDataRow[]): string {
  return JSON.stringify([drawn, listedOrigins(decisions)]);
}

/** Who made each decision a Session lists, in the order of the list. */
export function listedOrigins(decisions: readonly ProjectDataRow[]): unknown[] {
  return decisions
    .filter((row) => (row.retired_at ?? null) === null)
    .sort((left, right) => Number(left.position) - Number(right.position))
    .map((row) => row.origin);
}

/** What a Session with no drawing and no decision says beside its columns. */
export const NO_PARTS = sessionParts(drawnByPlace("", []), []);

export function storedSessionParts(db: DatabaseSync, sessionId: string): string {
  const decisions = prepared(db, "SELECT position, origin, retired_at FROM session_decisions WHERE session_id = ?");
  return sessionParts(finalizeDrawings(db, sessionId), decisions.all(sessionId) as ProjectDataRow[]);
}
