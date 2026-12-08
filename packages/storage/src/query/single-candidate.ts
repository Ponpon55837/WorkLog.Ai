import { throughIndex, type NamedReadIndex } from "../database-schema.js";

/**
 * SQL shapes that leave the planner one way to read, whatever `sqlite_stat1` holds (docs/architecture.md,
 * "查詢計畫不依賴統計").
 *
 * An id list drives through one named index: `FROM ${byIdList(index, "t")} ON t.id = ids.value`, every other
 * condition a check on the row the index entry found. The index is a required argument because the list alone does
 * not fix the read: with statistics that called the table small, the planner scanned the whole table once per id
 * (contracts red team H1), and `sessions` has two unique indexes that start with the id. Written as
 * `id IN (list) AND project_id = ?`, the planner picked between the id index and the project index, and without
 * statistics walked the whole project for a list of 20 ids.
 */
export function byIdList(index: NamedReadIndex, alias: string): string {
  return `json_each(?) ids CROSS JOIN ${throughIndex(index, alias)}`;
}

/** The bound list of `byIdList`: each id once, as `IN` matched it once, where a join would return a row per repeat. */
export function idListJson(ids: Iterable<string>): string {
  return JSON.stringify([...new Set(ids)]);
}

/** The join condition of a `byIdList` read by the full (id, project_id) key, for rows that count only in a known project. */
export function ID_PROJECT_MATCH(alias: string): string {
  return `${alias}.id = json_extract(ids.value, '$[0]') AND ${alias}.project_id = json_extract(ids.value, '$[1]')`;
}

/** The bound list of `byIdList` with `ID_PROJECT_MATCH`: each (id, project id) pair once. */
export function idProjectListJson(pairs: Iterable<readonly [string, string]>): string {
  const seen = new Map<string, readonly [string, string]>();
  for (const pair of pairs) seen.set(JSON.stringify(pair), pair);
  return JSON.stringify([...seen.values()]);
}

/**
 * The name of the row's project, looked up through the primary key in a subquery of its own: one seek per row. A
 * `projects` table joined into a list was read first, or scanned once per row, once statistics said it was small. A
 * read of one project checks that project once before its statement instead, and a read across projects is driven by
 * `perTrackedProject`.
 */
export function PROJECT_NAME_SQL(alias: string): string {
  return PROJECT_COLUMN_SQL(alias, "name");
}

/** Another column of the row's project, as `PROJECT_NAME_SQL`. */
export function PROJECT_COLUMN_SQL(alias: string, column: "name" | "status" | "root_path"): string {
  return `(SELECT row_project.${column} FROM ${throughIndex("sqlite_autoindex_projects_1", "row_project")}
    WHERE row_project.id = ${alias}.project_id)`;
}

/**
 * A column of the row's Session, looked up by its key in a subquery of its own (as `PROJECT_NAME_SQL`). The key is
 * named: `sessions` has two unique indexes led by the id, and the statistics chose between them.
 */
export function SESSION_COLUMN_SQL(alias: string, column: string, key = "session_id"): string {
  return `(SELECT row_session.${column} FROM ${throughIndex("sqlite_autoindex_sessions_1", "row_session")}
    WHERE row_session.id = ${alias}.${key})`;
}

/**
 * A Session by its idempotency key (alias `s`), through the key's unique index. Read with its project as well, the
 * statistics chose between that index and the project's Session indexes.
 */
export const SESSION_BY_KEY = throughIndex("sqlite_autoindex_sessions_2", "s");

/** The title of the row's Session, as `SESSION_COLUMN_SQL`. */
export function SESSION_TITLE_SQL(alias: string): string {
  return SESSION_COLUMN_SQL(alias, "title");
}

/**
 * The row's Session is live, checked by its key in a scalar subquery of its own. Joined, or as an `EXISTS` that SQLite
 * turns into a join, the Session is a later loop of the statement, and SQLite builds a Bloom filter over a later
 * loop's whole table whenever the statistics make the earlier loops look larger than it.
 */
export function LIVE_SESSION_SQL(alias: string, key = "session_id"): string {
  return `(SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "row_session")}
    WHERE row_session.id = ${alias}.${key} AND row_session.voided_at IS NULL) = 1`;
}

