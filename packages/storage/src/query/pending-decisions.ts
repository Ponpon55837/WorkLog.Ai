import { throughIndex } from "../database-schema.js";
import { LIVE_DECISION_SQL } from "./validity.js";
import { ofProject, perTrackedProject } from "./single-candidate.js";

const PENDING_INDEX = "idx_session_decisions_pending_project";

/**
 * The live pending Agent decisions (alias `d`) of the live Sessions (alias `s`) of the projects `walk` reads through
 * the partial pending index on (project, review status), each decision's Session joined by its key. The walk starts
 * at a JSON list, which has no statistics, so SQLite builds no Bloom filter on the Sessions. Cost: the pending
 * decisions of those projects and a Session seek per decision. The origin is the partial index's own condition.
 */
function pendingDecisionsSql(walk: string): string {
  return `FROM ${walk}
  CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = d.session_id
  WHERE d.origin = 'agent_autonomous' AND d.review_status = 'pending' AND ${LIVE_DECISION_SQL("d")}
    AND s.voided_at IS NULL`;
}

/** Of the tracked projects, one seek per project; `given` binds one project's id first (`perTrackedProject`). */
export function trackedPendingDecisionsSql(given: boolean): string {
  return pendingDecisionsSql(perTrackedProject(PENDING_INDEX, "d", given));
}

/** Of the outer row's project (`projectRef`), for a correlated count. */
export function projectPendingDecisionsSql(projectRef: string): string {
  return pendingDecisionsSql(ofProject(projectRef, PENDING_INDEX, "d"));
}

/**
 * Of those, the ones a review overturned (alias `i` the item, many per decision when several requests overturned it):
 * the project's overturned decision items through their partial index, each seeking the decision it names by key.
 * Cost: the project's overturned decision items and a decision and Session seek each.
 */
export function projectOverturnedPendingDecisionsSql(projectRef: string): string {
  return pendingDecisionsSql(`${ofProject(projectRef, "idx_agent_review_items_overturned", "i")}
    AND i.item_kind = 'decision' AND i.overturned_at IS NOT NULL
    CROSS JOIN ${throughIndex("sqlite_autoindex_session_decisions_1", "d")}
      ON d.id = i.item_id AND d.project_id = i.project_id`);
}
