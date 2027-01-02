import type { ClosingDoubt, ItemClosing, OutstandingItemClosedBy } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { shownVerification, type StoredVerificationState } from "../session-verification.js";
import { CLEANUP_HANGS_ON_SQL, CLEANUP_STANDS_SQL } from "./cleanup-evidence.js";
import { SESSION_STANDS_SQL, SESSION_VERIFICATION_SQL } from "./validity.js";

/*
 * Who gave an outstanding item `i` the status it has on this computer (#747). An import keeps one side's row and both
 * sides' events, so the newest event may be of the side that lost, and two computers may each write one in one instant.
 *
 *   cur(i)        = { e : e.to = status(i) ∧ e.t = max{ e'.t : e'.to = status(i) ∧ e'.t ≤ updated(i) } }
 *   closedBy(i)   = the one kind all of cur(i) are of, else `unknown`
 *   closer(i)     = the one Session all of cur(i) name, where closedBy(i) is a kind that names one, else none
 *   applied(S,i)  ⟺ ∃ e ∈ cur(i) : e is S's, as an Agent
 *   hangs(S,i)    ⟺ ∃ e ∈ cur(i) : e rests on a cleanup verdict that S is evidence of, whose other evidence all stands
 *   reopened(S,i) ⟺ i is pending ∧ ∃ w ∈ cur(i) : w is a person's ∧ S closed i before w
 */

/** Whether event `e` is in cur(i): one seek of the item's events, the later ones skipped. */
export const currentEventSql = (e: string): string => `${e}.item_id = i.id AND ${e}.to_status = i.status
  AND ${e}.created_at = (
    SELECT newest.created_at FROM ${throughIndex("idx_outstanding_item_events_item", "newest")}
    WHERE newest.item_id = i.id AND newest.to_status = i.status AND newest.created_at <= i.updated_at
    ORDER BY newest.created_at DESC LIMIT 1)`;

/** Web edits record the Session as actor but are a person's decision, so only source = 'agent' counts as the Session. A nextSteps removal by the source Session is always not_needed, and only its own word says that it completed an item. */
const KIND_SQL = `CASE
    WHEN e.cleanup_proposal_id IS NOT NULL THEN 'cleanup_review'
    WHEN e.source = 'migration' THEN 'migration'
    WHEN e.source = 'agent' AND e.actor_session_id IS NULL THEN 'unknown'
    WHEN e.source = 'agent' AND e.actor_session_id = i.source_session_id
      THEN iif(e.to_status = 'completed', 'self_reported', 'source_session')
    WHEN e.source = 'agent' THEN 'later_session'
    ELSE 'user' END`;

/** closedBy(i) over the rows of cur(i); without a row nothing equals. */
const AGREED_KIND_SQL = `iif(MIN(${KIND_SQL}) = MAX(${KIND_SQL}), MIN(${KIND_SQL}), 'unknown')`;

/** closedBy(i), NULL for a pending item. */
export const CLOSED_BY_SQL = `CASE WHEN i.status = 'pending' THEN NULL ELSE (SELECT ${AGREED_KIND_SQL}
  FROM ${throughIndex("idx_outstanding_item_events_item", "e")} WHERE ${currentEventSql("e")}) END`;

/** Who wrote event `e`: a Session (`a`) or a cleanup verdict (`v`), each where it is stored. */
export const CLOSERS_JOIN_SQL = `LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "a")} ON a.id = e.actor_session_id
  LEFT JOIN ${throughIndex("sqlite_autoindex_outstanding_cleanup_proposals_1", "v")} ON v.id = e.cleanup_proposal_id`;

/**
 * What `e` rests on: a Session, the Sessions of a cleanup verdict, or neither where a person closed it. A verdict a
 * person accepted (`web`, before schema 43) rests on that person.
 */
export const ofCloser = (session: string, verdict: string, neither: string): string =>
  `CASE WHEN e.actor_session_id IS NOT NULL THEN ${session}
    WHEN e.source <> 'web' AND v.id IS NOT NULL THEN ${verdict} ELSE ${neither} END`;

export const CLOSER_GONE_SQL = ofCloser(`NOT ${SESSION_STANDS_SQL("a")}`, `NOT ${CLEANUP_STANDS_SQL("v")}`, "0");

