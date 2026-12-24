import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { installStageProbe, loadCounters } from "./stage-probe.mjs";

/*
 * One upgrade in this process: --db=<copy of a schema 46 file> --storage=<packages/storage/dist> --out=<json>
 * --mode=plain|staged [--probe=<vm-probe.so>] [--stride=<steps per tick>] [--mistake=<name>]. In plain mode nothing of node:sqlite is wrapped and
 * no extension is loaded. The migrations' own record (`schema_migrations.applied_at`, written by the product's clock)
 * is read back in both modes: it is the clock the segments are checked against.
 */
const option = (name) =>
  process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);

const path = option("db");
const before = new DatabaseSync(path, { readOnly: true });
const applied = new Set(before.prepare("SELECT version FROM schema_migrations").all().map((row) => row.version));
const pageSize = before.prepare("PRAGMA page_size").get().page_size;
const pagesBefore = before.prepare("PRAGMA page_count").get().page_count;
before.close();
const storage = (file) => import(pathToFileURL(join(option("storage"), file)).href);
const { WorkIntelligenceStore } = await storage("index.js");
const { SCHEMA_MIGRATION_VERSIONS, LATEST_SCHEMA_VERSION } = await storage("schema-migrations.js");
// A build from before the list was exported had consecutive numbers.
const versions = (
  SCHEMA_MIGRATION_VERSIONS ?? Array.from({ length: LATEST_SCHEMA_VERSION }, (_, index) => index + 1)
).filter((version) => !applied.has(version));
const probe =
  option("mode") === "staged"
    ? installStageProbe({ versions, readCounters: loadCounters(option("probe"), Number(option("stride") ?? 1)), mistake: option("mistake") })
    : undefined;
const backups = `${path}-backups`;
mkdirSync(backups, { recursive: true });
const epochStart = Date.now();
const started = performance.now();
const store = new WorkIntelligenceStore(path, { backup: { directory: backups } });
const totalMs = performance.now() - started;
const staged = probe?.finish();
// The connection the product goes on with: an upgrade must leave its settings as they were.
const { cache_size: cacheSizeAfter } = store.db.prepare("PRAGMA cache_size").get();
store.close();
const after = new DatabaseSync(path, { readOnly: true });
const record = after
  .prepare("SELECT version, applied_at FROM schema_migrations ORDER BY version")
  .all()
  .filter((row) => !applied.has(row.version))
  .map((row) => ({ version: row.version, atMs: Date.parse(row.applied_at) - epochStart }));
const report = JSON.parse(after.prepare("SELECT report FROM schema_migrations WHERE version = 57").get()?.report ?? "null");
const pagesAfter = after.prepare("PRAGMA page_count").get().page_count;
const freelistAfter = after.prepare("PRAGMA freelist_count").get().freelist_count;
after.close();
writeFileSync(
  option("out"),
  JSON.stringify({ totalMs, record, versions, pageSize, pagesBefore, pagesAfter, freelistAfter, migration57: report, cacheSizeAfter, ...(staged ? { staged } : {}) }),
);
