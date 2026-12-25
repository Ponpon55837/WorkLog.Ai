// What the experiment adds beside the report rule: the two indexes and the query of pages by file. `copy.mjs` puts this file into
// the compiled copy as `p30-whole.js`; `mutant(name)` switches one wrong version on.
const is = (name) => globalThis.p30Mutant !== undefined && globalThis.p30Mutant.split(" + ").includes(name);

/* ------------------------------------------------------------------- time */
/** An index stores its expression without an alias, and a query may use one: SQLite matches the column, not the text. */
export const statusSql = (s = "") =>
  `COALESCE(CASE WHEN json_valid(${s}verification_json) THEN json_extract(${s}verification_json,'$.status') END, 'not_supplied')`;
/** Both times are readable: the start's instant triggers refuse anything else. */
export const lengthSql = (s = "") => `CASE WHEN ${s}started_at IS NULL OR ${s}started_at >= ${s}completed_at THEN 0
  ELSE CAST(ROUND((julianday(${s}completed_at) - julianday(${s}started_at)) * 86400000) AS INTEGER) END`;
export const COMPLETED = "idx_sessions_project_voided_completed";
export const LENGTH = "idx_sessions_project_voided_length";
export const WIDE_SQL = `CREATE INDEX ${COMPLETED} ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC, started_at, ${statusSql()})`;
export const LENGTH_INDEX_SQL = `CREATE INDEX ${LENGTH} ON sessions(project_id, voided_at, ${lengthSql()} DESC)`;

export const wholeSql = () => `DROP INDEX ${COMPLETED}; ${WIDE_SQL}; ${LENGTH_INDEX_SQL};`;

export const DAILY_SQL = () => `SELECT substr(completed_at, 1, 10) AS day, COUNT(*) AS n, SUM(${statusSql()} = 'passed') AS passed,
    SUM(${statusSql()} = 'failed') AS failed
  FROM sessions INDEXED BY ${COMPLETED}
  WHERE project_id = ? ${is("voided Sessions counted") ? "" : "AND voided_at IS NULL"} GROUP BY 1 ORDER BY 1`;
export const LONGEST_SQL = () => `SELECT ${lengthSql()} AS ms FROM sessions INDEXED BY ${LENGTH}
  WHERE project_id = ? AND voided_at IS NULL ORDER BY ${lengthSql()} DESC LIMIT 1`;
/** In progress at ?2: started before it, completed at or after it, and no later than the longest Session after it. */
export const CROSSING_SQL = () => `SELECT COUNT(*) AS n FROM sessions INDEXED BY ${COMPLETED}
  WHERE project_id = ?1 AND voided_at IS NULL AND completed_at >= ?2 AND completed_at <= ?3
    AND started_at < ?2 AND started_at <= completed_at`;
export function crossing(db, projectId, at) {
  const ms = db.prepare(LONGEST_SQL()).get(projectId)?.ms ?? 0;
  const last = Date.parse(at) + (is("the longest is halved") ? Math.floor(ms / 2) : ms);
  const until = last > 253402300799999 ? "9999-12-31T23:59:59.999Z" : new Date(last).toISOString();
  return db.prepare(CROSSING_SQL()).get(projectId, at, until).n;
}

/* ------------------------------------------------------------------- pages */
const NEAR = `SELECT DISTINCT s.session_id FROM json_each(?2) w CROSS JOIN session_paths s
    ON s.exact_hash = w.value ->> 0 AND s.path_exact = w.value ->> 1 AND s.project_id = ?1
  WHERE s.role = 'changed' AND s.confirmed = 1`;
/**
 * A page of the project is about `files` when it cites a Session that changed one, or one linked to such a Session. Nothing
 * is stored for pages: the project's pages are opened, and each source is looked up in the near set.
 */
export const PAGES_BY_FILE = () => `WITH near AS MATERIALIZED (${NEAR}), wide AS (SELECT session_id FROM near
    UNION SELECT l.related_session_id FROM near CROSS JOIN session_links l ON l.session_id = near.session_id AND l.removed_at IS NULL
    UNION SELECT l.session_id FROM near CROSS JOIN session_links l ON l.related_session_id = near.session_id AND l.removed_at IS NULL)
  SELECT k.id FROM knowledge_pages k WHERE k.project_id = ?1 AND EXISTS (SELECT 1 FROM json_each(k.sections_json) section,
      json_each(section.value, '$.sourceSessionIds${is("a page keeps its first source") ? "[0]" : ""}') c WHERE c.value IN (SELECT session_id FROM wide)) ORDER BY 1`;
