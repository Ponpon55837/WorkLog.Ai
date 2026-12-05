/**
 * A read of rows by a list of ids, with the list as the driving table: `FROM ${ID_LIST} CROSS JOIN t ON t.id =
 * ids.value`, every other condition a check on the row the unique id found. Written as `id IN (list) AND project_id = ?`
 * the planner picks between the id index and the project index from planner statistics, and without statistics walked
 * the whole project for a list of 20 ids (docs/architecture.md, "查詢計畫不依賴統計").
 */
export const ID_LIST = "json_each(?) ids";

/**
 * The bound argument of `ID_LIST`: each id once, as `IN` matched it once, where a join would return a row per repeat.
 */
export function idListJson(ids: Iterable<string>): string {
  return JSON.stringify([...new Set(ids)]);
}

/**
 * The join condition of an `ID_LIST` read by the full (id, project_id) key, for a list of rows that count only in a
 * known project. `sessions` has two unique indexes that start with the id (the primary key and `idx_sessions_id_project`),
 * and the planner statistics chose between them even given both columns, so a read of Sessions by this key names
 * `INDEXED BY idx_sessions_id_project`.
 */
export function ID_PROJECT_MATCH(alias: string): string {
  return `${alias}.id = json_extract(ids.value, '$[0]') AND ${alias}.project_id = json_extract(ids.value, '$[1]')`;
}

/** The bound argument of `ID_LIST` with `ID_PROJECT_MATCH`: each (id, project id) pair once. */
export function idProjectListJson(pairs: Iterable<readonly [string, string]>): string {
  const seen = new Map<string, readonly [string, string]>();
  for (const pair of pairs) seen.set(JSON.stringify(pair), pair);
  return JSON.stringify([...seen.values()]);
}
