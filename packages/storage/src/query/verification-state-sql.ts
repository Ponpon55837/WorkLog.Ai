/**
 * The state of a stored verification report, as SQL over the column written as `json`: the one expression every reader,
 * predicate and index definition writes (`SESSION_VERIFICATION_SQL` qualifies it with an alias). The completion index
 * holds it over the bare column, and SQLite reads it from there only where a statement writes the same expression. A
 * module of its own, with no import: the index definitions need it, and `validity.ts` reads through them.
 */
export function verificationStateSql(json: string): string {
  return `CASE CASE WHEN json_valid(${json}) THEN json_extract(${json}, '$.status') END
  WHEN 'passed' THEN CASE WHEN json_array_length(${json}, '$.gaps') > 0 THEN 'partial' ELSE 'passed' END
  WHEN 'failed' THEN 'failed' WHEN 'in_progress' THEN 'in_progress' WHEN 'not_run' THEN 'not_run'
  ELSE 'not_supplied' END`;
}
