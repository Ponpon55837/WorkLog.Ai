/** The two columns of a Knowledge row the rule reads, in the database and in an export file alike. */
interface CitingRow {
  project_id?: unknown;
  session_id?: unknown;
}

/**
 * A Knowledge item cites a Session of its own project or none. Imports of 1.4-1.6 did not check it and 1.7 neither
 * cleared such rows nor stopped exporting them, so a database of 1.4 through 1.7.x, and every file it exports, may hold
 * Knowledge whose `session_id` names another project's Session or a Session that does not exist (left with foreign keys
 * off). This is the one rule that removes such a citation, applied to the database by the upgrade (migration 61) and to
 * an import file's rows by the importer, so both keep the same Knowledge: only `session_id` becomes null; the item, the
 * Knowledge that replaces it and their audit stay. Returns the items whose citation it removed.
 */
export function clearForeignSessionCitations<Item extends CitingRow>(
  items: Iterable<Item>,
  sessionProjects: ReadonlyMap<unknown, unknown>,
): Item[] {
  const cleared: Item[] = [];
  for (const item of items) {
    if (item.session_id === null || item.session_id === undefined) continue;
    const sessionProject = sessionProjects.get(item.session_id);
    if (sessionProject !== undefined && sessionProject === item.project_id) continue;
    const row: CitingRow = item;
    row.session_id = null;
    cleared.push(item);
  }
  return cleared;
}
