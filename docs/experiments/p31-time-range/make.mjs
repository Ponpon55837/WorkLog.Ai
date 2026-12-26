// node make.mjs <tier> <out> <base dist> [full]: the fixture at the base schema, and the time and size of its upgrade.
import { copyFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { addStartsAndStates, generate } from "./fixture.mjs";

const [tier, out, base, full] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const started = performance.now();
const { file, projects } = await generate(tier, resolve(out), resolve(base), full === "full");
const database = new DatabaseSync(file);
addStartsAndStates(database);
const sizes = (db) =>
  Object.fromEntries(
    db
      .prepare(
        `SELECT name, SUM(ncell) AS cells, COUNT(*) AS pages FROM dbstat
         WHERE name IN ('idx_sessions_project_voided_completed', 'idx_sessions_long_completed', 'sessions') GROUP BY name`,
      )
      .all()
      .map(({ name, cells, pages }) => [name, { cells, pages }]),
  );
const before = sizes(database);
// The same index built in one go, as the upgrade builds the new one: the fixture's own grew insert by insert.
database.exec("BEGIN");
const old = database.prepare("SELECT sql FROM sqlite_schema WHERE name = 'idx_sessions_project_voided_completed'").get().sql;
database.exec(`DROP INDEX idx_sessions_project_voided_completed; ${old}`);
const rebuilt = sizes(database).idx_sessions_project_voided_completed;
database.exec("ROLLBACK");
database.close();
const after = join(resolve(out), `${tier}-after.sqlite`);
copyFileSync(file, after);
writeFileSync(join(out, `${tier}.json`), JSON.stringify({ before: file, after, projects }));

const { WorkIntelligenceStore } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../../packages/storage/dist/index.js")).href
);
const bytes = statSync(after).size;
const upgrade = performance.now();
new WorkIntelligenceStore(after).close();
const ms = performance.now() - upgrade;
const upgraded = new DatabaseSync(after);
upgraded.exec("PRAGMA wal_checkpoint(TRUNCATE)");
// The index step alone, on the file as it was: what of the upgrade is this migration.
const plain = new DatabaseSync(file);
const sql = upgraded
  .prepare("SELECT sql FROM sqlite_schema WHERE name IN ('idx_sessions_project_voided_completed', 'idx_sessions_long_completed')")
  .all();
plain.exec("BEGIN IMMEDIATE");
const t = performance.now();
plain.exec(`DROP INDEX idx_sessions_project_voided_completed; ${sql.map((row) => row.sql).join(";")}`);
const stepMs = performance.now() - t;
plain.exec("ROLLBACK");
console.log(
  JSON.stringify(
    {
      tier,
      full: full === "full",
      makeSeconds: Math.round((upgrade - started) / 1000),
      before,
      rebuiltOld: rebuilt,
      after: sizes(upgraded),
      fileBytes: [bytes, statSync(after).size],
      openAndUpgradeMs: Math.round(ms),
      indexStepMs: Math.round(stepMs),
    },
    null,
    1,
  ),
);
