import type {
  DecisionFollowUp,
  DecisionFollowUpPart,
  DecisionFollowUpState,
  DecisionUnknownReason,
  KnowledgeSourceState,
} from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import { CLEANUP_SOURCE_STATE_SQL } from "./cleanup-evidence.js";
import { CLOSER_GONE_SQL, CLOSERS_JOIN_SQL, currentEventSql, ofCloser } from "./closing-event.js";
import { SOURCE_STATE_SQL } from "./validity.js";
import { CELLS } from "../stored-cells.js";
import { storedCellSql } from "../stored-cell-sql.js";

/**
 * How far a part of a decision is from done, in the order in which the largest part answers for the decision. `closed`
 * is a part someone other than the Session that made the decision found done; `said` has only that Session's word.
 */
const LEVEL = { said: 0, closed: 1, notNeeded: 2, unknown: 3, open: 4 } as const;

/** Nothing is left of a rule that is done, but it goes on: only a whole decision is one. */
const RULE = 5;

const STATE_OF_LEVEL: readonly DecisionFollowUpState[] = ["done", "done", "not_needed", "unknown", "open", "rule"];

const LEFT = CELLS.session_decisions.left_json;

/** Whether what a decision left is certainly an object with its list of items. */
const readsLeftSql = (json: string) =>
  `(CASE WHEN ${storedCellSql(json, LEFT).certain} THEN json_type(${json}, '$.items') IS 'array' ELSE 0 END)`;

/** Whether anything is stored of what a decision left. */
const saysLeftSql = (json: string) =>
  `(${storedCellSql(json, LEFT).certain} OR ${storedCellSql(json, LEFT).unreadable})`;

/** Whether something is stored of what decision `d` left and nobody can read it; its level is then that of `unknown`. */
export const isLeftUnreadableSql = (d: string): string =>
  `(${saysLeftSql(`${d}.left_json`)} AND NOT ${readsLeftSql(`${d}.left_json`)})`;

/** A decision nobody spoke for is one part nobody spoke for; so is one of which nobody can read what it left. */
const NEVER_SAID = `'{"items":[null]}'`;

/**
 * The parts decision `d` left: each item (`i`) with each event that gave it its status (`e`: `closing-event.ts`) and
 * who wrote that: a Session (`a`) or a cleanup verdict (`v`). Two computers that close an item in one instant leave two,
 * and the least sure of them answers.
 */
const partsOf = (
  d: string,
) => `json_each(CASE WHEN ${readsLeftSql(`${d}.left_json`)} THEN ${d}.left_json ELSE ${NEVER_SAID} END, '$.items') part
  LEFT JOIN ${throughIndex("sqlite_autoindex_outstanding_items_1", "i")}
    ON i.id = part.value AND i.source_session_id = ${d}.session_id
  LEFT JOIN ${throughIndex("idx_outstanding_item_events_item", "e")}
    ON ${currentEventSql("e")}
  ${CLOSERS_JOIN_SQL}`;

/** Apart from `CLOSER_GONE_SQL`, so that the levels and the counts parse no verification. */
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
  WHEN e.id IS NULL OR (${CLOSER_GONE_SQL}) THEN ${LEVEL.unknown}
  WHEN i.status = 'completed' THEN
    CASE WHEN ${REVIEWED} OR e.actor_session_id <> ${d}.session_id THEN ${LEVEL.closed} ELSE ${LEVEL.said} END
  WHEN ${DISMISSED} THEN ${LEVEL.notNeeded}
  ELSE ${LEVEL.unknown} END`;

/** Why a part at `LEVEL.unknown` is there. */
const reasonOf = (d: string) => `CASE
  WHEN ${isLeftUnreadableSql(d)} THEN 'unreadable'
  WHEN part.value IS NULL THEN 'unsaid'
  WHEN i.id IS NULL THEN 'missing'
  WHEN ${CLOSER_GONE_SQL} THEN 'voided'
  WHEN e.actor_session_id <> ${d}.session_id THEN 'replaced'
  ELSE 'dropped' END`;

/** The level of the decision whose parts' largest is `largest`. */
const answerOf = (d: string, largest: string) =>
  `CASE WHEN ${largest} > ${LEVEL.closed} THEN ${largest}
    WHEN ${readsLeftSql(`${d}.left_json`)} AND json_extract(${d}.left_json, '$.rule') THEN ${RULE} ELSE COALESCE(${largest}, ${LEVEL.said}) END`;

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

/**
 * `followUpLevelSql` with the parts it is made of, as `readFollowUp` reads it: an entry for each event of a part, which
 * leaves the putting together to the reader, as SQLite would sort for it. NULL for a decision no user asked for.
 */
export function followUpSql(d: string): string {
  return `CASE WHEN ${d}.origin = 'user_requested' THEN (
    SELECT json_array(${answerOf(d, `MAX(${levelOf(d)})`)}, iif(COUNT(*) = 0, ${ownStateOf(d)}, NULL),
      json_group_array(json_array(part.key, ${levelOf(d)}, ${reasonOf(d)}, i.id, i.text, iif(${REVIEWED}, NULL, a.id),
        a.title, ${CLOSER_STATE}))) FROM ${partsOf(d)}) END`;
}

type StoredState = KnowledgeSourceState | null;
type StoredEvent = [
  place: number,
  level: number,
  reason: DecisionUnknownReason,
  itemId: string | null,
  itemText: string | null,
  closerId: string | null,
  closerTitle: string | null,
  closerState: StoredState,
];

/** What says most, in the order of the letters: `voided` before `verification_failed`, `replaced` before `dropped`. */
const largestOf = <Value extends string>(values: readonly (Value | null)[]): Value | null =>
  values.reduce((most, value) => (value !== null && (most === null || value > most) ? value : most), null);

/** A closer that does not stand has made the part unknown already, and what is open rests on nobody. */
function markOf(level: number, state: StoredState): Pick<DecisionFollowUpPart, "sourceState"> {
  const answered = level !== LEVEL.unknown && level !== LEVEL.open;
  return answered && state === "verification_failed" ? { sourceState: state } : {};
}

/** One part, whichever of its events comes first: the least sure of them answers, and a closer is one they all name. */
function partOf(events: readonly StoredEvent[]): DecisionFollowUpPart {
  const [[, , , itemId, itemText, closerId, closerTitle]] = events as readonly [StoredEvent];
  const level = Math.max(...events.map(([, at]) => at));
  const reason = largestOf(events.map(([, at, why]) => (at === LEVEL.unknown ? why : null)));
  const agreed = events.every(([, , , , , id]) => id === closerId);
  return {
    state: STATE_OF_LEVEL[level]!,
    ...(reason !== null ? { reason } : {}),
    ...(itemId !== null && itemText !== null ? { itemId, text: itemText } : {}),
    ...(agreed && closerId !== null && closerTitle !== null && level !== LEVEL.open
      ? { closedBySession: { id: closerId, title: closerTitle } }
      : {}),
    ...markOf(level, largestOf(events.map(([, , , , , , , state]) => state))),
  };
}

export function readFollowUp(text: string): DecisionFollowUp {
  const [level, ownState, events] = JSON.parse(text) as [number, StoredState, StoredEvent[]];
  const byPlace = new Map<number, StoredEvent[]>();
  for (const event of events) {
    const others = byPlace.get(event[0]);
    if (others) others.push(event);
    else byPlace.set(event[0], [event]);
  }
  const parts = [...byPlace.values()].map(partOf);
  const marked = parts.find(({ sourceState }) => sourceState)?.sourceState ?? ownState;
  return { ...followUpOfLevel(level), ...markOf(level, marked), parts };
}