/** What `readClosing` reads, NULL for a pending item. A value of a closer is that of any of its events, as they name one. */
export const CLOSING_SQL = `CASE WHEN i.status = 'pending' THEN NULL ELSE (
  SELECT json_array(${AGREED_KIND_SQL}, MIN(${KIND_SQL}) <> MAX(${KIND_SQL}), MAX(${CLOSER_GONE_SQL}),
    iif(MIN(e.actor_session_id) = MAX(e.actor_session_id), MIN(e.actor_session_id), NULL),
    MIN(a.title), MIN(a.completed_at), MIN(iif(a.id IS NULL, NULL, ${SESSION_VERIFICATION_SQL("a")})),
    iif(MIN(v.id) = MAX(v.id), MIN(v.kind), NULL), MIN(v.evidence_count))
  FROM ${throughIndex("idx_outstanding_item_events_item", "e")} ${CLOSERS_JOIN_SQL} WHERE ${currentEventSql("e")}) END`;

type StoredClosing = [
  closedBy: OutstandingItemClosedBy,
  kindsDisagree: 0 | 1 | null,
  gone: 0 | 1 | null,
  closerId: string | null,
  title: string | null,
  completedAt: string | null,
  state: StoredVerificationState | null,
  verdict: "resolution" | "acknowledged" | null,
  evidenceCount: number | null,
];

/** Whether an item closed so has a Session to name. */
const namesCloser = (closedBy: OutstandingItemClosedBy) => closedBy === "later_session" || closedBy === "self_reported";

/** Why the record does not name a closer that still stands. What the closer verified is no part of it. */
function doubtOf([closedBy, kindsDisagree, gone, closerId, title]: StoredClosing): ClosingDoubt | undefined {
  if (kindsDisagree || (namesCloser(closedBy) && closerId === null)) return "several";
  if (closedBy === "unknown") return "no_event";
  if (namesCloser(closedBy) && title === null) return "closer_not_here";
  return gone && (namesCloser(closedBy) || closedBy === "cleanup_review") ? "voided" : undefined;
}

export function readClosing(text: string | null | undefined): ItemClosing {
  if (text === null || text === undefined) return {};
  const stored = JSON.parse(text) as StoredClosing;
  const [closedBy, , , id, title, completedAt, state, verdict, evidenceCount] = stored;
  const closingDoubt = doubtOf(stored);
  return {
    closedBy,
    ...(namesCloser(closedBy) && id !== null && title !== null && completedAt !== null && state !== null
      ? { closedBySession: { id, title, completedAt, ...shownVerification(state) } }
      : {}),
    ...(closedBy === "cleanup_review" && verdict !== null
      ? { closedByReview: { acknowledged: verdict === "acknowledged", evidenceCount: evidenceCount ?? 0 } }
      : {}),
    ...(closingDoubt ? { closingDoubt } : {}),
  };
}

/**
 * The closed items `i` with applied(S, i), a row for each event; the Session's own events drive the read. Binds the id
 * of S. An Agent closes only what is pending, and the index holds just those events.
 */
export const APPLIED_ITEMS_SQL = `${throughIndex("idx_outstanding_item_events_actor", "e")}
  CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_items_1", "i")} ON i.id = e.item_id
  WHERE e.actor_session_id = ? AND e.source = 'agent' AND e.from_status = 'pending' AND ${currentEventSql("e")}`;

/** The closed items `i` with hangs(S, i), a row for each event; the evidence S is (`piece`) drives the read. Binds the id of S. */
export const HANGING_ITEMS_SQL = `${throughIndex("idx_outstanding_cleanup_evidence_session", "piece")}
  CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_cleanup_proposals_1", "v")} ON v.id = piece.proposal_id
  CROSS JOIN ${throughIndex("idx_outstanding_item_events_cleanup_proposal", "e")} ON e.cleanup_proposal_id = v.id
  CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_items_1", "i")} ON i.id = e.item_id
  WHERE piece.session_id = ? AND ${currentEventSql("e")}
    AND ${ofCloser("0", CLEANUP_HANGS_ON_SQL("v", "piece.session_id"), "0")}`;

/** reopened(S, i). Binds the id of S. */
export const REOPENED_SQL = `(i.status = 'pending' AND EXISTS (
  SELECT 1 FROM ${throughIndex("idx_outstanding_item_events_item", "opening")}
  WHERE ${currentEventSql("opening")} AND opening.source = 'web' AND EXISTS (
    SELECT 1 FROM ${throughIndex("idx_outstanding_item_events_item", "closing")}
    WHERE closing.item_id = i.id AND closing.created_at < opening.created_at AND closing.actor_session_id = ?
      AND closing.source = 'agent' AND closing.from_status = 'pending')))`;