/**
 * The events of an id list of Sessions: each Session by its key (alias `s`), then its events through their Session
 * index (alias `e`), for a read that keeps or checks something of the Session. Bound to `idListJson(sessionIds)`.
 * The event seek's key is the Session's id as an expression (`+s.id`), not the column: two column equalities make
 * SQLite derive `e.session_id = ids.value` as well, and the statistics chose which of the two keyed the seek, the other
 * then checked on every event.
 */
export const SESSION_EVENTS_FROM = `${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
  CROSS JOIN ${throughIndex("idx_events_session_occurred", "e")} ON e.session_id = +s.id`;

/**
 * The ids of the tracked projects, read in id order. `projects` has two indexes that start with the status; the one that also
 * holds the id answers without reading a row, and the statistics of an upgraded file (the older index analyzed, the
 * newer one not) chose the other and sorted.
 */
export const TRACKED_PROJECT_IDS_SQL = `SELECT p.id FROM ${throughIndex("idx_projects_status_id", "p")} WHERE p.status = 'tracked'`;

/**
 * The rows of every tracked project, the tracked projects driving: their ids (`projectIds`), then one seek of the named
 * index per project on its leading `project_id`. A list across projects checked against the tracked projects as a
 * filter left the walk to the planner (a seek per project, or the whole index), and a `projects` table joined without
 * its index was scanned once statistics called it small.
 */
export function perTrackedProject(index: NamedReadIndex, alias: string, given = false): string {
  return perProjectOf(trackedIdsSql(given), index, alias);
}

/**
 * The tracked project ids, or with `given` the one bound project's id when it is tracked (its `?` in the list's own
 * subquery, so a statement binds it before the parameters of its WHERE clause). Narrowed outside the list, by
 * `tracked.value = ?`, the bound id was a constant SQLite propagated into every column equal to the id, and the
 * statistics chose between the constant and the column for each seek after it, checking the other per row.
 */
function trackedIdsSql(given: boolean): string {
  return given ? `${TRACKED_PROJECT_IDS_SQL} AND p.id = ?` : TRACKED_PROJECT_IDS_SQL;
}

/**
 * As `perTrackedProject`, with each project's own row joined once per project through its key (alias
 * `tracked_project`), for a read that returns the project's name or root: a column of the outer loop, where
 * `PROJECT_COLUMN_SQL` was a subquery per row. The outer loop is still the subquery, so SQLite adds no Bloom filter to
 * the later loops. The project row's key is the id as an expression (`projectIds`).
 */
export function perTrackedProjectRow(index: NamedReadIndex, alias: string, given = false): string {
  return `${projectIds(trackedIdsSql(given))}
    CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "tracked_project")} ON tracked_project.id = +tracked.value
    CROSS JOIN ${throughIndex(index, alias)} ON ${alias}.project_id = tracked.value`;
}

/**
 * One bound project's rows, when it is tracked: its row by key (alias `tracked_project`, outer, one row in every
 * statistics an ANALYZE writes, which count a unique key's rows per key as one), then its rows through the named index. Its name and root are columns
 * of the outer loop, and its tracked state is checked once. Bound: the project id, twice, first. Each side takes the
 * id as its own parameter: an equality between the two columns put them in one class with the bound id, and the
 * statistics chose which member keyed the rows' seek, the other then checked on every row.
 */
export function givenTrackedProject(index: NamedReadIndex, alias: string): string {
  return `${throughIndex("sqlite_autoindex_projects_1", "tracked_project")}
    CROSS JOIN ${throughIndex(index, alias)}
      ON tracked_project.id = ? AND tracked_project.status = 'tracked' AND ${alias}.project_id = ?`;
}

/**
 * One project's rows in a correlated subquery (`projectRef` is the outer row's project id): a one-element JSON list
 * leads, then the named index. Led by the index itself, the subquery's later loops followed a table with statistics,
 * and SQLite added a Bloom filter to them when the statistics made its rows look many.
 */
export function ofProject(projectRef: string, index: NamedReadIndex, alias: string): string {
  return `json_each(json_array(${projectRef})) one_project
    CROSS JOIN ${throughIndex(index, alias)} ON ${alias}.project_id = one_project.value`;
}

