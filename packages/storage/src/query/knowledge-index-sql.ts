/** The SQL a Knowledge index and the statements that read through it both write. It imports nothing, as `session-index-sql.ts`. */

/** An active Knowledge a person confirmed as a convention; `row` qualifies its columns. */
export function CONFIRMED_CONVENTION_SQL(row: string): string {
  return `${row}status = 'active' AND ${CONVENTION_MARK_SQL(row)}`;
}

/** The mark alone, for a row already known to be active. */
export function CONVENTION_MARK_SQL(row: string): string {
  return `${row}convention_confirmed_at IS NOT NULL AND ${row}convention_confirmed_at <> ''`;
}
