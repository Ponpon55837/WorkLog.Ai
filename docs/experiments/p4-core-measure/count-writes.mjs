/*
 * Which writes one import makes: node count-writes.mjs --root=<built repo> --db=<copy> --bundle=<file> --strategy=<s>
 * Temporary AFTER INSERT/UPDATE/DELETE triggers on every table log each row write with the columns it changed, the
 * writes made by other triggers included (FTS5 shadow tables are not tables a trigger can watch).
 */
import console from "node:console";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const option = Object.fromEntries(process.argv.slice(2).map((a) => a.slice(2).split(/=(.*)/s).slice(0, 2)));
const { WorkIntelligenceStore } = await import(
  pathToFileURL(join(option.root, "packages", "storage", "dist", "index.js")).href
);
const store = new WorkIntelligenceStore(option.db, { backup: { directory: `${option.db}.backups` } });
const db = store.databaseHandle;

db.exec("CREATE TEMP TABLE wlog (tbl TEXT, op TEXT, cols TEXT, row INTEGER)");
const tables = db
  .prepare(
    "SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%'",
  )
  .all()
  .filter(({ sql }) => !/^CREATE VIRTUAL/i.test(sql));
for (const { name, sql } of tables) {
  const columns = db.prepare(`PRAGMA table_info(${name})`).all();
  const rowid = /WITHOUT ROWID/i.test(sql) ? "NULL" : "NEW.rowid";
  const changed = columns.map((c) => `CASE WHEN OLD.${c.name} IS NOT NEW.${c.name} THEN '${c.name} ' ELSE '' END`);
  for (const [op, cols, row] of [
    ["INSERT", "''", rowid],
    ["UPDATE", changed.join(" || "), rowid],
    ["DELETE", "''", rowid.replace("NEW", "OLD")],
  ])
    db.exec(
      `CREATE TEMP TRIGGER w_${op}_${name} AFTER ${op} ON main.${name} BEGIN
         INSERT INTO wlog VALUES ('${name}', '${op}', ${cols}, ${row}); END`,
    );
}

const bundle = JSON.parse(readFileSync(option.bundle, "utf8"));
const result = store.importProjectData({ bundle, strategy: option.strategy });
const sum = (counts) => Object.values(counts ?? {}).reduce((n, v) => n + v, 0);
console.log(`added ${sum(result.additions)} updated ${sum(result.updates)} skipped ${sum(result.skipped)}`);
console.log("table|op|writes|rows|columns changed");
for (const line of db
  .prepare(
    `SELECT tbl, op, COUNT(*) AS writes, COUNT(DISTINCT row) AS rows, cols FROM wlog
     GROUP BY tbl, op, cols ORDER BY tbl, op, writes DESC`,
  )
  .all()) {
  if (line.writes >= 20) console.log(`${line.tbl}|${line.op}|${line.writes}|${line.rows}|${line.cols.trim()}`);
}
store.close();
