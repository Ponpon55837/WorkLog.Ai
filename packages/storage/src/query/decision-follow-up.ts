import type {
  DecisionFollowUp,
  DecisionFollowUpPart,
  DecisionFollowUpState,
  DecisionUnknownReason,
  KnowledgeSourceState,
} from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { CLEANUP_SOURCE_STATE_SQL, CLEANUP_STANDS_SQL } from "./cleanup-evidence.js";
import { SESSION_STANDS_SQL, SOURCE_STATE_SQL } from "./validity.js";

/**
 * How far a part of a decision is from done, in the order in which the largest part answers for the decision. `closed`
 * is a part someone other than the Session that made the decision found done; `said` has only that Session's word.
 */
const LEVEL = { said: 0, closed: 1, notNeeded: 2, unknown: 3, open: 4 } as const;

/** Nothing is left of a rule that is done, but it goes on: only a whole decision is one. */
const RULE = 5;

const STATE_OF_LEVEL: readonly DecisionFollowUpState[] = ["done", "done", "not_needed", "unknown", "open", "rule"];

/** A decision nobody spoke for is one part nobody spoke for. */
const NEVER_SAID = `'{"items":[null]}'`;

/**
 * The parts decision `d` left: each item (`i`) with the event that gave it its status (`e`) and who wrote that: a
 * Session (`a`) or a cleanup verdict (`v`).
 * An import keeps one side's status and both sides' events, so an event later than the row is of the side that lost.
 */
const partsOf = (d: string) => `json_each(COALESCE(${d}.left_json, ${NEVER_SAID}), '$.items') part
  LEFT JOIN ${throughIndex("sqlite_autoindex_outstanding_items_1", "i")}
    ON i.id = part.value AND i.source_session_id = ${d}.session_id
  LEFT JOIN ${throughIndex("idx_outstanding_item_events_item", "e")}
    ON e.item_id = i.id AND e.id = (
      SELECT latest.id FROM ${throughIndex("idx_outstanding_item_events_item", "latest")}
      WHERE latest.item_id = i.id AND latest.to_status = i.status AND latest.created_at <= i.updated_at
      ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1)
  LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "a")} ON a.id = e.actor_session_id
  LEFT JOIN ${throughIndex("sqlite_autoindex_outstanding_cleanup_proposals_1", "v")} ON v.id = e.cleanup_proposal_id`;

/**
 * What `e` rests on: a Session, the Sessions of a cleanup verdict, or neither where a person closed it. A verdict a
 * person accepted (`web`, before schema 43) rests on that person.
 */
const ofCloser = (session: string, verdict: string, neither: string) =>
  `CASE WHEN e.actor_session_id IS NOT NULL THEN ${session}
    WHEN e.source <> 'web' AND v.id IS NOT NULL THEN ${verdict} ELSE ${neither} END`;

const CLOSER_GONE = ofCloser(`NOT ${SESSION_STANDS_SQL("a")}`, `NOT ${CLEANUP_STANDS_SQL("v")}`, "0");
/** Apart from `CLOSER_GONE`, so that the levels and the counts parse no verification. */
const CLOSER_STATE = ofCloser(SOURCE_STATE_SQL("a"), CLEANUP_SOURCE_STATE_SQL("v"), "NULL");
/** A person closed it, or a cleanup review. */
const REVIEWED = "(e.source = 'web' OR e.cleanup_proposal_id IS NOT NULL)";
/**
 * They closed the item itself. An event that names a Session is that Session's work, also where a person edited its list
 * in the App: leaving a list tells nobody what became of the item.
 */
const DISMISSED = `(${REVIEWED} AND e.actor_session_id IS NULL)`;

const levelOf = (d: string) => `CASE
  WHEN i.status = 'pending' THEN ${LEVEL.open}
  WHEN e.id IS NULL OR (${CLOSER_GONE}) THEN ${LEVEL.unknown}
  WHEN i.status = 'completed' THEN
    CASE WHEN ${REVIEWED} OR e.actor_session_id <> ${d}.session_id THEN ${LEVEL.closed} ELSE ${LEVEL.said} END
  WHEN ${DISMISSED} THEN ${LEVEL.notNeeded}
  ELSE ${LEVEL.unknown} END`;

