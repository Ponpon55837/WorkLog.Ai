/**
 * The SQL an index definition and the statements that read through it both write: SQLite uses an expression or a partial
 * index only where a statement writes the same text. A module with no import: the index definitions need these, and
 * `validity.ts` reads through them.
 */

/** The state for the `status` of the stored verification report `json`, which is an object where there is a status. */
const stateOfStatusSql = (status: string, json: string): string => `CASE ${status}
  WHEN 'passed' THEN CASE WHEN json_array_length(${json}, '$.gaps') > 0 THEN 'partial' ELSE 'passed' END
  WHEN 'failed' THEN 'failed' WHEN 'in_progress' THEN 'in_progress' WHEN 'not_run' THEN 'not_run'
  ELSE 'not_supplied' END`;

/**
 * The state of a stored verification report, over the column written as `json`: the one expression every reader,
 * predicate and index definition writes (`SESSION_VERIFICATION_SQL` qualifies it with an alias). The completion index
 * holds it over the bare column.
 */
export const verificationStateSql = (json: string): string =>
  stateOfStatusSql(`CASE WHEN json_valid(${json}) THEN json_extract(${json}, '$.status') END`, json);

/** The same of a text already known to be JSON. */
export const readVerificationStateSql = (json: string): string =>
  stateOfStatusSql(`json_extract(${json}, '$.status')`, json);

/** The row is not in progress; `row` qualifies its column (`s.`, or nothing in an `UPDATE` of the table itself). */
export function sessionNotInProgressSql(row: string): string {
  return `${verificationStateSql(`${row}verification_json`)} <> 'in_progress'`;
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
