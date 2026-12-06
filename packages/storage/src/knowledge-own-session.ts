import type { DatabaseSync } from "node:sqlite";

/** The columns of a Knowledge row the rule reads and writes in an export file. */
interface CitingRow {
  project_id?: unknown;
  session_id?: unknown;
  last_confirmed_session_id?: unknown;
  last_confirmed_at?: unknown;
}

/** The columns of a Session row the rule reads in an export file. */
interface CitedRow {
  id?: unknown;
  project_id?: unknown;
}

/** The two columns through which a Knowledge item cites a Session. */
const CITATION_COLUMNS = ["session_id", "last_confirmed_session_id"] as const;
type CitationColumn = (typeof CITATION_COLUMNS)[number];

/** The rows an import sends to SQLite in one statement, so no step holds a whole file's rows as one JSON text. */
const FILE_ROWS_PER_STATEMENT = 5000;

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

/**
 * Applies `FOREIGN_SESSION_CITATIONS_SQL` to an import file's Knowledge `items`, judged by the file's `sessions` (a
 * project's export holds every Session of the project, so a Session absent from the file is another project's or none).
 * The file's rows go to temporary tables with the database's column types, so SQLite compares their ids as it compares
 * the database's; a Knowledge row is keyed by its position in `items`, so two rows never mix. Changes the rows in
 * place and returns those it changed, each with the citation columns it emptied. Runs inside the caller's transaction.
 */
export function clearFileForeignSessionCitations<Item extends CitingRow>(
  db: DatabaseSync,
  items: readonly Item[],
  sessions: readonly CitedRow[],
): Array<{ item: Item; emptied: CitationColumn[] }> {
  if (items.length === 0) return [];
  // Each statement through prepare(), so the read probe counts its work.
  db.prepare(
    "CREATE TEMP TABLE import_cited_sessions (id TEXT, project_id TEXT, PRIMARY KEY (id, project_id)) WITHOUT ROWID",
  ).run();
  db.prepare(
    `CREATE TEMP TABLE import_citing_knowledge (id INTEGER PRIMARY KEY, project_id TEXT, session_id TEXT,
       last_confirmed_session_id TEXT, last_confirmed_at TEXT)`,
  ).run();
  try {
    const addSessions = db.prepare(
      "INSERT OR IGNORE INTO temp.import_cited_sessions SELECT value ->> 0, value ->> 1 FROM json_each(?)",
    );
    for (let start = 0; start < sessions.length; start += FILE_ROWS_PER_STATEMENT) {
      const chunk = sessions.slice(start, start + FILE_ROWS_PER_STATEMENT);
      addSessions.run(JSON.stringify(chunk.map((session) => [session.id ?? null, session.project_id ?? null])));
    }
    const addKnowledge = db.prepare(
      `INSERT INTO temp.import_citing_knowledge
       SELECT ? + key, value ->> 0, value ->> 1, value ->> 2, value ->> 3 FROM json_each(?)`,
    );
    for (let start = 0; start < items.length; start += FILE_ROWS_PER_STATEMENT) {
      const chunk = items.slice(start, start + FILE_ROWS_PER_STATEMENT);
      addKnowledge.run(
        start,
        JSON.stringify(
          chunk.map((item) => [
            item.project_id ?? null,
            item.session_id ?? null,
            item.last_confirmed_session_id ?? null,
            item.last_confirmed_at ?? null,
          ]),
        ),
      );
    }
    const changed = db
      .prepare(
        `WITH sessions AS (SELECT id, project_id FROM temp.import_cited_sessions),
              knowledge AS (SELECT id, project_id, session_id, last_confirmed_session_id, last_confirmed_at
                            FROM temp.import_citing_knowledge)
         ${FOREIGN_SESSION_CITATIONS_SQL}`,
      )
      .all() as Array<{ id: number } & Required<Omit<CitingRow, "project_id">>>;
    return changed.map(({ id, ...cleared }) => {
      const item = items[id]!;
      const emptied = CITATION_COLUMNS.filter((column) => cleared[column] === null && item[column] != null);
      return { item: Object.assign(item, cleared), emptied };
    });
  } finally {
    db.prepare("DROP TABLE IF EXISTS temp.import_cited_sessions").run();
    db.prepare("DROP TABLE IF EXISTS temp.import_citing_knowledge").run();
  }
}
