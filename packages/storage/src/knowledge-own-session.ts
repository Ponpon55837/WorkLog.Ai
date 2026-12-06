/** The columns of a Knowledge row the rule reads in an export file. */
interface CitingRow {
  project_id?: unknown;
  session_id?: unknown;
  last_confirmed_session_id?: unknown;
  last_confirmed_at?: unknown;
}

/** The two columns through which a Knowledge item cites a Session. */
type CitationColumn = "session_id" | "last_confirmed_session_id";

/**
 * The rule in SQL for column `column` of the Knowledge row `row` (`NEW` in a trigger, `knowledge` in an UPDATE): true
 * when it names a Session and no Session of the row's own project has that id, so the Session is another project's or
 * does not exist. Migration 61's triggers and its UPDATE use this one text.
 */
export function citesForeignSessionSql(row: "NEW" | "knowledge", column: CitationColumn): string {
  return `${row}.${column} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = ${row}.${column} AND s.project_id = ${row}.project_id)`;
}

/**
 * A Knowledge item cites a Session of its own project or none, through `session_id` (the Session it came from) and
 * `last_confirmed_session_id` (the Session that last confirmed it). Imports of 1.4-1.6 did not check either and 1.7
 * neither cleared such rows nor stopped exporting them, so a database of 1.4 through 1.7.x, and every file it exports,
 * may hold Knowledge citing another project's Session or a Session that does not exist (left with foreign keys off; the
 * second column has no foreign key). The upgrade (migration 61) removes such a citation in SQL
 * (`citesForeignSessionSql`); this is the same rule for an import file's rows, which are not in SQLite, judged by the
 * file's own Sessions, so both keep the same Knowledge: `session_id` becomes null, and a foreign
 * `last_confirmed_session_id` becomes null with `last_confirmed_at` (a time kept without its Session would read as a
 * manual confirmation); the item, the Knowledge that replaces it and their audit stay. A test runs both on one data
 * set. Returns the items whose citation it removed.
 */
export function clearForeignSessionCitations<Item extends CitingRow>(
  items: Iterable<Item>,
  sessionProjects: ReadonlyMap<unknown, unknown>,
): Item[] {
  const citesForeign = (item: CitingRow, column: CitationColumn): boolean => {
    const sessionId = item[column];
    return sessionId !== null && sessionId !== undefined && sessionProjects.get(sessionId) !== item.project_id;
  };
  const cleared: Item[] = [];
  for (const item of items) {
    const row: CitingRow = item;
    const origin = citesForeign(row, "session_id");
    const confirmation = citesForeign(row, "last_confirmed_session_id");
    if (origin) row.session_id = null;
    if (confirmation) {
      row.last_confirmed_session_id = null;
      row.last_confirmed_at = null;
    }
    if (origin || confirmation) cleared.push(item);
  }
  return cleared;
}
