import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { finalizeDiagramKeys } from "./diagram-service.js";
import type { PlannedSession } from "./project-data-decision-sets.js";
import { hydrateRow } from "./project-data-spill.js";

/**
 * The diagrams a Session was finalized with stand for one request, so an import takes them with the text that wins, as
 * a whole set: those of the side that lost go. A diagram attached by itself has a key of its own and is merged alone.
 */
export interface DiagramSetPlan {
  /** Rows of the file that must not be written: the local text stays, and its set with it. */
  keepIds: ReadonlySet<string>;
  /** Local rows of a text that lost: they are deleted before the file's are written. */
  removed: ReadonlySet<string>;
}

export const NO_DIAGRAM_SETS: DiagramSetPlan = { keepIds: new Set(), removed: new Set() };

interface LocalSet {
  keys: ReadonlySet<unknown>;
  /** The local row under each of them. */
  ids: Map<unknown, string>;
}

const CONTENT = ["title", "kind", "format_version", "source"] as const;

function localSets(db: DatabaseSync, sessionIds: readonly string[]): Map<string, LocalSet> {
  const rows = db
    .prepare(
      `SELECT s.id AS sessionId, ifnull(s.first_idempotency_key, s.idempotency_key) AS madeUnder,
              d.id, d.idempotency_key AS key
         FROM sessions s LEFT JOIN session_diagrams d ON d.session_id = s.id
        WHERE s.id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(sessionIds)) as Array<{ sessionId: string; madeUnder: string; id: string | null; key: string }>;
  const sets = new Map<string, LocalSet>();
  for (const { sessionId, madeUnder, id, key } of rows) {
    const set = sets.get(sessionId) ?? { keys: new Set(finalizeDiagramKeys(madeUnder)), ids: new Map() };
    sets.set(sessionId, set);
    if (id !== null && set.keys.has(key)) set.ids.set(key, id);
  }
  return sets;
}

/**
 * Per row of the file with a finalize key of a Session that is here:
 *
 *   the file's Session won     it replaces the local copy; every local row of the set without a copy in the file goes
 *   the two are the same       a row missing here comes in, unless another row holds its place
 *   the local Session stays    the local set stays: no row of the file comes in
 *
 * A row that both sides hold stands by the counts of its own changes. Only where the Session is listed for a person does
 * the local copy stay unasked: its drawings are part of that question. A row the import refuses replaces none. O(m) for
 * m rows.
 */
export function planDiagramSets(
  db: DatabaseSync,
  fileRows: readonly ProjectDataRow[],
  sessions: readonly PlannedSession[],
  storedRows: ReadonlyMap<string, ProjectDataRow>,
  issueOf: (row: ProjectDataRow) => string | undefined,
): DiagramSetPlan {
  const outcomes = new Map(sessions.map(({ row, disposition }) => [String(row.id), disposition]));
  const won = [...outcomes].flatMap(([id, disposition]) => (disposition === "update" ? [id] : []));
  const sets = localSets(db, [...new Set([...won, ...fileRows.map((row) => String(row.session_id))])]);
  const removed = new Set(won.flatMap((id) => [...(sets.get(id)?.ids.values() ?? [])]));
  const keepIds = new Set<string>();
  for (const row of fileRows) {
    const id = String(row.id);
    const sessionId = String(row.session_id);
    const set = sets.get(sessionId);
    if (!set?.keys.has(row.idempotency_key)) continue;
    const outcome = outcomes.get(sessionId);
    const stored = storedRows.get(id);
    removed.delete(id);
    if (issueOf({ ...row }) !== undefined) {
      removed.delete(set.ids.get(row.idempotency_key) ?? id);
      continue;
    }
    if (stored) {
      const file = hydrateRow(row);
      if (outcome === "conflict" && CONTENT.some((column) => file[column] !== stored[column])) keepIds.add(id);
    } else if (outcome !== "update" && (outcome !== "skip" || set.ids.has(row.idempotency_key))) {
      keepIds.add(id);
    }
  }
  return { keepIds, removed };
}

export function applyDiagramSets(db: DatabaseSync, { removed }: DiagramSetPlan): void {
  if (removed.size === 0) return;
  db.prepare("DELETE FROM session_diagrams WHERE id IN (SELECT value FROM json_each(?))").run(
    JSON.stringify([...removed]),
  );
}
