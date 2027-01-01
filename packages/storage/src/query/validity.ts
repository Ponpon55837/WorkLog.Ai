/**
 * Kept-state definitions: a row that a person's decision took out of use stays in its table with a state, so an import
 * from another computer cannot add it back. Every reader that counts or lists such rows uses these definitions;
 * `tests/storage/validity.test.ts` checks that each SQL form and its in-memory form agree.
 */

import { LAST_INSTANT, type KnowledgeSourceState, type ReportVerificationStatus } from "@work-intelligence/core";
import { throughIndex } from "../database-schema.js";
import {
  LONG_SESSION_SECONDS,
  readVerificationStateSql,
  TOP_LENGTH_CLASS,
  verificationStateSql,
} from "./session-index-sql.js";
import { CELLS } from "../stored-cells.js";
import { storedCaseSql, storedCellSql } from "../stored-cell-sql.js";

type StateValue = string | number | null | undefined;

/** A decision still in its Session's summary (`retired_at` is set when a rewrite no longer contains a reviewed one). */
export function LIVE_DECISION_SQL(alias: string): string {
  return `${alias}.retired_at IS NULL`;
}

/** `LIVE_DECISION_SQL` for a row in memory; only the test that holds the two together reads it. @internal test-only */
export function isLiveDecision(row: { retired_at?: StateValue }): boolean {
  return row.retired_at === null || row.retired_at === undefined;
}

/**
 * stands(s) ⟺ the Session is stored ∧ not voided: whether something can rest on it. A left join gives a deleted Session
 * a row of NULLs, which does not stand.
 */
export function SESSION_STANDS_SQL(alias: string): string {
  return `(${alias}.id IS NOT NULL AND ${alias}.voided_at IS NULL)`;
}

/** `SESSION_STANDS_SQL` for a row in memory; one that is not stored is undefined. */
export function sessionStands(row: { voided_at?: StateValue } | undefined): boolean {
  return row !== undefined && (row.voided_at === null || row.voided_at === undefined);
}

/**
 * What a reader says of a Session something rests on, NULL for nothing: `voided` where it does not stand; where it does,
 * `verification_failed` only marks what rests on it.
 */
export function SOURCE_STATE_SQL(alias: string): string {
  return `CASE WHEN NOT ${SESSION_STANDS_SQL(alias)} THEN 'voided'
    WHEN ${STORED_VERIFICATION_SQL(alias)} = 'failed' THEN 'verification_failed' END`;
}

/**
 * stands(group) ⟺ |its rows whose Session stands| = |its rows when it was made| ∧ that is not 0: evidence given together
 * supports a claim together. Rows alone cannot tell, as a deleted Session takes its row with it. `standing` counts the
 * first in SQL.
 */
export function GROUP_STANDS_SQL(standing: string, original: string): string {
  return `(${original} > 0 AND ${standing} = ${original})`;
}

/** `GROUP_STANDS_SQL` for rows in memory; only the test that holds the two together reads it. @internal test-only */
export function groupStands(sessions: readonly ({ voided_at?: StateValue } | undefined)[], original: number): boolean {
  return original > 0 && sessions.filter(sessionStands).length === original;
}

/** `SOURCE_STATE_SQL` for a row in memory; only the test that holds the two together reads it. @internal test-only */
export function sourceStateOf(
  row: { voided_at?: StateValue; verificationStatus?: ReportVerificationStatus } | undefined,
): KnowledgeSourceState | undefined {
  if (!sessionStands(row)) return "voided";
  return row?.verificationStatus === "failed" ? "verification_failed" : undefined;
}

/**
 * valid(f) ⟺ f is not withdrawn (`reversed_at`) ∧ its Session is neither voided nor gone. A person's report has no
 * Session, so only its withdrawal counts.
 */
export function LIVE_FEEDBACK_SQL(alias: string): string {
  return `${alias}.reversed_at IS NULL AND (${alias}.session_id IS NULL OR EXISTS (
    SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "reporting_session")}
    WHERE reporting_session.id = ${alias}.session_id AND ${SESSION_STANDS_SQL("reporting_session")}))`;
}

