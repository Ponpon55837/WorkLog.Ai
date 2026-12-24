// Synthetic directories for the measurements, loaded in bulk. Session i (0-based) has walk_seq i + 1 and completes at
// instant floor(i / 3), so the list of a directory every Session touches is simply i descending.
import { createDatabase, dirOf, instant, PROJECT } from "./lib.mjs";

export const sessionAt = (i) => ({ id: `s${i + 1}`, at: instant(Math.floor(i / 3)), seq: i + 1 });

export function load(db, sessions) {
  const columns = (table) => db.prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('${table}')`).get().n;
  const rowDir = columns("session_paths") === 7;
  const insert = db.prepare(`INSERT INTO session_paths VALUES (?, ?, ?, ?, ?, ?${rowDir ? ", ?" : ""})`);
  db.exec("BEGIN");
  for (const { id, at, seq, paths, role = "changed" } of sessions) {
    for (const path of paths) insert.run(id, PROJECT, path, role, at, seq, ...(rowDir ? [dirOf(path)] : []));
  }
  const dir =
    "CASE WHEN instr(path_key, '/') > 0 THEN rtrim(rtrim(path_key, replace(path_key, '/', '')), '/') ELSE '.' END";
  db.exec(
    columns("path_stats") === 6
      ? `INSERT INTO path_stats SELECT project_id, path_key, SUM(role = 'changed'), ${dir}, MAX(completed_at),
           MAX(walk_seq) FROM session_paths GROUP BY project_id, path_key`
      : `INSERT INTO path_stats SELECT project_id, path_key, SUM(role = 'changed') FROM session_paths
           GROUP BY project_id, path_key`,
  );
  db.exec("COMMIT");
}

/** `files` files directly in src, `perFile` Sessions each, every Session changing `perSession` of them. */
export function* uniform(files, perSession, perFile) {
  const count = (files * perFile) / perSession;
  for (let i = 0; i < count; i += 1) {
    const paths = [];
    for (let j = 0; j < perSession; j += 1) paths.push(`src/f${(i * perSession + j) % files}.ts`);
    yield { ...sessionAt(i), paths };
  }
}

export function grid(files, perSession, perFile, shape = "all", file) {
  const db = createDatabase(shape, file);
  load(db, uniform(files, perSession, perFile));
  return db;
}
