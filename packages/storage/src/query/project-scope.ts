/**
 * The project of a row of a project-owned table, looked up by its unique id in a subquery of its own. A one-table
 * lookup by a unique key is planned by that key whatever the planner statistics say; a `projects` table joined into a
 * list was read first, or scanned once per row, once statistics said it was small (docs/architecture.md,
 * "查詢計畫不依賴統計"). A read of one project checks that project once before its statement instead, and a count across
 * projects reads the projects first (`FROM projects p CROSS JOIN t ON t.project_id = p.id`), one index seek each.
 */
export function PROJECT_NAME_SQL(alias: string): string {
  return `(SELECT name FROM projects WHERE id = ${alias}.project_id)`;
}

/**
 * The row's project is tracked: the tracked projects are read once, as a list each row is checked against. Not a
 * join, which the statistics ordered or turned into a scan of `projects` per row, and not a lookup per row. It is a
 * filter only where the statement's walk is fixed by its other conditions (an `INDEXED BY`, a rowid list, a single
 * candidate index); on its own it can drive a seek of the project index, which the planner may or may not choose.
 */
export function TRACKED_PROJECT_SQL(alias: string): string {
  return `${alias}.project_id IN (SELECT id FROM projects WHERE status = 'tracked')`;
}
