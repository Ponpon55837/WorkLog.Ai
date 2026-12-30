// Imports nothing: the backup worker loads the export, which uses this, on its own.

/** SQL: the stored list of `column`; a text that is not JSON is an empty one, so it costs a statement no other row. */
export function storedListSql(column: string): string {
  return `CASE WHEN json_valid(${column}) THEN ${column} ELSE '[]' END`;
}

/** SQL: the stored source list of `column` names one of the IDs bound as a JSON array. */
export function citesSessionsSql(column: string): string {
  return `EXISTS (
  SELECT 1 FROM json_each(${storedListSql(column)}) AS cited
  WHERE cited.value IN (SELECT value FROM json_each(?))
)`;
}
