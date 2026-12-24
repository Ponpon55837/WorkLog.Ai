/** A Session's child rows in the order today's index joins them: their stored time, ties by rowid. */
export const orderedRows = (db, table, column, time, sessionId) =>
  db
    .prepare(`SELECT ${column} AS value FROM ${table} WHERE session_id = ? ORDER BY ${time} ASC, rowid ASC`)
    .all(sessionId)
    .map(({ value }) => value);
