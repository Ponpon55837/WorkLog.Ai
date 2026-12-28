import type { DatabaseSync, SQLInputValue } from "node:sqlite";

/**
 * The columns of a Knowledge row the rule reads (`project_id` and the two citations) and may empty (the citations and
 * `last_confirmed_at`). An import's streaming reader keeps these on a row instead of spilling them, so the rule sees
 * every one (graph red team r11 L2).
 */
export const KNOWLEDGE_CITATION_RULE_COLUMNS = [
  "project_id",
  "session_id",
  "last_confirmed_session_id",
  "last_confirmed_at",
] as const;
type CitingRow = Partial<Record<(typeof KNOWLEDGE_CITATION_RULE_COLUMNS)[number], unknown>>;

/** The columns `FOREIGN_SESSION_CITATIONS_SQL` returns besides `id`: those the rule may empty. */
const EMPTIABLE_COLUMNS = ["session_id", "last_confirmed_session_id", "last_confirmed_at"] as const;

/** The columns of a Session row the rule reads in an export file. */
interface CitedRow {
  id?: unknown;
  project_id?: unknown;
}

/** The two columns through which a Knowledge item cites a Session. */
const CITATION_COLUMNS = ["session_id", "last_confirmed_session_id"] as const;
type CitationColumn = (typeof CITATION_COLUMNS)[number];

/**
 * The rule in SQL for column `column` of the Knowledge row `row` (`NEW` in a trigger, `knowledge` in a query): true
 * when it names a Session and no Session of the row's own project has that id, so the Session is another project's or
 * does not exist. Migration 61's triggers and `FOREIGN_SESSION_CITATIONS_SQL` use this one text.
 */
export function citesForeignSessionSql(row: "NEW" | "knowledge", column: CitationColumn): string {
  return `${row}.${column} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = ${row}.${column} AND s.project_id = ${row}.project_id)`;
}

const ORIGIN = citesForeignSessionSql("knowledge", "session_id");
const CONFIRMATION = citesForeignSessionSql("knowledge", "last_confirmed_session_id");

/**
 * A Knowledge item cites a Session of its own project or none, through `session_id` (the Session it came from) and
 * `last_confirmed_session_id` (the Session that last confirmed it). Imports of 1.4-1.6 did not check either and 1.7
 * neither cleared such rows nor stopped exporting them, so a database of 1.4 through 1.7.x, and every file it exports,
 * may hold Knowledge citing another project's Session or a Session that does not exist (left with foreign keys off; the
 * second column has no foreign key). This query is the one statement of what removing such a citation leaves: for each
 * row of the table `knowledge` that has one, judged against the table `sessions`, its `id` and its three citation
 * columns as they become. `session_id` becomes NULL; `last_confirmed_session_id` becomes NULL with `last_confirmed_at`,
 * because a confirmation time without its Session is how a manual confirmation is stored (the Session deletion clears
 * both for the same reason). Everything else about the item stays. Migration 61 runs it on the database; an import
 * runs it on the file's rows, which `clearFileForeignSessionCitations` names `knowledge` and `sessions` in a WITH
 * clause, so the upgrade and the import cannot judge a row differently.
 */
export const FOREIGN_SESSION_CITATIONS_SQL = `SELECT id,
    CASE WHEN ${ORIGIN} THEN NULL ELSE session_id END AS session_id,
    CASE WHEN ${CONFIRMATION} THEN NULL ELSE last_confirmed_session_id END AS last_confirmed_session_id,
    CASE WHEN ${CONFIRMATION} THEN NULL ELSE last_confirmed_at END AS last_confirmed_at
  FROM knowledge WHERE (${ORIGIN}) OR (${CONFIRMATION})`;

/** A file's value as a parameter: the validator admits only text or null in these columns. */
function bound(value: unknown): SQLInputValue {
  return (value ?? null) as SQLInputValue;
}

/**
 * Applies `FOREIGN_SESSION_CITATIONS_SQL` to an import file's Knowledge `items`, judged by the file's `sessions` (a
 * project's export holds every Session of the project, so a Session absent from the file is another project's or none).
 * The file's Sessions go to a temporary table, one prepared INSERT per row; each item is then one row named `knowledge`,
 * bound to the same query, so no item is keyed to another and no batch has an edge. Of the columns the query returns,
 * only those it empties change: every other value stays the file's own text, not what SQLite gives back. Returns the
 * rows it changed, each with the citation columns it emptied. Runs inside the caller's transaction.
 */
export function clearFileForeignSessionCitations<Item extends CitingRow>(
  db: DatabaseSync,
  items: readonly Item[],
  sessions: readonly CitedRow[],
): Array<{ item: Item; emptied: CitationColumn[] }> {
  if (items.length === 0) return [];
  // Every statement through prepare(), so the read probe counts its work. The index is built once, after the rows.
  db.prepare("CREATE TEMP TABLE import_cited_sessions (id, project_id)").run();
  try {
    const addSession = db.prepare("INSERT INTO temp.import_cited_sessions VALUES (?, ?)");
    for (const session of sessions) addSession.run(bound(session.id), bound(session.project_id));
    db.prepare("CREATE INDEX temp.import_cited_sessions_id ON import_cited_sessions (id, project_id)").run();
    const judge = db.prepare(
      `WITH sessions AS (SELECT id, project_id FROM temp.import_cited_sessions),
            knowledge (id, project_id, session_id, last_confirmed_session_id, last_confirmed_at)
              AS (VALUES (NULL, ?, ?, ?, ?))
       ${FOREIGN_SESSION_CITATIONS_SQL}`,
    );
    const changed: Array<{ item: Item; emptied: CitationColumn[] }> = [];
    for (const item of items) {
      // The parameters one by one: an array per item raised the peak memory of a 200,000-item file by about 25 MB.
      const cleared = judge.get(
        bound(item.project_id),
        bound(item.session_id),
        bound(item.last_confirmed_session_id),
        bound(item.last_confirmed_at),
      );
      if (!cleared) continue;
      const emptied = EMPTIABLE_COLUMNS.filter((column) => cleared[column] === null && item[column] != null);
      for (const column of emptied) (item as CitingRow)[column] = null;
      changed.push({ item, emptied: CITATION_COLUMNS.filter((column) => emptied.includes(column)) });
    }
    return changed;
  } finally {
    db.prepare("DROP TABLE IF EXISTS temp.import_cited_sessions").run();
  }
}

/**
 * The same for a file whose `session_id` may name a deleted Session on purpose: only the confirmation is judged. It
 * runs no statement, as every import of a current file comes through here.
 */
export function clearFileForeignConfirmations<Item extends CitingRow>(
  items: readonly Item[],
  sessions: readonly CitedRow[],
): Array<{ item: Item; emptied: CitationColumn[] }> {
  const projectOf = new Map(sessions.map(({ id, project_id }) => [id, project_id]));
  const foreign = items.filter(
    ({ project_id, last_confirmed_session_id: by }) => by != null && projectOf.get(by) !== project_id,
  );
  for (const item of foreign as CitingRow[]) item.last_confirmed_session_id = item.last_confirmed_at = null;
  return foreign.map((item) => ({ item, emptied: ["last_confirmed_session_id"] }));
}
