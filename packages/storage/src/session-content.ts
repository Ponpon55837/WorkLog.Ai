import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { originAndLeft } from "./decision-left.js";
import { drawnByPlace, finalizeDrawings } from "./finalize-drawings.js";
import { listItems } from "./outstanding-item-membership.js";
import { prepared } from "./prepared-statements.js";
import { hydrateRow } from "./project-data-spill.js";
import { parseWorkSummarySections } from "./stored-json.js";

/**
 * What a Session says beside its own columns: the drawings it was finalized with, and who made each decision it lists
 * (their words are in its summary). One text for one content, in a database and in a file: it is held over a write
 * (`holdSessionContent`), made into the first count (`first-versions.ts`) and compared by an import.
 */
export function sessionParts(drawn: string, origins: readonly unknown[]): string {
  return JSON.stringify([drawn, origins]);
}

/**
 * The decisions of a summary, by their places.
 * @internal test-only: exported for the tests that compare what each side of an import said.
 */
export function listedTexts(session: ProjectDataRow): string[] {
  const summary = hydrateRow(session).work_summary_json;
  return listItems(parseWorkSummarySections(typeof summary === "string" ? summary : null)?.decisions);
}

/**
 * The rows at the places the summary has, in its order. A row the summary has no place for says nothing.
 * @internal test-only: exported for the tests that compare what each side of an import said.
 */
export function listedDecisions(session: ProjectDataRow, decisions: readonly ProjectDataRow[]): ProjectDataRow[] {
  if (decisions.length === 0) return [];
  const places = listedTexts(session).length;
  return decisions
    .filter((row) => (row.retired_at ?? null) === null && Number(row.position) < places)
    .sort((left, right) => Number(left.position) - Number(right.position));
}

/** Who made each decision a Session lists, and what the Session says is left of it. */
export function listedOrigins(session: ProjectDataRow, decisions: readonly ProjectDataRow[]): unknown[] {
  return listedDecisions(session, decisions).map((row) => originAndLeft(row.origin, row.left_json));
}

/** What a Session with no drawing and no decision says beside its columns. */
export const NO_PARTS = sessionParts(drawnByPlace("", []), []);

/** What a decision says beside its words. */
const DECISION_PARTS = ["origin", "left_json"] as const;

/** `session` is the stored row, with its summary; `parts` leaves out what the database does not have yet. */
export function storedSessionParts(
  db: DatabaseSync,
  sessionId: string,
  session: ProjectDataRow,
  parts: readonly (typeof DECISION_PARTS)[number][] = DECISION_PARTS,
): string {
  const decisions = prepared(
    db,
    `SELECT position, retired_at, ${parts.join(", ")} FROM session_decisions WHERE session_id = ?`,
  );
  return sessionParts(
    finalizeDrawings(db, sessionId),
    listedOrigins(session, decisions.all(sessionId) as ProjectDataRow[]),
  );
}
