import { throughIndex } from "../database-schema.js";

/*
 * Who gave an outstanding item `i` the status it has on this computer (#747). An import keeps one side's row and both
 * sides' events, so the newest event may be of the side that lost, and two computers may each write one in one instant.
 *
 *   cur(i)        = { e : e.to = status(i) ∧ e.t = max{ e'.t : e'.to = status(i) ∧ e'.t ≤ updated(i) } }
 *   closedBy(i)   = the one kind all of cur(i) are of, else none
 *   applied(S,i)  ⟺ ∃ e ∈ cur(i) : e is S's, as an Agent
 *   reopened(S,i) ⟺ i is pending ∧ ∃ w ∈ cur(i) : w is a person's ∧ S closed i before w
 */

/** Whether event `e` is in cur(i): one seek of the item's events, the later ones skipped. */
export const currentEventSql = (e: string): string => `${e}.item_id = i.id AND ${e}.to_status = i.status
  AND ${e}.created_at = (
    SELECT newest.created_at FROM ${throughIndex("idx_outstanding_item_events_item", "newest")}
    WHERE newest.item_id = i.id AND newest.to_status = i.status AND newest.created_at <= i.updated_at
    ORDER BY newest.created_at DESC LIMIT 1)`;

/** Web edits record the Session as actor but are a person's decision, so only source = 'agent' counts as the Session. A nextSteps removal by the source Session is always not_needed; its own later completion is a resolve like any other Session's. */
const KIND_SQL = `CASE
    WHEN e.cleanup_proposal_id IS NOT NULL THEN 'cleanup_review'
    WHEN e.source = 'migration' THEN 'migration'
    WHEN e.source = 'agent' AND e.actor_session_id IS i.source_session_id AND e.to_status = 'not_needed' THEN 'source_session'
    WHEN e.source = 'agent' THEN 'later_session'
    ELSE 'user' END`;

export const CLOSED_BY_SQL = `CASE WHEN i.status = 'pending' THEN NULL ELSE (
  SELECT iif(MIN(${KIND_SQL}) = MAX(${KIND_SQL}), MIN(${KIND_SQL}), NULL)
  FROM ${throughIndex("idx_outstanding_item_events_item", "e")} WHERE ${currentEventSql("e")}) END`;

/**
 * The closed items `i` with applied(S, i), a row for each event; the Session's own events drive the read. Binds the id
 * of S. An Agent closes only what is pending, and the index holds just those events.
 */
export const APPLIED_ITEMS_SQL = `${throughIndex("idx_outstanding_item_events_actor", "e")}
  CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_items_1", "i")} ON i.id = e.item_id
  WHERE e.actor_session_id = ? AND e.source = 'agent' AND e.from_status = 'pending' AND ${currentEventSql("e")}`;

/** reopened(S, i). Binds the id of S. */
export const REOPENED_SQL = `(i.status = 'pending' AND EXISTS (
  SELECT 1 FROM ${throughIndex("idx_outstanding_item_events_item", "opening")}
  WHERE ${currentEventSql("opening")} AND opening.source = 'web' AND EXISTS (
    SELECT 1 FROM ${throughIndex("idx_outstanding_item_events_item", "closing")}
    WHERE closing.item_id = i.id AND closing.created_at < opening.created_at AND closing.actor_session_id = ?
      AND closing.source = 'agent' AND closing.from_status = 'pending')))`;