/**
 * Whether the source of the Knowledge candidate row `candidate` lets it become Knowledge: the Session it names stands, in
 * its own project, or it names none any more, which is what a permanent deletion leaves. A proposed one it does not let is
 * listed, counted and judged nowhere until the Session is restored.
 */
export function SOURCE_ADMITS_SQL(candidate: string): string {
  return `(${candidate}.session_id IS NULL OR EXISTS (
    SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "source")}
    WHERE source.id = ${candidate}.session_id AND source.project_id = ${candidate}.project_id
      AND ${SESSION_STANDS_SQL("source")}))`;
}

/** A Session link a person has not removed (`removed_at` is set by an unlink; a later link clears it). */
export function LIVE_LINK_SQL(alias: string): string {
  return `${alias}.removed_at IS NULL`;
}

export function isLiveLink(row: { removed_at?: StateValue }): boolean {
  return row.removed_at === null || row.removed_at === undefined;
}

/**
 * A Session link a person or an Agent's `work_link_sessions` decided, live or removed: `changed_at` is when. One a
 * finalize made has none, and gives way to any decision.
 */
export function isDecidedLink(row: { changed_at?: StateValue }): boolean {
  return row.changed_at !== null && row.changed_at !== undefined;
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

const LAST_INSTANT_MS = Date.parse(LAST_INSTANT);

/**
 * The completions of the long Sessions that can overlap a period ending at `end` and completed a day (`T`) or more
 * after it, per length class. A completion before `end + T` can be of any Session and is read with all the others. From
 * there on, `c >= end + T` and `s < end` give `c - s > T`; and a class `k < K` holds lengths below `2^(k+1) T`, so
 * `s < end` gives `c < end + 2^(k+1) T`. No bound where no stored instant is that late, and no window at all where none
 * is as late as `end + T`.
 */
export function longSessionWindows(end: string): { lengthClass: number; from: string; before: string | undefined }[] {
  const after = (days: number) => {
    const at = Date.parse(end) + days * LONG_SESSION_SECONDS * 1000;
    return at > LAST_INSTANT_MS ? undefined : new Date(at).toISOString();
  };
  const from = after(1);
  if (from === undefined) return [];
  return Array.from({ length: TOP_LENGTH_CLASS + 1 }, (_, lengthClass) => ({
    lengthClass,
    from,
    before: lengthClass === TOP_LENGTH_CLASS ? undefined : after(2 ** (lengthClass + 1)),
  }));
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

const VERIFICATION = CELLS.sessions.verification_json;

/** `SESSION_VERIFICATION_SQL`, or `unreadable` for a stored verification that nobody can read. */
export function STORED_VERIFICATION_SQL(alias: string): string {
  return storedVerificationSql(`${alias}.verification_json`);
}

/** The same of any place that holds a verification. */
export function storedVerificationSql(json: string): string {
  return storedCaseSql(json, VERIFICATION, {
    value: readVerificationStateSql(json),
    absent: "'not_supplied'",
    unreadable: "'unreadable'",
  });
}

/**
 * The gaps of a Session's verification, as the JSON text of their array: with any recorded status (a run not started or
 * still going can name what it leaves out) and stored as an array, else NULL. A reader keeps the non-blank strings
 * (`gapTexts`); any other element of a stored array is not a gap anyone can read.
 */
export function SESSION_GAPS_SQL(alias: string): string {
  const json = `${alias}.verification_json`;
  return `CASE WHEN ${storedCellSql(json, CELLS.sessions.verification_json).certain} THEN CASE
  WHEN json_type(${json}, '$.gaps') = 'array' AND ${SESSION_VERIFICATION_SQL(alias)} <> 'not_supplied'
  THEN json_extract(${json}, '$.gaps') END END`;
}

/** The non-blank strings of what `SESSION_GAPS_SQL` answered. */
export function gapTexts(array: string | null | undefined): string[] {
  if (array === null || array === undefined) return [];
  return (JSON.parse(array) as unknown[]).filter((gap): gap is string => typeof gap === "string" && gap.trim() !== "");
}
