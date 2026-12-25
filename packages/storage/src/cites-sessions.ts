// Imports nothing: the backup worker loads the export, which uses this, on its own.

/** SQL: the stored source list of `column` names one of the IDs bound as a JSON array. A list that is not JSON names none. */
export function citesSessionsSql(column: string): string {
  return `EXISTS (
  SELECT 1 FROM json_each(CASE WHEN json_valid(${column}) THEN ${column} ELSE '[]' END) AS cited
  WHERE cited.value IN (SELECT value FROM json_each(?))
)`;
}
