/*
 * What each table and index of the upgraded file takes (`dbstat`), and what the file would take with one change each:
 * a copy is changed with SQL and rebuilt with VACUUM INTO, and the rebuilt file is compared with the rebuilt original.
 * `node sizes.mjs --work=<directory> --tier=M --variant=<one of VARIANTS>`; one variant per process, so they run together.
 */
import console from "node:console";
import { rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { copyOfData, option, work } from "./lib.mjs";

const PATH_IDS = `
  CREATE TABLE path_names (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE);
  INSERT INTO path_names (path) SELECT path_exact FROM session_paths UNION SELECT path_key FROM session_paths;
  CREATE TABLE sp2 (session INTEGER NOT NULL, path INTEGER NOT NULL, key INTEGER NOT NULL, project INTEGER NOT NULL,
    key_head INTEGER NOT NULL, role INTEGER NOT NULL, file_count INTEGER NOT NULL, completed_at INTEGER NOT NULL,
    verification INTEGER NOT NULL, confirmed INTEGER NOT NULL, PRIMARY KEY (session, path)) WITHOUT ROWID;
  INSERT INTO sp2 SELECT sp.session_walk_seq, e.id, k.id, p.rowid, key_head, role = 'changed', file_count, completed_at,
      0, confirmed FROM session_paths sp JOIN path_names e ON e.path = sp.path_exact
      JOIN path_names k ON k.path = sp.path_key JOIN projects p ON p.id = sp.project_id
      ORDER BY 1, 2;
  CREATE INDEX sp2_key ON sp2(project, key, completed_at DESC, session DESC);
  CREATE INDEX sp2_exact ON sp2(project, path, completed_at DESC, session DESC);
  CREATE INDEX sp2_narrow ON sp2(project, key, completed_at DESC, session DESC)
    WHERE key_head = 1 AND role = 1 AND file_count <= 20;
  DROP TABLE session_paths;`;
const VARIANTS = {
  original: "",
  "basename-knowledge-only": `DROP INDEX idx_search_paths_basename;
    CREATE INDEX idx_search_paths_basename ON search_paths(project_id, basename) WHERE doc_type = 'knowledge';`,
  "no-related-work-table": `DROP TABLE related_work_paths; DROP TRIGGER trg_related_work_insert;
    DROP TRIGGER trg_related_work_update; DROP TRIGGER trg_related_work_project_update; DROP TABLE related_work_dirty;`,
  "no-narrow-index": "DROP INDEX idx_session_paths_narrow;",
  "no-rank-index": "DROP INDEX idx_path_stats_rank;",
  "path-ids": PATH_IDS,
};
const variant = option("variant", "original");
const copy = copyOfData(`size-${variant}`);
const db = new DatabaseSync(copy.database);
db.exec("PRAGMA synchronous = OFF; PRAGMA cache_size = -200000");
db.exec(VARIANTS[variant]);
const rebuilt = join(copy.home, "rebuilt.sqlite");
db.exec(`VACUUM INTO '${rebuilt}'`);
db.close();
const small = new DatabaseSync(rebuilt, { readOnly: true });
const tables = small.prepare("SELECT name, SUM(pgsize) AS bytes, SUM(ncell) AS cells FROM dbstat GROUP BY name ORDER BY bytes DESC").all();
small.close();
const report = { variant, asWritten: statSync(copy.database).size, rebuilt: statSync(rebuilt).size, tables: tables.slice(0, 40) };
rmSync(rebuilt);
copy.remove();
writeFileSync(join(work, `size-${variant}.json`), `${JSON.stringify(report, null, 1)}\n`);
console.log(variant, "rebuilt MB", (report.rebuilt / 1e6).toFixed(1));
