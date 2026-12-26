/**
 * Kept-state definitions: a row that a person's decision took out of use stays in its table with a state, so an import
 * from another computer cannot add it back. Every reader that counts or lists such rows uses these definitions;
 * `tests/storage/validity.test.ts` checks that each SQL form and its in-memory form agree.
 */

import { LAST_INSTANT } from "@work-intelligence/core";

type StateValue = string | number | null | undefined;

/** A decision still in its Session's summary (`retired_at` is set when a rewrite no longer contains a reviewed one). */
export function LIVE_DECISION_SQL(alias: string): string {
  return `${alias}.retired_at IS NULL`;
}

/** `LIVE_DECISION_SQL` for a row in memory; only the test that holds the two together reads it. @internal test-only */
export function isLiveDecision(row: { retired_at?: StateValue }): boolean {
  return row.retired_at === null || row.retired_at === undefined;
}

/** A Knowledge confirmation or contradiction that still counts (`reversed_at` is set when a person withdraws it). */
export function LIVE_FEEDBACK_SQL(alias: string): string {
  return `${alias}.reversed_at IS NULL`;
}

export function isLiveFeedback(row: { reversed_at?: StateValue }): boolean {
  return row.reversed_at === null || row.reversed_at === undefined;
}

/** A Session link a person has not removed (`removed_at` is set by an unlink; a later link clears it). */
export function LIVE_LINK_SQL(alias: string): string {
  return `${alias}.removed_at IS NULL`;
}

export function isLiveLink(row: { removed_at?: StateValue }): boolean {
  return row.removed_at === null || row.removed_at === undefined;
}

/**
 * Whether a Session counts as started before a bound, the one question a range rule asks of its start, in SQL. The
 * effective start (`effectiveStart`) is before a bound `e` exactly when `started_at < e OR completed_at < e`: a
 * completion before `e` puts the effective start, which is never after the completion, before it; a completion at or
 * after `e` makes `started_at < e` imply `started_at < completed_at`, so the stored start is the effective one; a
 * missing start makes the left side NULL and leaves the completion to decide. Two parameters, both the bound. It costs
 * a row what the old `COALESCE` cost and less than computing the start with a `CASE` (red team timeline2, L1).
 */
export function STARTED_BEFORE_SQL(alias: string): string {
  return `(${alias}.started_at < ? OR ${alias}.completed_at < ?)`;
}

/** The length from which a Session is in the long-Session index: one day. */
const LONG_SESSION_SECONDS = 86_400;
const LAST_INSTANT_MS = Date.parse(LAST_INSTANT);

/**
 * A live Session at least a day long; `row` qualifies its columns (`s.`, or nothing in the index definition). Stored
 * times are canonical (the instant triggers), and a difference of whole seconds is at least 86,400 whenever the
 * difference in milliseconds is, so no Session of a day is missed; one without a readable length counts as long.
 */
export function LONG_SESSION_SQL(row: string): string {
  return `${row}voided_at IS NULL AND ${row}started_at < ${row}completed_at AND COALESCE(unixepoch(${row}completed_at) - unixepoch(${row}started_at), ${LONG_SESSION_SECONDS}) >= ${LONG_SESSION_SECONDS}`;
}

/**
 * Where the Sessions that started before `end` and completed from it on are looked for: a completion before `end` plus
 * a day can be of any Session, one from there on is only of a long one, `c >= end + T and s < end => c - s > T`.
 * Undefined where no stored instant is that late: then every one is before it.
 */
export function longSessionsFrom(end: string): string | undefined {
  const at = Date.parse(end) + LONG_SESSION_SECONDS * 1000;
  return at > LAST_INSTANT_MS ? undefined : new Date(at).toISOString();
}

/**
 * When a Session counts as started, for every range rule: its stored start, unless that is missing or not before its
 * completion, then its completion. A start is stored as read (an import or the time repair can keep one after the
 * completion), so a reader never takes it raw: with this, every Session lies within [start, completion] and a range that
 * holds its completion also holds its start.
 */
export function effectiveStart(row: { started_at: string | null; completed_at: string }): string {
  return row.started_at !== null && row.started_at < row.completed_at ? row.started_at : row.completed_at;
}

/**
 * The state a Session's verification is shown in, its `SessionVerificationFilter`: a pass with open gaps is `partial`;
 * a missing or unreadable verification is `not_supplied`, never `not_run`.
 */
export function SESSION_VERIFICATION_SQL(alias: string): string {
  return verificationStateSql(`${alias}.verification_json`);
}

/**
 * `SESSION_VERIFICATION_SQL` over a column written as `json`: the completion index holds it over the bare column
 * (`NAMED_READ_INDEXES`), and SQLite reads it from there only where a statement writes the same expression.
 */
export function verificationStateSql(json: string): string {
  return `CASE CASE WHEN json_valid(${json}) THEN json_extract(${json}, '$.status') END
  WHEN 'passed' THEN CASE WHEN json_array_length(${json}, '$.gaps') > 0 THEN 'partial' ELSE 'passed' END
  WHEN 'failed' THEN 'failed' WHEN 'in_progress' THEN 'in_progress' WHEN 'not_run' THEN 'not_run'
  ELSE 'not_supplied' END`;
}

/**
 * The gaps of a Session's verification, as the JSON text of their array: only where the state can carry them (`passed`
 * shown as `partial`, `partial`, `failed`) and they are stored as an array, else NULL. A reader keeps the non-blank
 * strings (`gapTexts`); any other element of a stored array is not a gap anyone can read.
 */
export function SESSION_GAPS_SQL(alias: string): string {
  const json = `${alias}.verification_json`;
  return `CASE WHEN json_valid(${json}) THEN CASE
  WHEN json_type(${json}, '$.gaps') = 'array' AND ${SESSION_VERIFICATION_SQL(alias)} IN ('passed', 'partial', 'failed')
  THEN json_extract(${json}, '$.gaps') END END`;
}

/** The non-blank strings of what `SESSION_GAPS_SQL` answered. */
export function gapTexts(array: string | null | undefined): string[] {
  if (array === null || array === undefined) return [];
  return (JSON.parse(array) as unknown[]).filter((gap): gap is string => typeof gap === "string" && gap.trim() !== "");
}
