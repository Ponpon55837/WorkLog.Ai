import type {
  DecisionFollowUp,
  DecisionFollowUpPart,
  DecisionFollowUpState,
  DecisionUnknownReason,
} from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { CLEANUP_STANDS_SQL } from "./cleanup-evidence.js";
import { SESSION_STANDS_SQL } from "./validity.js";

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
 * The Session that closed an item no longer stands, or what a cleanup verdict closed it on. One a person accepted
 * (`web`, before schema 43) stands on that person.
 */
const CLOSER_GONE = `CASE WHEN e.actor_session_id IS NOT NULL THEN NOT ${SESSION_STANDS_SQL("a")}
    WHEN e.source <> 'web' AND v.id IS NOT NULL THEN NOT ${CLEANUP_STANDS_SQL("v")} ELSE 0 END`;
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

/** `followUpLevelSql` with the parts it is made of, as `readFollowUp` reads it; NULL for a decision no user asked for. */
export function followUpSql(d: string): string {
  return `CASE WHEN ${d}.origin = 'user_requested' THEN (
    SELECT json_array(${answerOf(d, `MAX(${levelOf(d)})`)}, json_group_array(json_array(
      ${levelOf(d)}, ${reasonOf(d)}, i.id, i.text, iif(${REVIEWED}, NULL, a.id), a.title))) FROM ${partsOf(d)}) END`;
}

type StoredPart = [number, DecisionUnknownReason, string | null, string | null, string | null, string | null];

export function readFollowUp(text: string): DecisionFollowUp {
  const [level, parts] = JSON.parse(text) as [number, StoredPart[]];
  return {
    ...followUpOfLevel(level),
    parts: parts.map(([at, reason, itemId, itemText, closerId, closerTitle]): DecisionFollowUpPart => ({
      state: STATE_OF_LEVEL[at]!,
      ...(at === LEVEL.unknown ? { reason } : {}),
      ...(itemId !== null && itemText !== null ? { itemId, text: itemText } : {}),
      ...(closerId !== null && closerTitle !== null && at !== LEVEL.open
        ? { closedBySession: { id: closerId, title: closerTitle } }
        : {}),
    })),
  };
}
