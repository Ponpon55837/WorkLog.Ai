// Shared by the p26-directory-merge scripts: the experiment tables, synthetic data, work meter and cursor.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const PROJECT = "p1";

/**
 * Table shapes. `brief` is the shape in the brief; `partial` only changes the index; `dirStats` is alternative 甲 and
 * `dirRows` alternative 乙. A voided Session has no rows (the projection removes them).
 */
export function createDatabase(shape = "brief", file = ":memory:") {
  const db = new DatabaseSync(file);
  const rowDir = shape === "dirRows" || shape === "all" ? ", dir_key TEXT NOT NULL" : "";
  const statDir =
    shape === "dirStats" || shape === "all" ? ", dir_key TEXT NOT NULL, last_at TEXT, last_seq INTEGER" : "";
  db.exec(`PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
    CREATE TABLE session_paths(session_id TEXT NOT NULL, project_id TEXT NOT NULL, path_key TEXT NOT NULL,
      role TEXT NOT NULL, completed_at TEXT NOT NULL, walk_seq INTEGER NOT NULL${rowDir});
    CREATE UNIQUE INDEX ux_session_paths ON session_paths(session_id, path_key);
    CREATE TABLE path_stats(project_id TEXT NOT NULL, path_key TEXT NOT NULL, changed INTEGER NOT NULL${statDir},
      PRIMARY KEY(project_id, path_key)) WITHOUT ROWID;`);
  if (shape === "partial") {
    db.exec(`CREATE INDEX idx_paths ON session_paths(project_id, path_key, completed_at, walk_seq, session_id)
      WHERE role = 'changed'`);
  } else {
    db.exec("CREATE INDEX idx_paths ON session_paths(project_id, path_key, completed_at, walk_seq)");
  }
  if (shape === "dirRows" || shape === "all") {
    db.exec(`CREATE INDEX idx_paths_dir ON session_paths(project_id, dir_key, completed_at, walk_seq, session_id)
      WHERE role = 'changed'`);
  }
  if (shape === "dirStats" || shape === "all")
    db.exec("CREATE INDEX idx_stats_dir ON path_stats(project_id, dir_key, last_at, last_seq)");
  return db;
}

export const dirOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");

/** Seconds after a fixed start; three arrivals share an instant, so `walk_seq` has ties to break. */
export const instant = (tick) => new Date(Date.UTC(2026, 0, 1) + tick * 1000).toISOString();

const columns = (db, table) =>
  db
    .prepare(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .map((r) => r.name);

/** The writer of the projection. Every statement is prepared once, so a meter can total their VM steps. */
export function createWriter(db, meter = createMeter(db)) {
  const rowDir = columns(db, "session_paths").includes("dir_key");
  const statDir = columns(db, "path_stats").includes("dir_key");
  const row = `INSERT INTO session_paths VALUES (?, ?, ?, ?, ?, ?${rowDir ? ", ?" : ""})`;
  const stat = statDir
    ? `INSERT INTO path_stats VALUES (?, ?, 1, ?, ?, ?) ON CONFLICT DO UPDATE SET changed = changed + 1,
         last_at = CASE WHEN (excluded.last_at, excluded.last_seq) > (COALESCE(last_at, ''), COALESCE(last_seq, 0))
           THEN excluded.last_at ELSE last_at END,
         last_seq = CASE WHEN (excluded.last_at, excluded.last_seq) > (COALESCE(last_at, ''), COALESCE(last_seq, 0))
           THEN excluded.last_seq ELSE last_seq END`
    : "INSERT INTO path_stats VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET changed = changed + 1";
  return {
    add({ id, at, seq, paths, role = "changed", project = PROJECT }) {
      for (const path of paths) {
        meter.run(row, id, project, path, role, at, seq, ...(rowDir ? [dirOf(path)] : []));
        if (role === "changed") meter.run(stat, project, path, ...(statDir ? [dirOf(path), at, seq] : []));
      }
    },
    /** Void and permanent deletion: both remove the Session's rows from the projection. */
    remove(id) {
      const rows = meter.all("SELECT project_id, path_key, role FROM session_paths WHERE session_id = ?", id);
      meter.run("DELETE FROM session_paths WHERE session_id = ?", id);
      for (const { project_id: project, path_key: path, role } of rows) {
        if (role !== "changed") continue;
        meter.run("UPDATE path_stats SET changed = changed - 1 WHERE project_id = ? AND path_key = ?", project, path);
        if (!statDir) continue;
        meter.run(
          `UPDATE path_stats SET (last_at, last_seq) = (SELECT completed_at, walk_seq FROM session_paths
             WHERE project_id = ?1 AND path_key = ?2 AND role = 'changed' ORDER BY completed_at DESC, walk_seq DESC
             LIMIT 1) WHERE project_id = ?1 AND path_key = ?2`,
          project,
          path,
        );
      }
    },
  };
}

/** Counts what a read costs: statement executions, rows returned to JS and SQLite VM steps. */
export function createMeter(db) {
  const statements = new Map();
  const meter = {
    executions: 0,
    rows: 0,
    statement(sql) {
      let statement = statements.get(sql);
      if (!statement) statements.set(sql, (statement = db.prepare(sql)));
      return statement;
    },
    run(sql, ...parameters) {
      meter.executions += 1;
      meter.statement(sql).run(...parameters);
    },
    get(sql, ...parameters) {
      meter.executions += 1;
      const row = meter.statement(sql).get(...parameters);
      if (row) meter.rows += 1;
      return row;
    },
    all(sql, ...parameters) {
      meter.executions += 1;
      const rows = meter.statement(sql).all(...parameters);
      meter.rows += rows.length;
      return rows;
    },
    *iterate(sql, ...parameters) {
      meter.executions += 1;
      for (const row of meter.statement(sql).iterate(...parameters)) {
        meter.rows += 1;
        yield row;
      }
    },
    reset() {
      meter.executions = 0;
      meter.rows = 0;
      for (const statement of statements.values()) statement.resetStats();
    },
    vmSteps() {
      let total = 0;
      for (const statement of statements.values()) total += statement.stat("vmStep");
      return total;
    },
  };
  return meter;
}

/** The cursor: the last item's sort key and a fingerprint of everything that decides which list it belongs to. */
export function fingerprint(databaseId, directory, project = PROJECT) {
  const query = JSON.stringify([databaseId, "directory-history", 1, project, directory, "changed"]);
  return createHash("sha256").update(query).digest("base64url").slice(0, 16);
}

export const encodeCursor = (item, print) =>
  Buffer.from(JSON.stringify([item.at, item.seq, print])).toString("base64url");

export function decodeCursor(cursor, print) {
  if (cursor === undefined) return undefined;
  const [at, seq, seen] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  if (seen !== print) throw new Error("invalid_cursor");
  return { at, seq };
}

export function random(seed) {
  let state = seed >>> 0 || 1;
  return (bound) => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state % bound;
  };
}
