/**
 * The SQL an index definition and the statements that read through it both write: SQLite uses an expression or a partial
 * index only where a statement writes the same text. It imports the cells alone: the index definitions need these, and
 * `validity.ts` reads through them.
 */

import { indexedCaseSql, storedCaseSql, throughIndexCaseSql } from "../stored-cell-sql.js";
import { CELLS } from "../stored-cells.js";

/** The states of the stored verification report `json`: a pass with open gaps is `partial`. */
const states = (json: string) => ({
  value: `iif(json_extract(${json}, '$.status') = 'passed' AND json_array_length(${json}, '$.gaps') > 0, 'partial', json_extract(${json}, '$.status'))`,
  absent: "'not_supplied'",
  unreadable: "'unreadable'",
});

/** `verificationStateSql` as the indexes hold it: NULL for a report whose gaps are too many to tell without its row. */
export const indexedVerificationSql = (json: string): string =>
  indexedCaseSql(json, CELLS.sessions.verification_json, states(json));

/** `verificationStateSql` for a report stored elsewhere. */
export const rowVerificationSql = (json: string): string =>
  storedCaseSql(json, CELLS.sessions.verification_json, states(json));

/**
 * The state of the stored verification report `json`, its `SessionVerificationFilter` or `unreadable`: the one
 * definition every reader, predicate and index writes. Through an index that holds `indexedVerificationSql` it reads
 * the row only where that is NULL.
 */
export const verificationStateSql = (json: string): string =>
  throughIndexCaseSql(json, CELLS.sessions.verification_json, states(json));

/** The row is not known to be in progress; `row` qualifies its column (`s.`, or nothing in the table itself). */
export function sessionNotInProgressSql(row: string): string {
  return `${verificationStateSql(`${row}verification_json`)} <> 'in_progress'`;
}

/**
 * `sessionNotInProgressSql` for a statement that has the row anyway: a status that is not that one tells it alone, and
 * the whole state is asked of the few others.
 */
export function rowNotInProgressSql(row: string): string {
  const json = `${row}verification_json`;
  return `iif(json_valid(${json}) AND json_extract(${json}, '$.status') = 'in_progress', ${rowVerificationSql(json)} <> 'in_progress', 1)`;
}

/** `T`: the length from which a Session is in the long-Session index, one day. */
export const LONG_SESSION_SECONDS = 86_400;

/**
 * `K`: the long Sessions of `2^K` days or more, or of no readable length, are the one class without an upper length.
 */
export const TOP_LENGTH_CLASS = 5;

/** A Session's length in whole seconds; `row` qualifies its columns. */
const lengthSql = (row: string) => `unixepoch(${row}completed_at) - unixepoch(${row}started_at)`;

/**
 * A live Session at least a day long; `row` qualifies its columns (`s.`, or nothing in the index definition). Stored
 * times are canonical (the instant triggers), and a difference of whole seconds is at least 86,400 whenever the
 * difference in milliseconds is, so no Session of a day is missed; one without a readable length counts as long.
 */
export function LONG_SESSION_SQL(row: string): string {
  return `${row}voided_at IS NULL AND ${row}started_at < ${row}completed_at AND COALESCE(${lengthSql(row)}, ${LONG_SESSION_SECONDS}) >= ${LONG_SESSION_SECONDS}`;
}

/**
 * The length class of a long Session: `k` below `K` where its length is at least `2^k T` and below `2^(k+1) T`, else
 * `K`. Comparisons of whole seconds, so no rounding decides a class. A length below `2^(k+1) T` in whole seconds is
 * below it in milliseconds too, which is what bounds a class's completions (`longSessionWindows`). A length that is not
 * readable fails every comparison and is in `K`.
 */
export function LENGTH_CLASS_SQL(row: string): string {
  const below = Array.from(
    { length: TOP_LENGTH_CLASS },
    (_, k) => `WHEN ${lengthSql(row)} < ${LONG_SESSION_SECONDS * 2 ** (k + 1)} THEN ${k}`,
  );
  return `CASE ${below.join(" ")} ELSE ${TOP_LENGTH_CLASS} END`;
}

/**
 * A live Session changed after its completion, and more than a minute after it was recorded (the Web's "更新於" rule),
 * which few are; `row` qualifies its columns.
 */
export function UPDATED_LATER_SQL(row: string): string {
  return `${row}voided_at IS NULL AND ${row}updated_at > ${row}completed_at
          AND ${row}updated_at > strftime('%Y-%m-%dT%H:%M:%fZ', ${row}created_at, '+60 seconds')`;
}
