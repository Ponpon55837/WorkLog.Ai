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
 * The project of a row of a project-owned table, looked up by its unique id in a subquery of its own. A one-table
 * lookup by a unique key is planned by that key whatever the statistics say; a `projects` table joined into a list was
 * read first, or scanned once per row, once statistics said it was small. A read of one project checks that project
 * once before its statement instead, and a count across projects reads the projects first
 * (`FROM projects p CROSS JOIN t ON t.project_id = p.id`), one index seek each.
 */
export function PROJECT_NAME_SQL(alias: string): string {
  return `(SELECT name FROM projects WHERE id = ${alias}.project_id)`;
}

/** The title of the row's Session, looked up by its key in a subquery of its own (as `PROJECT_NAME_SQL`). */
export function SESSION_TITLE_SQL(alias: string): string {
  return `(SELECT title FROM sessions WHERE id = ${alias}.session_id)`;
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
 * The rows of every tracked project, the tracked projects driving: their ids as one list (alias `tracked`, the id in
 * `tracked.value`, in id order), then one seek of the named index per project on its leading `project_id`. A list
 * across projects checked against the tracked projects as a filter left the walk to the planner (a seek per project,
 * or the whole index), and a `projects` table joined without its index was scanned once statistics called it small.
 * The list is a JSON list, not the `projects` rows, because SQLite adds a Bloom filter to an inner seek only when the
 * outer loop is a table with statistics: driven by `projects`, the inner seek gained one, built by a pass over the
 * whole inner table, whenever the statistics made the outer rows look many.
 */
export function perTrackedProject(index: NamedReadIndex, alias: string): string {
  return `json_each((SELECT json_group_array(p.id) FROM (${TRACKED_PROJECT_IDS_SQL} ORDER BY p.id) p)) tracked
    CROSS JOIN ${throughIndex(index, alias)} ON ${alias}.project_id = tracked.value`;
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
