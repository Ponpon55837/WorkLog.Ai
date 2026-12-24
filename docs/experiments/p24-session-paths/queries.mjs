/* The reads the spec gives each index, written out. `INDEXED BY` as the product's `throughIndex` does. */
const PATHS = (index) => `session_paths INDEXED BY ${index}`;
const NARROW = "key_head = 1 AND role = 'changed' AND file_count <= 20";
const PAGE = "ORDER BY completed_at DESC, session_walk_seq DESC LIMIT :limit";
const BEFORE = "(completed_at, session_walk_seq) < (:t, :seq)";
const OWN_KEY = "project_id = :project AND path_key = :key";

export const QUERIES = {
  "framework: rows of a Session": {
    index: "sqlite_autoindex_session_paths_1",
    sql: "SELECT * FROM session_paths WHERE session_id = :session ORDER BY session_id, path_exact",
  },
  "6a key page": {
    index: "idx_session_paths_key",
    sql: `SELECT session_id, completed_at, session_walk_seq FROM ${PATHS("idx_session_paths_key")}
      WHERE key_hash = :keyHash AND key_head = 1 AND ${OWN_KEY} AND ${BEFORE} ${PAGE}`,
  },
  "6a first change": {
    index: "idx_session_paths_key",
    sql: `SELECT completed_at FROM ${PATHS("idx_session_paths_key")}
      WHERE key_hash = :keyHash AND key_head = 1 AND ${OWN_KEY} ORDER BY completed_at, session_walk_seq LIMIT 1`,
  },
  "6a exact page": {
    index: "idx_session_paths_exact",
    sql: `SELECT session_id, completed_at, session_walk_seq FROM ${PATHS("idx_session_paths_exact")}
      WHERE exact_hash = :exactHash AND project_id = :project AND path_exact = :exact AND ${BEFORE} ${PAGE}`,
  },
  "onDifference: latest again": {
    index: "idx_session_paths_narrow",
    sql: `SELECT completed_at FROM ${PATHS("idx_session_paths_narrow")}
      WHERE key_hash = :keyHash AND ${NARROW} AND ${OWN_KEY} ORDER BY completed_at DESC, session_walk_seq DESC LIMIT 1`,
  },
  "6b/6c newest of a path, after a cursor": {
    index: "idx_session_paths_narrow",
    sql: `SELECT session_id, completed_at, session_walk_seq FROM ${PATHS("idx_session_paths_narrow")}
      WHERE key_hash = :keyHash AND ${NARROW} AND ${OWN_KEY} AND ${BEFORE} ${PAGE}`,
  },
  "hints: since 30 days": {
    index: "idx_session_paths_narrow",
    sql: `SELECT COUNT(*) AS n FROM ${PATHS("idx_session_paths_narrow")}
      WHERE key_hash = :keyHash AND ${NARROW} AND ${OWN_KEY} AND completed_at >= :since`,
  },
  "6f confirmed only": {
    index: "idx_session_paths_narrow",
    sql: `SELECT session_id FROM ${PATHS("idx_session_paths_narrow")}
      WHERE key_hash = :keyHash AND ${NARROW} AND ${OWN_KEY} AND confirmed = 1 ${PAGE}`,
  },
  "path_stats of a path": {
    index: "PRIMARY KEY",
    sql: "SELECT * FROM path_stats WHERE project_id = :project AND path_key = :key",
  },
  "6c next member of a directory": {
    index: "PRIMARY KEY",
    sql: `SELECT path_key FROM path_stats
      WHERE project_id = :project AND path_key >= :from AND path_key < :to ORDER BY path_key LIMIT 1`,
  },
  "completeness of a project": {
    index: "PRIMARY KEY",
    sql: "SELECT 1 AS n FROM projection_skips WHERE name = 'session_paths' AND project_id = :project LIMIT 1",
  },
};

/** The parameters a statement names, of those given. */
export function given(sql, values) {
  return Object.fromEntries(Object.entries(values).filter(([name]) => new RegExp(`:${name}\\b`).test(sql)));
}

/** Direct children files of a directory, jumping over each subdirectory. */
export function directChildren(statement, project, directory) {
  const prefix = directory === "." ? "" : directory === "/" ? "/" : `${directory}/`;
  // Everything that starts with the prefix; the whole project for the root.
  const to = prefix === "" ? "\u{10ffff}\u{10ffff}" : `${prefix.slice(0, -1)}0`;
  const found = [];
  for (let from = prefix; ;) {
    const row = statement.get({ project, from, to });
    if (!row) return found;
    const slash = row.path_key.indexOf("/", prefix.length);
    if (slash < 0) {
      found.push(row.path_key);
      from = `${row.path_key}\0`;
    } else {
      from = `${row.path_key.slice(0, slash)}0`;
    }
  }
}
