/**
 * How many Sessions wait for a Knowledge page. The kept state says it when it is that of the records in the reading
 * transaction; otherwise the same formulas over the records do, so a page that is read by itself always gives the exact
 * numbers.
 */
import type { DatabaseSync } from "node:sqlite";
import type { PageRow } from "./knowledge-page-row.js";
import { countReadable, KNOWLEDGE_PAGE_STATE } from "./projector/knowledge-page-state.js";
import { projectionReadState } from "./projector/read-gate.js";
import { idListJson } from "./query/single-candidate.js";

export interface PassedCounts {
  /** At or before the position and waiting again: they arrived late or came back. */
  late: number;
  /** Arrivals at or before the position that no file and no link ties to a source. */
  apart: number;
}

export interface KeptCounts extends PassedCounts {
  /** After the position; 0 for a page without one. */
  after: number;
  /** 1 when a section has a source to check. */
  stale: 0 | 1;
}

/** Whether the kept state of these projects is that of the records now. Call it in the transaction that reads the rows. */
function isKept(db: DatabaseSync, projectIds: readonly string[]): boolean {
  return projectionReadState(db, [KNOWLEDGE_PAGE_STATE], projectIds).completeness.state === "complete";
}

/** The counts of `rows` by page, or nothing while the kept state is not that of the records. Two seeks a page. */
export function keptCounts(db: DatabaseSync, rows: readonly PageRow[]): ReadonlyMap<string, KeptCounts> | undefined {
  if (!isKept(db, [...new Set(rows.map((row) => row.project_id))])) return undefined;
  const kept = db
    .prepare(
      `SELECT st.page_id, st.late, st.apart, st.stale, COALESCE(r.readable - st.seen - st.late, 0) AS after
       FROM json_each(?) ids
         CROSS JOIN knowledge_page_state st ON st.page_id = ids.value
         LEFT JOIN knowledge_page_projects r ON r.project_id = st.project_id`,
    )
    .all(idListJson(rows.map((row) => row.id))) as unknown as Array<KeptCounts & { page_id: string }>;
  return new Map(kept.map(({ page_id, ...counts }) => [page_id, counts]));
}

/** The counts the state of a page would hold, from the records. Cost: the Sessions its position has passed. */
export function passedNow(db: DatabaseSync, pageId: string): PassedCounts {
  const { rows } = KNOWLEDGE_PAGE_STATE.derive(db, { type: "knowledge_page", id: pageId });
  const [state] = rows.knowledge_page_state ?? [];
  return { late: Number(state?.late ?? 0), apart: Number(state?.apart ?? 0) };
}

/** R of a project: its readable Sessions. */
export function readableSessions(db: DatabaseSync, projectId: string): number {
  if (!isKept(db, [projectId])) return countReadable(db, projectId);
  const kept = db.prepare("SELECT readable FROM knowledge_page_projects WHERE project_id = ?").get(projectId);
  return (kept as { readable: number } | undefined)?.readable ?? 0;
}