/** As `perTrackedProject`, for the rows of every project, tracked or not; the list is still alias `tracked`. */
export function perProject(index: NamedReadIndex, alias: string): string {
  return perProjectOf(`SELECT p.id FROM ${throughIndex("sqlite_autoindex_projects_1", "p")}`, index, alias);
}

function perProjectOf(projectIdsSql: string, index: NamedReadIndex, alias: string): string {
  return `${projectIds(projectIdsSql)} CROSS JOIN ${throughIndex(index, alias)} ON ${alias}.project_id = tracked.value`;
}

/**
 * Project ids in id order as the statement's first loop (alias `tracked`, the id in `tracked.value`): a FROM-clause
 * subquery that `LIMIT -1` (no limit) keeps from being merged into the outer query, as SQLite merges no subquery with a
 * LIMIT into a join. SQLite adds a Bloom filter to a later loop only when every loop before it is a table with
 * statistics, and the subquery has none; driven by `projects` itself, the inner seek gained one, built by a pass over
 * the whole inner table, whenever the statistics made the outer rows look many. Cost: one index entry per project,
 * where a JSON list of them cost an aggregate and a parse besides.
 * The rows' index takes the id as a column; any other join from it takes it as an expression (`+tracked.value`), and
 * a join of a later table on the rows' project takes theirs as one too (`+i.project_id`): two column equalities with
 * one column put three columns in one equality class, and the statistics chose which member keyed each seek, the
 * others then checked per row (8 VM steps a row).
 */
function projectIds(projectIdsSql: string): string {
  return `(SELECT p.id AS value FROM (${projectIdsSql}) p ORDER BY p.id LIMIT -1) tracked`;
}

/**
 * One bound project is tracked (one `?`, the project id), as a WHERE term: an uncorrelated scalar subquery reaches no
 * table of the statement, so SQLite runs it once per statement (`OP_Once`) and tests the kept status in the first loop,
 * a compare per row of that loop. Nothing joins the project, so the term changes no loop's index, order or Bloom
 * filter, and the rows' own seek keeps its index order (a page stops at its LIMIT unsorted). Cost: one seek of the
 * projects' primary key per statement and a compare per row of the first loop; so it is for a first loop that is the
 * project's own seek, not one that reads every project's rows (a full-text match joins `TRACKED_PROJECT_OF` instead). As an `EXISTS` term, SQLite turned it into a join it placed and filtered by
 * the statistics, or tested it once per row; joined first by its key, a key the statistics claimed matched many rows
 * gave the loop after it a Bloom filter.
 */
export const GIVEN_PROJECT_TRACKED_SQL = `(SELECT given_project.status FROM ${throughIndex("sqlite_autoindex_projects_1", "given_project")}
  WHERE given_project.id = ?) = 'tracked'`;

/**
 * The row's project, when it is tracked, as a join right after the loop that reads the row (alias `row_tracked`): one
 * seek of the (status, id) index per row, answered from its entry, keyed by `projectId`, the row's project id as an SQL
 * expression. Only after a loop without statistics (an FTS match or a JSON list): SQLite builds no Bloom filter on a loop
 * that a loop without statistics precedes, and after a table with them it built one over `projects` when the statistics
 * made the rows look many. Where the row's own seek is keyed by an expression too (an attention preference by its JSON
 * key), the caller passes the column as an expression (`+a.project_id`): an equality between the two columns put them
 * in one class and the statistics chose which side computed the key. A row read by its rowid passes the column itself,
 * which saves the copy the expression costs (one VM step per row). Cost: a seek per row, where the tracked list
 * (`TRACKED_PROJECT_SQL`) was a list probe per row and its build.
 */
export function TRACKED_PROJECT_OF(projectId: string): string {
  return `${throughIndex("idx_projects_status_id", "row_tracked")}
    ON row_tracked.status = 'tracked' AND row_tracked.id = ${projectId}`;
}

/**
 * The row's project is tracked: the tracked projects are read once, as a list each row is checked against. Not a
 * join, which the statistics ordered or turned into a scan of `projects` per row, and not a lookup per row. It is a
 * filter only where the statement's walk is fixed by its other conditions (a named index, a rowid list, a single
 * candidate index); on its own it can drive a seek of the project index, which the planner may or may not choose.
 */
export function TRACKED_PROJECT_SQL(alias: string): string {
  return `${alias}.project_id IN (${TRACKED_PROJECT_IDS_SQL})`;
}