/** Why a part at `LEVEL.unknown` is there. */
const reasonOf = (d: string) => `CASE
  WHEN part.value IS NULL THEN 'unsaid'
  WHEN i.id IS NULL THEN 'missing'
  WHEN ${CLOSER_GONE} THEN 'voided'
  WHEN e.actor_session_id <> ${d}.session_id THEN 'replaced'
  ELSE 'dropped' END`;

/** The level of the decision whose parts' largest is `largest`. */
const answerOf = (d: string, largest: string) =>
  `CASE WHEN ${largest} > ${LEVEL.closed} THEN ${largest}
    WHEN json_extract(${d}.left_json, '$.rule') THEN ${RULE} ELSE COALESCE(${largest}, ${LEVEL.said}) END`;

/**
 * The level of the user's decision `d` now: `max` over what it left, and of nothing left `LEVEL.said`. It is read from
 * the rows each time and never stored. Two seeks an item, and one for the Session that closed it or, for a cleanup verdict, one
 * and two for each of its at most ten Sessions.
 */
export function followUpLevelSql(d: string): string {
  return `(SELECT ${answerOf(d, `MAX(${levelOf(d)})`)} FROM ${partsOf(d)})`;
}

/** The levels a state covers, for a condition on `followUpLevelSql`. */
export function levelsOfState(state: DecisionFollowUpState): number[] {
  return STATE_OF_LEVEL.flatMap((named, level) => (named === state ? [level] : []));
}

export function followUpOfLevel(level: number): Pick<DecisionFollowUp, "state" | "selfReported"> {
  return { state: STATE_OF_LEVEL[level]!, ...(level === LEVEL.said ? { selfReported: true } : {}) };
}

/** The state of the Session that made decision `d`, which alone answers for one that left nothing. */
const ownStateOf = (d: string) => `(SELECT ${SOURCE_STATE_SQL("own")}
    FROM ${throughIndex("sqlite_autoindex_sessions_1", "own")} WHERE own.id = ${d}.session_id)`;

/** `followUpLevelSql` with the parts it is made of, as `readFollowUp` reads it; NULL for a decision no user asked for. */
export function followUpSql(d: string): string {
  return `CASE WHEN ${d}.origin = 'user_requested' THEN (
    SELECT json_array(${answerOf(d, `MAX(${levelOf(d)})`)}, iif(COUNT(*) = 0, ${ownStateOf(d)}, NULL),
      json_group_array(json_array(${levelOf(d)}, ${reasonOf(d)}, i.id, i.text, iif(${REVIEWED}, NULL, a.id), a.title,
        ${CLOSER_STATE}))) FROM ${partsOf(d)}) END`;
}

type StoredState = KnowledgeSourceState | null;
type StoredPart = [
  level: number,
  reason: DecisionUnknownReason,
  itemId: string | null,
  itemText: string | null,
  closerId: string | null,
  closerTitle: string | null,
  closerState: StoredState,
];

/** A closer that does not stand has made the part unknown already, and what is open rests on nobody. */
function markOf(level: number, state: StoredState): Pick<DecisionFollowUpPart, "sourceState"> {
  const answered = level !== LEVEL.unknown && level !== LEVEL.open;
  return answered && state === "verification_failed" ? { sourceState: state } : {};
}

export function readFollowUp(text: string): DecisionFollowUp {
  const [level, ownState, stored] = JSON.parse(text) as [number, StoredState, StoredPart[]];
  const parts = stored.map(
    ([at, reason, itemId, itemText, closerId, closerTitle, closerState]): DecisionFollowUpPart => ({
      state: STATE_OF_LEVEL[at]!,
      ...(at === LEVEL.unknown ? { reason } : {}),
      ...(itemId !== null && itemText !== null ? { itemId, text: itemText } : {}),
      ...(closerId !== null && closerTitle !== null && at !== LEVEL.open
        ? { closedBySession: { id: closerId, title: closerTitle } }
        : {}),
      ...markOf(at, closerState),
    }),
  );
  const marked = parts.find(({ sourceState }) => sourceState)?.sourceState ?? ownState;
  return { ...followUpOfLevel(level), ...markOf(level, marked), parts };
}
