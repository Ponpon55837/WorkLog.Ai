import { throughIndex, type NamedReadIndex } from "../database-schema.js";

/**
 * SQL shapes that leave the planner one way to read: one candidate index per table and a fixed loop order
 * (docs/architecture.md, "資料庫沒有規劃器統計").
 *
 * An id list drives through one named index: `FROM ${byIdList(index, "t")} ON t.id = ids.value`, every other
 * condition a check on the row the index entry found. The index is a required argument because the list alone does
 * not fix the read: `sessions` has two unique indexes that start with the id. Written as
 * `id IN (list) AND project_id = ?`, the planner picked between the id index and the project index by its default
 * estimates, and walked the whole project for a list of 20 ids.
 */
export function byIdList(index: NamedReadIndex, alias: string): string {
  return `json_each(?) ids CROSS JOIN ${throughIndex(index, alias)}`;
}

/** The bound list of `byIdList`: each id once, as `IN` matched it once, where a join would return a row per repeat. */
export function idListJson(ids: Iterable<string | number>): string {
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
 * `projects` table joined into a list is a loop whose place the planner chooses. A
 * read of one project checks that project once before its statement instead, and a read across projects is driven by
 * `perTrackedProject`.
 */
export function PROJECT_NAME_SQL(alias: string): string {
  return PROJECT_COLUMN_SQL(alias, "name");
}

/** Another column of the row's project, as `PROJECT_NAME_SQL`. */
export function PROJECT_COLUMN_SQL(alias: string, column: "name" | "status" | "root_path" | "walk_seq"): string {
  return `(SELECT row_project.${column} FROM ${throughIndex("sqlite_autoindex_projects_1", "row_project")}
    WHERE row_project.id = ${alias}.project_id)`;
}

/** The number the path tables name one bound project by (one `?`, the project id): a constant of the statement. */
export const PROJECT_NUMBER_SQL = `(SELECT given_project.walk_seq FROM ${throughIndex("sqlite_autoindex_projects_1", "given_project")}
  WHERE given_project.id = ?)`;

/** As `PROJECT_NUMBER_SQL`, NULL for a project that is not tracked: comparing a row with it checks both at once. */
export const TRACKED_PROJECT_NUMBER_SQL = `(SELECT given_project.walk_seq FROM ${throughIndex("sqlite_autoindex_projects_1", "given_project")}
  WHERE given_project.id = ? AND given_project.status = 'tracked')`;

/**
 * A column of the row's Session, looked up by its key in a subquery of its own (as `PROJECT_NAME_SQL`). The key is
 * named: `sessions` has two unique indexes led by the id, so the name leaves one.
 */
export function SESSION_COLUMN_SQL(alias: string, column: string, key = "session_id"): string {
  return `(SELECT row_session.${column} FROM ${throughIndex("sqlite_autoindex_sessions_1", "row_session")}
    WHERE row_session.id = ${alias}.${key})`;
}

/**
 * A Session by its idempotency key (alias `s`), through the key's unique index. Read with its project as well, the
 * planner chose between that index and the project's Session indexes.
 */
export const SESSION_BY_KEY = throughIndex("sqlite_autoindex_sessions_2", "s");

/** The title of the row's Session, as `SESSION_COLUMN_SQL`. */
export function SESSION_TITLE_SQL(alias: string): string {
  return SESSION_COLUMN_SQL(alias, "title");
}

/**
 * The row's Session is live, checked by its key in a scalar subquery of its own. Joined, or as an `EXISTS` that SQLite
 * turns into a join, the Session is a loop whose place in the statement the planner chooses; as a subquery the
 * statement's loop order stays the one it is written in.
 */
export function LIVE_SESSION_SQL(alias: string, key = "session_id"): string {
  return `(SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "row_session")}
    WHERE row_session.id = ${alias}.${key} AND row_session.voided_at IS NULL) = 1`;
}

/**
 * The events of an id list of Sessions: each Session by its key (alias `s`), then its events through their Session
 * index (alias `e`), for a read that keeps or checks something of the Session. Bound to `idListJson(sessionIds)`.
 * The event seek's key is the Session's id as an expression (`+s.id`), not the column: two column equalities make
 * SQLite derive `e.session_id = ids.value` as well, and the planner chose which of the two keyed the seek, the other
 * then checked on every event.
 */
export const SESSION_EVENTS_FROM = `${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
  CROSS JOIN ${throughIndex("idx_events_session_occurred", "e")} ON e.session_id = +s.id`;

/**
 * The ids of the tracked projects, read in id order. `projects` has two indexes that start with the status; the one that also
 * holds the id answers without reading a row; the name leaves it the one candidate, where the planner could take the
 * other and sort.
 */
export const TRACKED_PROJECT_IDS_SQL = `SELECT p.id FROM ${throughIndex("idx_projects_status_id", "p")} WHERE p.status = 'tracked'`;

/**
 * The rows of every tracked project, the tracked projects driving: their ids (`projectIds`), then one seek of the named
 * index per project on its leading `project_id`. A list across projects checked against the tracked projects as a
 * filter left the walk to the planner (a seek per project, or the whole index), and a `projects` table joined without
 * its index is a loop whose place and index the planner chooses.
 */
export function perTrackedProject(index: NamedReadIndex, alias: string, given = false): string {
  return perProjectOf(trackedIdsSql(given), index, alias);
}

/**
 * The tracked project ids, or with `given` the one bound project's id when it is tracked (its `?` in the list's own
 * subquery, so a statement binds it before the parameters of its WHERE clause). Narrowed outside the list, by
 * `tracked.value = ?`, the bound id was a constant SQLite propagated into every column equal to the id, and the
 * planner chose between the constant and the column for each seek after it, checking the other per row.
 */
function trackedIdsSql(given: boolean): string {
  return given ? `${TRACKED_PROJECT_IDS_SQL} AND p.id = ?` : TRACKED_PROJECT_IDS_SQL;
}

/**
 * The projects that lead a read with a second list between them and the rows (alias `tracked`, the id in
 * `tracked.value`): the tracked projects or every project, with `given` the one bound project (one `?`). Part of the
 * reading statement, so the read runs no statement for its projects.
 */
export function leadingProjects(which: "tracked" | "all", given: boolean): string {
  if (which === "tracked") return projectIds(trackedIdsSql(given));
  const every = `SELECT p.id FROM ${throughIndex("sqlite_autoindex_projects_1", "p")}`;
  return projectIds(given ? `${every} WHERE p.id = ?` : every);
}

/** As `leadingProjects`, with the number the path tables name each project by in `lead.walk_seq`: a seek per project. */
export function leadingProjectNumbers(which: "tracked" | "all", given: boolean): string {
  return `${leadingProjects(which, given)}
    CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "lead")} ON lead.id = +tracked.value`;
}

/**
 * As `perTrackedProject`, with each project's own row joined once per project through its key (alias
 * `tracked_project`), for a read that returns the project's name or root: a column of the outer loop, where
 * `PROJECT_COLUMN_SQL` was a subquery per row. The outer loop is still the subquery, so the loop order stays as written. The project row's key is the id as an expression (`projectIds`).
 */
export function perTrackedProjectRow(index: NamedReadIndex, alias: string, given = false): string {
  return `${projectIds(trackedIdsSql(given))}
    CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "tracked_project")} ON tracked_project.id = +tracked.value
    CROSS JOIN ${throughIndex(index, alias)} ON ${alias}.project_id = tracked.value`;
}

/**
 * One bound project's rows, when it is tracked: its row by key (alias `tracked_project`, outer, one row by
 * its unique key), then its rows through the named index. Its name and root are columns
 * of the outer loop, and its tracked state is checked once. Bound: the project id, twice, first. Each side takes the
 * id as its own parameter: an equality between the two columns put them in one class with the bound id, and the
 * planner chose which member keyed the rows' seek, the other then checked on every row.
 */
export function givenTrackedProject(index: NamedReadIndex, alias: string): string {
  return `${throughIndex("sqlite_autoindex_projects_1", "tracked_project")}
    CROSS JOIN ${throughIndex(index, alias)}
      ON tracked_project.id = ? AND tracked_project.status = 'tracked' AND ${alias}.project_id = ?`;
}

/**
 * One project's rows in a correlated subquery (`projectRef` is the outer row's project id): a one-element JSON list
 * leads, then the named index, so the subquery's loop order is fixed: the list, then the index.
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
 * LIMIT into a join, so the projects stay the first loop whatever the planner estimates. Cost: one index entry per project,
 * where a JSON list of them cost an aggregate and a parse besides.
 * The rows' index takes the id as a column; any other join from it takes it as an expression (`+tracked.value`), and
 * a join of a later table on the rows' project takes theirs as one too (`+i.project_id`): two column equalities with
 * one column put three columns in one equality class, and the planner chose which member keyed each seek, the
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
 * project's own seek, not one that reads every project's rows (a full-text match compares its document with
 * `TRACKED_PROJECT_NUMBER_SQL` instead). As an `EXISTS` term, SQLite turned it into a join whose place the planner
 * chose, or tested it once per row.
 */
export const GIVEN_PROJECT_TRACKED_SQL = `(SELECT given_project.status FROM ${throughIndex("sqlite_autoindex_projects_1", "given_project")}
  WHERE given_project.id = ?) = 'tracked'`;

/**
 * The row's project, when it is tracked, as a join right after the loop that reads the row (alias `row_tracked`): one
 * seek of the (status, id) index per row, answered from its entry, keyed by `projectId`, the row's project id as an SQL
 * expression. Only after a loop that a CROSS JOIN keeps first (an FTS match or a JSON list). Where the row's own seek is keyed by an expression too (an attention preference by its JSON
 * key), the caller passes the column as an expression (`+a.project_id`): an equality between the two columns put them
 * in one class and the planner chose which side computed the key. A row read by its rowid passes the column itself,
 * which saves the copy the expression costs (one VM step per row). Cost: a seek per row, where the tracked list
 * (`TRACKED_PROJECT_SQL`) was a list probe per row and its build.
 */
export function TRACKED_PROJECT_OF(projectId: string): string {
  return `${throughIndex("idx_projects_status_id", "row_tracked")}
    ON row_tracked.status = 'tracked' AND row_tracked.id = ${projectId}`;
}

/**
 * The row's project is tracked: the tracked projects are read once, as a list each row is checked against. Not a
 * join, whose place and index the planner chooses, and not a lookup per row. It is a
 * filter only where the statement's walk is fixed by its other conditions (a named index, a rowid list, a single
 * candidate index); on its own it can drive a seek of the project index, which the planner may or may not choose.
 */
export function TRACKED_PROJECT_SQL(alias: string): string {
  return `${alias}.project_id IN (${TRACKED_PROJECT_IDS_SQL})`;
}
