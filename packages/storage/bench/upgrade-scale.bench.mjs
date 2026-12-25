import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import console from "node:console";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout } from "node:timers";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { projectionSettler } from "./lib/settle-projections.mjs";
import { FIXTURE_EPOCH_MS, FIXTURE_ROOT, fileSha256, pinFixtureInputs } from "./lib/upgrade-fixture.mjs";

/*
 * The upgrade of an old database at scale (#659 B32): a synthetic file written by the base build (schema 46, the
 * equivalence base) is opened by this build's store, which runs the real upgrade (preflight, backup, migrations 47 to
 * 57, commit). Two spellings of the same data: T (1 stored time in 67 respelled) and W (every stored time respelled).
 * Each variant runs twice in a fresh process on a fresh copy: once plain (wall time only), once staged, where a probe
 * on node:sqlite records every statement with its stage, time and query plan, so each stage has its time and its scans.
 * The search and related-work indexes copy their document's time (`doc_date`, `TIME_COLUMN_COPIES`): each copy follows
 * its source's text, and the upgrade sets the copies of what it respells in the same transaction (S-1). It rebuilds, in
 * that transaction too, only the Sessions whose event or snapshot order the respelling changes (F-1, B32 round 3); the
 * plain run times the first search after it.
 * A digest run per variant checks the acceptance: the three index tables and the FTS vocabulary after the upgrade hash
 * the same as after a full rebuild, and no copy differs from its source.
 * Last, each variant runs once more the way the App runs it, on a fresh cold copy: the real desktop child is started
 * over IPC, upgrades the file and reports `ready`, then the first normal search goes over HTTP. Process start, `ready`
 * and that search's end give the upgrade cost, the rebuild the first read pays, and the user's whole wait; the search's
 * result must equal the same search after a full rebuild of the index.
 * The old file is built by a separate process from fixed inputs, so its bytes depend on the base ref, tier, variant
 * and Node version only (#701); `--fixture-only` builds it, prints each variant's sha256 and measures nothing.
 */

const here = fileURLToPath(new URL(".", import.meta.url));
const repositoryRoot = join(here, "..", "..", "..");
const args = process.argv.slice(2);
const option = (name) => args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const REPORT_BEGIN = "=====BEGIN UPGRADE REPORT JSON=====";
const REPORT_END = "=====END UPGRADE REPORT JSON=====";
const RESPELL_EVERY = 67;
const CANONICAL_GLOB = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z";
const SCAN_STEP = /^SCAN (\S+)(?: AS (\S+))?(?: (USING (?:COVERING )?INDEX \S+|VIRTUAL TABLE))?/;
const INTERMEDIATE = /^(?:MATERIALIZE|CO-ROUTINE) (\S+)$/;

function storageModule(file = "index.js") {
  return import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", file)).href);
}

function coreModule() {
  return import(pathToFileURL(join(repositoryRoot, "packages", "core", "dist", "index.js")).href);
}

/** Per entry of `TIME_COLUMN_COPIES`, the rows whose copy differs from its source. */
async function copyMismatches(db) {
  const { TIME_COLUMN_COPIES } = await coreModule();
  const { timeColumnCopyMismatchSql } = await storageModule();
  return TIME_COLUMN_COPIES.map((copy) => db.prepare(timeColumnCopyMismatchSql(copy)).get().n);
}

/** The three index tables (per document in id order, without ids) and the FTS vocabulary, hashed. */
function indexDigest(db) {
  const hash = createHash("sha256");
  const add = (sql) => {
    for (const row of db.prepare(sql).iterate()) hash.update(JSON.stringify(row));
  };
  add(`SELECT doc_type, doc_id, project_id, field, heading, content, weight, doc_date, content_hash
       FROM search_chunks ORDER BY doc_type, doc_id, id`);
  add(`SELECT doc_type, doc_id, project_id, path, basename, weight, doc_date FROM search_paths
       ORDER BY doc_type, doc_id, path`);
  db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.bench_vocab USING fts5vocab(main, 'search_fts', 'row')");
  add("SELECT term, doc, cnt FROM temp.bench_vocab ORDER BY term");
  db.exec("DROP TABLE temp.bench_vocab");
  const search = hash.digest("hex");
  const related = createHash("sha256");
  for (const row of db
    .prepare("SELECT doc_id, project_id, path, doc_date FROM related_work_paths ORDER BY doc_id, path")
    .iterate())
    related.update(JSON.stringify(row));
  return { search, related: related.digest("hex") };
}

/** The tables and aggregates of one projection, row by row in the order of their columns, and how many rows. */
function projectionDigest(db, projection) {
  const hash = createHash("sha256");
  let rows = 0;
  for (const table of [...projection.tables, ...(projection.aggregates ?? [])]) {
    const columns = db.prepare("SELECT name FROM pragma_table_info(?)").all(table);
    const order = columns.map((column) => `"${column.name}"`).join(", ");
    for (const row of db.prepare(`SELECT * FROM "${table}" ORDER BY ${order}`).iterate()) {
      hash.update(JSON.stringify(row));
      rows += 1;
    }
  }
  return { sha256: hash.digest("hex"), rows };
}

function round(value, digits = 1) {
  return Number(value.toFixed(digits));
}

/* ---------- child: one upgrade in this process ---------- */

/** Each statement's scans, read from its plan: tables walked whole (correlated ones run once per outer row). */
function scansOf(plan, sql) {
  if (/^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(sql)) {
    const table = /\bON\s+"?(\w+)"?/i.exec(sql)?.[1];
    return table ? [{ table, how: "index build", correlated: false }] : [];
  }
  if (/^\s*ALTER\s+TABLE\s+"?(\w+)"?\s+DROP\s+COLUMN\b/i.test(sql))
    return [{ table: /^\s*ALTER\s+TABLE\s+"?(\w+)"?/i.exec(sql)[1], how: "table rewrite", correlated: false }];
  if (/^\s*VACUUM\b/i.test(sql)) return [{ table: "*", how: "copy of every table and index", correlated: false }];
  if (/^\s*PRAGMA\s+(?:\w+\.)?(?:quick_check|integrity_check)\b/i.test(sql))
    return [{ table: "*", how: "check of every table and index", correlated: false }];
  if (!plan) return [];
  const byId = new Map(plan.map((step) => [step.id, step]));
  const intermediate = new Set(plan.flatMap((step) => INTERMEDIATE.exec(step.detail)?.[1] ?? []));
  const correlated = (step) => {
    for (let parent = byId.get(step.parent); parent; parent = byId.get(parent.parent))
      if (/^CORRELATED/.test(parent.detail)) return true;
    return false;
  };
  return plan.flatMap((step) => {
    const scan = SCAN_STEP.exec(step.detail);
    if (!scan) return [];
    const [, name, , how] = scan;
    if (how === "VIRTUAL TABLE" || name === "CONSTANT" || name.startsWith("(") || intermediate.has(name)) return [];
    const aliased = new RegExp(`"?(\\w+)"?\\s+AS\\s+${name}\\b`, "i").exec(sql)?.[1];
    return [{ table: aliased ?? name, how: how ? how.toLowerCase() : "table", correlated: correlated(step) }];
  });
}

function installStageProbe({ firstPending, versions }) {
  const original = {
    exec: DatabaseSync.prototype.exec,
    prepare: DatabaseSync.prototype.prepare,
    run: StatementSync.prototype.run,
    all: StatementSync.prototype.all,
    get: StatementSync.prototype.get,
    iterate: StatementSync.prototype.iterate,
  };
  const started = performance.now();
  const events = [];
  const marks = [{ stage: "open", at: 0 }];
  const prepared = new WeakMap();
  let main;
  let stage = "open";
  let lock = {};
  let walAfterCommit;
  const walAfterMigration = {};
  const enter = (next) => {
    if (next === stage) return;
    stage = next;
    marks.push({ stage, at: performance.now() - started });
  };
  const planOf = (db, sql) => {
    try {
      return original.all.call(original.prepare.call(db, `EXPLAIN QUERY PLAN ${sql}`));
    } catch {
      return undefined;
    }
  };
  const before = (db, sql) => {
    if (/^\s*BEGIN\s+IMMEDIATE/i.test(sql) && !main) {
      main = db;
      lock.begin = performance.now() - started;
      enter("preflight");
    } else if (/^\s*VACUUM\s+INTO/i.test(sql)) enter("backup");
    else if (db === main && stage === "backup") enter("schema and legacy steps");
    else if (db === main && /CREATE TABLE IF NOT EXISTS schema_migrations/.test(sql))
      enter(`migration ${firstPending}`);
    else if (db === main && /^\s*COMMIT\b/i.test(sql) && lock.begin !== undefined && lock.end === undefined)
      enter("commit and checkpoint");
  };
  const after = (db, sql, parameters) => {
    if (db === main && /^\s*INSERT INTO schema_migrations\b/.test(sql)) {
      walAfterMigration[Number(parameters[0])] = walBytes();
      const index = versions.indexOf(Number(parameters[0]));
      enter(index >= 0 && index + 1 < versions.length ? `migration ${versions[index + 1]}` : "after the migrations");
    } else if (db === main && /^\s*COMMIT\b/i.test(sql) && lock.begin !== undefined && lock.end === undefined) {
      lock.end = performance.now() - started;
      walAfterCommit = walBytes(db);
      enter("after commit");
    }
  };
  // Repeated calls of one prepared statement in a row (migration 57 writes one row per call) are one event with
  // `calls`, so the record stays the size of the statement list and each plan is read once.
  let lastStatement;
  const record = (db, statement, sql, plan, ms, outcome) => {
    const last = events.at(-1);
    const repeated = statement === lastStatement && last?.stage === stage;
    lastStatement = statement;
    if (repeated) {
      last.ms += ms;
      last.calls += 1;
      if (outcome.rows !== undefined) last.rows += outcome.rows;
      if (outcome.changes !== undefined) last.changes += outcome.changes;
      return;
    }
    events.push({
      stage,
      calls: 1,
      connection: db === main ? "main" : main ? "other" : "open",
      sql: sql.replace(/\s+/g, " ").trim(),
      ms,
      ...outcome,
      scans: scansOf(plan, sql.trim()),
    });
  };
  const plans = new WeakMap();
  const runOne = (db, statement, sql, parameters, method) => {
    if (!plans.has(statement)) plans.set(statement, planOf(db, sql));
    const plan = plans.get(statement);
    before(db, sql);
    const at = performance.now();
    const result = original[method].call(statement, ...parameters);
    const ms = performance.now() - at;
    const outcome =
      method === "all"
        ? { rows: result.length }
        : method === "run"
          ? { changes: Number(result.changes) }
          : { rows: result === undefined ? 0 : 1 };
    record(db, statement, sql, plan, ms, outcome);
    after(db, sql, parameters);
    return result;
  };
  DatabaseSync.prototype.exec = function exec(sql) {
    let rest = sql;
    while (!/^\s*(?:(?:--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)\s*)*$/.test(rest)) {
      const statement = original.prepare.call(this, rest);
      const text = statement.sourceSQL;
      if (!text || !rest.startsWith(text)) throw new Error("The stage probe could not split an exec into statements.");
      runOne(this, statement, text, [], statement.columns().length > 0 ? "all" : "run");
      rest = rest.slice(text.length);
    }
  };
  DatabaseSync.prototype.prepare = function prepare(sql) {
    const statement = original.prepare.call(this, sql);
    prepared.set(statement, { db: this, sql });
    return statement;
  };
  for (const method of ["run", "all", "get"]) {
    StatementSync.prototype[method] = function probed(...parameters) {
      const known = prepared.get(this);
      return known ? runOne(known.db, this, known.sql, parameters, method) : original[method].call(this, ...parameters);
    };
  }
  StatementSync.prototype.iterate = function iterate(...parameters) {
    const known = prepared.get(this);
    if (known) {
      const rows = runOne(known.db, this, known.sql, parameters, "all");
      return rows[Symbol.iterator]();
    }
    return original.iterate.call(this, ...parameters);
  };
  return {
    finish(totalMs) {
      marks.push({ stage: "end", at: totalMs });
      return { events, marks, lock, walAfterCommit, walAfterMigration };
    },
  };
}

let databasePathForWal;

/*
 * MF-C (B32 round 5): what SQLite writes to the temporary folder lies outside `max_page_count` and the upgrade's space
 * plan (a statement journal, a sorter's runs, a temporary table). Its files have no name (O_TMPFILE, or unlinked at
 * open), so another process samples this one's open descriptors every 2 ms and keeps the largest total size of the
 * unnamed files (Linux; elsewhere the field is null).
 */
const TEMPORARY_FILE_SAMPLER = `
const { readdirSync, readlinkSync, statSync } = require("node:fs");
const fdDirectory = "/proc/" + process.argv[1] + "/fd";
let peakBytes = 0;
let peakFiles = 0;
let peakNames = [];
let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
const tick = () => {
  let bytes = 0;
  let files = 0;
  const names = [];
  let descriptors = [];
  try { descriptors = readdirSync(fdDirectory); } catch {}
  for (const fd of descriptors) {
    try {
      const target = readlinkSync(fdDirectory + "/" + fd);
      if (!target.endsWith(" (deleted)") || target.startsWith("/memfd:")) continue;
      const size = statSync(fdDirectory + "/" + fd).size;
      bytes += size;
      files += 1;
      names.push(target + " " + size);
    } catch {}
  }
  if (bytes > peakBytes) { peakBytes = bytes; peakFiles = files; peakNames = names; }
  if (stopping) { process.stdout.write(JSON.stringify({ peakBytes, peakFiles, peakNames }) + "\\n"); process.exit(0); }
  setTimeout(tick, 2);
};
process.stdout.write("ready\\n");
tick();
`;

async function watchTemporaryFiles() {
  if (process.platform !== "linux") return undefined;
  const sampler = spawn(process.execPath, ["-e", TEMPORARY_FILE_SAMPLER, String(process.pid)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  sampler.stdout.on("data", (chunk) => (output += chunk));
  const exited = new Promise((resolveExit) => sampler.once("exit", resolveExit));
  await new Promise((resolveReady) => {
    const check = () => (output.includes("ready\n") ? resolveReady() : setTimeout(check, 5));
    check();
  });
  return {
    async stop() {
      sampler.kill("SIGTERM");
      await exited;
      return JSON.parse(output.slice(output.indexOf("ready\n") + "ready\n".length));
    },
  };
}
function walBytes() {
  const wal = `${databasePathForWal}-wal`;
  return existsSync(wal) ? statSync(wal).size : 0;
}

async function runChild() {
  const databasePath = option("db");
  const backupDirectory = option("backups");
  const outputPath = option("out");
  const mode = option("mode");
  databasePathForWal = databasePath;
  const probe = new DatabaseSync(databasePath, { readOnly: true });
  const applied = probe
    .prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all()
    .map((row) => row.version);
  const dirtyBefore = probe.prepare("SELECT count(*) AS n FROM search_dirty").get().n;
  probe.close();
  const { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } = await storageModule();
  const versions = Array.from({ length: LATEST_SCHEMA_VERSION }, (_, index) => index + 1).filter(
    (version) => !applied.includes(version),
  );
  const stageProbe = mode === "staged" ? installStageProbe({ firstPending: versions[0], versions }) : undefined;
  const temporaryFiles = await watchTemporaryFiles();
  const started = performance.now();
  const store = new WorkIntelligenceStore(databasePath, { backup: { directory: backupDirectory } });
  const totalMs = performance.now() - started;
  const temporaryFilePeak = await temporaryFiles?.stop();
  const walOpen = walBytes();
  const staged = stageProbe?.finish(totalMs);
  const db = new DatabaseSync(databasePath, { readOnly: true });
  const migrated = db
    .prepare("SELECT version, report FROM schema_migrations WHERE version = ?")
    .get(LATEST_SCHEMA_VERSION);
  // `search` is 1 while the search projection is not built and current: the upgrade leaves it to the sweep.
  const { isProjectionCurrent } = await storageModule(join("projector", "projector.js"));
  const { SEARCH: searchProjection } = await storageModule(join("projector", "search.js"));
  const dirty = {
    search: isProjectionCurrent(db, searchProjection) ? 0 : 1,
    relatedWork: db.prepare("SELECT count(*) AS n FROM related_work_dirty").get().n,
  };
  let firstSearchMs;
  let walAfterFirstWrite;
  let digest;
  if (mode === "digest") {
    // The acceptance (S-1, F-1): the index after the upgrade equals a full rebuild.
    const { rebuildProjectionOn } = await storageModule(join("projector", "maintenance.js"));
    const { SEARCH } = await storageModule(join("projector", "search.js"));
    const { PROJECTIONS } = await storageModule();
    // Every other projection of this build, so that one added later is compared without being named here.
    const others = PROJECTIONS.filter((projection) => projection.name !== SEARCH.name);
    const settle = await projectionSettler(repositoryRoot);
    const writer = new DatabaseSync(databasePath);
    writer.exec("PRAGMA busy_timeout = 60000");
    const mismatchesAfterUpgrade = await copyMismatches(writer);
    settle({ databaseHandle: writer });
    const dirtyRelated = writer.prepare("SELECT count(*) AS n FROM related_work_dirty").get().n;
    const afterUpgrade = indexDigest(writer);
    const projectedAfterUpgrade = others.map((projection) => projectionDigest(writer, projection));
    for (const projection of others) rebuildProjectionOn(writer, projection);
    const projections = others.map((projection, index) => {
      const { sha256, rows } = projectionDigest(writer, projection);
      return { name: projection.name, rows, equal: rows > 0 && sha256 === projectedAfterUpgrade[index].sha256 };
    });
    rebuildProjectionOn(writer, SEARCH);
    writer.exec(`INSERT OR IGNORE INTO related_work_dirty (session_id, project_id)
      SELECT id, project_id FROM sessions WHERE project_id IS NOT NULL`);
    for (const { id } of writer
      .prepare(
        "SELECT min(id) AS id FROM sessions WHERE voided_at IS NULL AND project_id IS NOT NULL GROUP BY project_id",
      )
      .all())
      store.getRelatedWork(id);
    const afterRebuild = indexDigest(writer);
    const mismatchesAfterRebuild = await copyMismatches(writer);
    writer.close();
    digest = {
      mismatchesAfterUpgrade,
      mismatchesAfterRebuild,
      relatedWorkDirtyBeforeCompare: dirtyRelated,
      afterUpgrade,
      afterRebuild,
      searchEqual: afterUpgrade.search === afterRebuild.search,
      relatedEqual: dirtyRelated > 0 || afterUpgrade.related === afterRebuild.related,
      projections,
    };
  }
  let hashes;
  if (mode === "plain") {
    // S-g (B32 round 6): every hash the holders stored before the upgrade was current, so each is still current after it.
    const { STORED_TIME_HASHES } = await storageModule("stored-time-hashes.js");
    const reader = new DatabaseSync(databasePath);
    const readStarted = performance.now();
    reader.exec("BEGIN");
    const current = STORED_TIME_HASHES.current(reader).map((keys) => keys.size);
    reader.exec("COMMIT");
    hashes = { currentAfterUpgrade: current, readMs: performance.now() - readStarted };
    reader.close();
    const settle = await projectionSettler(repositoryRoot);
    const searchStarted = performance.now();
    settle(store);
    store.search("zzqxnomatchterm");
    firstSearchMs = performance.now() - searchStarted;
    // Building the search projection is the first write after the upgrade, which truncates the WAL (#672).
    walAfterFirstWrite = walBytes();
    if (!isProjectionCurrent(db, searchProjection)) throw new Error("The search projection must be current.");
  }
  db.close();
  store.close();
  writeFileSync(
    outputPath,
    JSON.stringify({
      mode,
      totalMs,
      walBytesWhenOpen: walOpen,
      walBytesAfterFirstWrite: walAfterFirstWrite,
      walBytesAfterClose: walBytes(),
      temporaryFilePeak: temporaryFilePeak ?? null,
      fromVersion: Math.max(...applied),
      versions,
      migratedTo: migrated?.version,
      report: migrated?.report ? JSON.parse(migrated.report) : undefined,
      dirtyBeforeUpgrade: dirtyBefore,
      dirtyAfterUpgrade: dirty,
      firstSearchMs,
      hashes,
      digest,
      staged,
    }),
  );
}

/* ---------- parent: build the old file, the variants, and run them ---------- */

function presentTimeColumns(db, columns) {
  return columns.filter((entry) =>
    db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = ?`).get(entry.table, entry.column),
  );
}

/** Sets every index copy of a time to its source's text, as 1.7's indexer left it after its last read. */
function followSources(db, copySql) {
  let changed = 0;
  for (const sql of copySql) changed += Number(db.prepare(sql).run().changes);
  return changed;
}

/** Respells stored times in place, as a 1.7 writer could have stored them (`+00:00` for `Z`: the same instant). */
function respell(path, columns, every, copySql) {
  const db = new DatabaseSync(path);
  try {
    let position = 0;
    db.function("bench_pick", { deterministic: false }, () => (position++ % every === 0 ? 1 : 0));
    const counts = {};
    db.exec("BEGIN IMMEDIATE");
    const tables = [...new Set(columns.map((entry) => entry.table))];
    for (const table of tables) {
      const triggers = db
        .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?")
        .all(table);
      for (const trigger of triggers) db.exec(`DROP TRIGGER "${trigger.name}"`);
      for (const entry of columns.filter((column) => column.table === table)) {
        position = 0;
        const column = `"${entry.column}"`;
        const values = db.prepare(`SELECT count(${column}) AS n FROM "${table}"`).get().n;
        const changed = db
          .prepare(
            `UPDATE "${table}" SET ${column} = substr(${column}, 1, 23) || '+00:00'
             WHERE ${column} GLOB '${CANONICAL_GLOB}' AND bench_pick() = 1`,
          )
          .run().changes;
        counts[`${table}.${entry.column}`] = { values, respelled: Number(changed) };
      }
      for (const trigger of triggers) db.exec(trigger.sql);
    }
    counts.indexCopies = { respelled: followSources(db, copySql) };
    db.exec("COMMIT");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return counts;
  } finally {
    db.close();
  }
}

/** The hash holders (`addHashHolders`) written by the base build into a variant, after its respelling. */
async function writeHashHolders(baseRoot, file, workspace) {
  const { addHashHolders } = await import("./lib/synthetic-scale.mjs");
  const { WorkIntelligenceStore } = await import(
    pathToFileURL(join(baseRoot, "packages", "storage", "dist", "index.js")).href
  );
  const store = new WorkIntelligenceStore(file, { backup: { directory: join(workspace, "holder-backups") } });
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return addHashHolders(store, database);
  } finally {
    database.close();
    store.close();
    const checkpoint = new DatabaseSync(file);
    checkpoint.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    checkpoint.close();
  }
}

function respellEvery(variant) {
  return variant === "W" ? 1 : RESPELL_EVERY;
}

/** The schema 46 file and each variant of it, built from fixed inputs (lib/upgrade-fixture.mjs, #701). */
async function runBuild() {
  const pinned = pinFixtureInputs();
  const tier = option("tier");
  const baseRoot = option("base");
  const workspace = option("workspace");
  const { TIME_COLUMN_LIST, TIME_COLUMN_COPIES } = await coreModule();
  const { timeColumnCopyFollowSql } = await storageModule();
  const { generateScaleDatabase, listTheirOwnRows } = await import("./lib/synthetic-scale.mjs");
  const copySql = TIME_COLUMN_COPIES.map(timeColumnCopyFollowSql);
  const generationStarted = performance.now();
  const generated = await generateScaleDatabase({
    tier,
    directory: FIXTURE_ROOT,
    repositoryRoot: baseRoot,
    log: (message) => console.error(`tier ${tier}: ${message}`),
  });
  await listTheirOwnRows({ ...generated, repositoryRoot: baseRoot });
  generated.store.close();
  const checkpoint = new DatabaseSync(generated.databasePath);
  checkpoint.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const tableRows = Object.fromEntries(
    [...new Set(TIME_COLUMN_LIST.map((entry) => entry.table))]
      .filter((table) => checkpoint.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))
      .map((table) => [table, checkpoint.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n]),
  );
  const columns = presentTimeColumns(checkpoint, TIME_COLUMN_LIST);
  checkpoint.close();
  console.error(
    `tier ${tier}: schema 46 file of ${statSync(generated.databasePath).size} bytes in ${round((performance.now() - generationStarted) / 1000)} s`,
  );
  const variants = {};
  for (const variant of option("variants").split(",")) {
    const file = join(workspace, `variant-${variant}.sqlite`);
    copyFileSync(generated.databasePath, file);
    // Each variant starts the inputs over, so it does not depend on which variants were built before it.
    pinned.restart(FIXTURE_EPOCH_MS + 86_400_000);
    const { indexCopies, ...stored } = respell(file, columns, respellEvery(variant), copySql);
    const hashHolders = await writeHashHolders(baseRoot, file, workspace);
    // What planUpgradeSpace counts for SQLite's temporary folder: twice the largest b-tree (temporaryBytesFor).
    const sizes = new DatabaseSync(file, { readOnly: true });
    const temporaryBytesCounted =
      2 * sizes.prepare("SELECT COALESCE(MAX(pgsize), 0) AS largest FROM dbstat WHERE aggregate = 1").get().largest;
    sizes.close();
    variants[variant] = {
      file,
      sha256: fileSha256(file),
      values: Object.values(stored).reduce((sum, entry) => sum + entry.values, 0),
      respelled: Object.values(stored).reduce((sum, entry) => sum + entry.respelled, 0),
      indexCopies: indexCopies.respelled,
      hashHolders,
      temporaryBytesCounted,
    };
  }
  writeFileSync(
    option("out"),
    JSON.stringify({
      fileBytes: statSync(generated.databasePath).size,
      sourceSha256: fileSha256(generated.databasePath),
      timeColumnsListed: TIME_COLUMN_LIST.length,
      timeColumnsPresent: columns.length,
      tableRows,
      variants,
    }),
  );
}

/** `runBuild` in its own process, so the pinned clock and random sources never reach a measurement. */
function buildFixture({ tier, variants, baseRoot, workspace }) {
  const outputPath = join(workspace, "fixture.json");
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(import.meta.url),
      "--build",
      `--tier=${tier}`,
      `--variants=${variants.join(",")}`,
      `--base=${baseRoot}`,
      `--workspace=${workspace}`,
      `--out=${outputPath}`,
    ],
    {
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
    },
  );
  if (result.status !== 0) throw new Error("Building the upgrade fixture failed.");
  return JSON.parse(readFileSync(outputPath, "utf8"));
}

function dropPageCache() {
  const command = "sync; echo 3 > /proc/sys/vm/drop_caches";
  const direct = spawnSync("sh", ["-c", command], { stdio: "ignore" });
  if (direct.status === 0) return true;
  return spawnSync("sudo", ["-n", "sh", "-c", command], { stdio: "ignore" }).status === 0;
}

function runUpgrade(source, workspace, mode) {
  const directory = mkdtempSync(join(workspace, `${mode}-`));
  try {
    const databasePath = join(directory, "upgrade.sqlite");
    copyFileSync(source, databasePath);
    const coldCache = dropPageCache();
    const outputPath = join(directory, "result.json");
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        "--child",
        `--db=${databasePath}`,
        `--backups=${join(directory, "backups")}`,
        `--out=${outputPath}`,
        `--mode=${mode}`,
      ],
      {
        stdio: ["ignore", "inherit", "inherit"],
        env: { ...process.env, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
      },
    );
    if (result.status !== 0) throw new Error(`The ${mode} upgrade failed.`);
    return { coldCache, ...JSON.parse(readFileSync(outputPath, "utf8")) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function freePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.once("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

/** A word of the newest session's title: a search a user could type, with results among the respelled documents. */
function searchTermOf(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const { title } = db
      .prepare("SELECT title FROM sessions WHERE voided_at IS NULL ORDER BY completed_at DESC, id LIMIT 1")
      .get();
    const word = title.split(/[^\p{L}\p{N}]+/u).find((part) => part.length >= 4);
    if (!word) throw new Error(`No search word in "${title}".`);
    return word;
  } finally {
    db.close();
  }
}

function countDirty(path, { isProjectionCurrent, SEARCH }) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      search: isProjectionCurrent(db, SEARCH) ? 0 : 1,
      relatedWork: db.prepare("SELECT count(*) AS n FROM related_work_dirty").get().n,
      relatedSession: db.prepare("SELECT session_id AS id FROM related_work_dirty LIMIT 1").get()?.id,
    };
  } finally {
    db.close();
  }
}

/** The real desktop child (this build's server dist) as the App starts it, through `ready` and the first searches. */
async function runDesktop(source, workspace, term) {
  const directory = mkdtempSync(join(workspace, "desktop-"));
  const databasePath = join(directory, "upgrade.sqlite");
  const backupDirectory = join(directory, "backups");
  const home = join(directory, "home");
  mkdirSync(home);
  copyFileSync(source, databasePath);
  const entry = join(directory, "desktop-child.mjs");
  const childModule = pathToFileURL(join(repositoryRoot, "apps", "server", "dist", "desktop-child.js")).href;
  writeFileSync(
    entry,
    `import { runDesktopChild } from ${JSON.stringify(childModule)};\nprocess.exitCode = await runDesktopChild();\n`,
  );
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^WORK_INTELLIGENCE_/i.test(name)),
  );
  const port = await freePort();
  const coldCache = dropPageCache();
  const startedAt = performance.now();
  const child = spawn(process.execPath, [entry], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    env: {
      ...environment,
      HOME: home,
      USERPROFILE: home,
      WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
      NODE_OPTIONS: "--disable-warning=ExperimentalWarning",
    },
  });
  const received = [];
  const waiting = [];
  const exited = new Promise((resolveExit) => child.once("exit", (code) => resolveExit(code)));
  child.on("message", (message) => {
    const index = waiting.findIndex((waiter) => waiter.type === message.type || message.type === "failed");
    if (index >= 0) waiting.splice(index, 1)[0].resolve(message);
    else received.push(message);
  });
  const next = (type) => {
    const index = received.findIndex((message) => message.type === type || message.type === "failed");
    const arrived =
      index >= 0
        ? Promise.resolve(received.splice(index, 1)[0])
        : new Promise((resolveMessage) => waiting.push({ type, resolve: resolveMessage }));
    return Promise.race([
      arrived,
      exited.then((code) => ({ type: "failed", detail: `the child exited (${code}) before ${type}` })),
    ]).then((message) => {
      if (message.type === "failed") throw new Error(`Desktop child: ${message.code ?? ""} ${message.detail}`);
      return { message, at: performance.now() - startedAt };
    });
  };
  const fetchText = async (path) => {
    const begun = performance.now();
    const response = await globalThis.fetch(`http://127.0.0.1:${port}${path}`);
    const text = await response.text();
    if (!response.ok) throw new Error(`GET ${path} answered ${response.status}: ${text.slice(0, 200)}`);
    return { text, ms: performance.now() - begun, at: performance.now() - startedAt };
  };
  try {
    await next("hello");
    child.send({ type: "preflight", path: databasePath });
    const { message: preflight } = await next("preflight-result");
    child.send({
      type: "start",
      runId: `bench-upgrade-${randomUUID()}`,
      port,
      database: { path: databasePath, identity: preflight.identity },
      backupDirectory,
    });
    const opened = await next("database-opened");
    const ready = await next("ready");
    const projection = {
      ...(await storageModule(join("projector", "projector.js"))),
      ...(await storageModule(join("projector", "search.js"))),
    };
    const dirtyAtReady = countDirty(databasePath, projection);
    // A search before the sweep has built the index answers nothing: the wait for it is part of the whole wait.
    const buildBy = performance.now() + 600_000;
    while (countDirty(databasePath, projection).search !== 0) {
      if (performance.now() > buildBy) throw new Error("The sweep did not build the search index in ten minutes.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const searchPath = `/api/search?q=${encodeURIComponent(term)}`;
    const first = await fetchText(searchPath);
    const dirtyAfterSearch = countDirty(databasePath, projection);
    const warm = await fetchText(searchPath);
    const related = dirtyAfterSearch.relatedSession
      ? await fetchText(`/api/sessions/${encodeURIComponent(dirtyAfterSearch.relatedSession)}/related`)
      : undefined;
    const dirtyAfterRelated = countDirty(databasePath, projection);
    child.send({ type: "shutdown" });
    await next("stopped");
    await exited;

    // The baseline: the same file with its whole search index rebuilt from the source rows, then the same search.
    const { WorkIntelligenceStore } = await storageModule();
    const { rebuildProjectionOn } = await storageModule(join("projector", "maintenance.js"));
    const { SEARCH } = await storageModule(join("projector", "search.js"));
    const rebuildStarted = performance.now();
    const db = new DatabaseSync(databasePath);
    rebuildProjectionOn(db, SEARCH);
    db.close();
    const fullRebuildMs = performance.now() - rebuildStarted;
    const store = new WorkIntelligenceStore(databasePath, { backup: { directory: backupDirectory } });
    const baseline = JSON.stringify(store.searchForAgent(term).hits);
    store.close();
    const results = JSON.parse(first.text).hits;
    const firstResult = JSON.stringify(results);
    return {
      coldCache,
      term,
      processStartToOpenedMs: round(opened.at),
      processStartToReadyMs: round(ready.at),
      firstSearchEndMs: round(first.at),
      upgradeCostMs: round(ready.at),
      firstSearchMs: round(first.ms),
      warmSearchMs: round(warm.ms),
      rebuildOnFirstSearchMs: round(first.ms - warm.ms),
      firstRelatedReadMs: related ? round(related.ms) : undefined,
      totalWaitMs: round(first.at),
      dirtyAtReady: { search: dirtyAtReady.search, relatedWork: dirtyAtReady.relatedWork },
      dirtyAfterFirstSearch: { search: dirtyAfterSearch.search, relatedWork: dirtyAfterSearch.relatedWork },
      relatedWorkDirtyAfterFirstRelatedRead: dirtyAfterRelated.relatedWork,
      resultCount: Array.isArray(results) ? results.length : undefined,
      fullRebuildMs: round(fullRebuildMs),
      matchesFullRebuild: firstResult === baseline,
    };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    rmSync(directory, { recursive: true, force: true });
  }
}

function summarizeStaged(staged) {
  const ends = staged.marks.slice(1).map((mark) => mark.at);
  const stages = [];
  staged.marks.slice(0, -1).forEach((mark, index) => {
    const events = staged.events.filter((event) => event.stage === mark.stage);
    const scans = {};
    const perRow = {};
    for (const event of events)
      for (const scan of event.scans) {
        const target = scan.correlated ? perRow : scans;
        const key = `${scan.table} (${scan.how})`;
        target[key] = (target[key] ?? 0) + 1;
      }
    const existing = stages.find((entry) => entry.stage === mark.stage);
    const wallMs = ends[index] - mark.at;
    if (existing) existing.wallMs += wallMs;
    else
      stages.push({
        stage: mark.stage,
        wallMs,
        sqlMs: events.reduce((sum, event) => sum + event.ms, 0),
        statements: events.length,
        scans,
        scansTotal: Object.values(scans).reduce((sum, count) => sum + count, 0),
        correlatedScans: perRow,
      });
  });
  for (const entry of stages) {
    entry.wallMs = round(entry.wallMs);
    entry.sqlMs = round(entry.sqlMs);
  }
  const statementsOf = (stage) =>
    staged.events
      .filter((event) => event.stage === stage)
      .map((event) => ({
        sql: event.sql.slice(0, 160),
        ms: round(event.ms),
        ...(event.calls > 1 ? { calls: event.calls } : {}),
        ...(event.rows !== undefined ? { rows: event.rows } : {}),
        ...(event.changes !== undefined ? { changes: event.changes } : {}),
        scans: event.scans.map((scan) => `${scan.table} (${scan.how}${scan.correlated ? ", per outer row" : ""})`),
      }));
  const slowest = [...staged.events]
    .sort((left, right) => right.ms - left.ms)
    .slice(0, 25)
    .map((event) => ({
      stage: event.stage,
      sql: event.sql.slice(0, 160),
      ms: round(event.ms),
      scans: event.scans.length,
    }));
  return {
    stages,
    lockHeldMs: round(staged.lock.end - staged.lock.begin),
    walBytesAfterCommit: staged.walAfterCommit,
    walBytesAfterMigration: staged.walAfterMigration,
    preflight: statementsOf("preflight").filter((event) => event.ms >= 1 || event.scans.length > 0),
    migration57: statementsOf("migration 57").filter((event) => event.ms >= 1 || event.scans.length > 0),
    backup: statementsOf("backup"),
    slowest,
  };
}

async function runParent() {
  const tier = option("tier") ?? "L";
  const variants = (option("variants") ?? "T,W").split(",").filter(Boolean);
  const reportPath = option("report");
  const runs = Number(option("runs") ?? 1);
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer.");
  const { prepareBase, readBaseRef } = await import("./equivalence/prepare-base.mjs");
  const { DEFAULT_BACKEND_TIMEOUTS } = await import(
    pathToFileURL(join(repositoryRoot, "packages", "desktop-core", "dist", "backend", "types.js")).href
  );
  const readyMs = DEFAULT_BACKEND_TIMEOUTS.readyMs;
  const baseRoot = prepareBase({ log: (message) => console.error(message) });
  const workspace = option("workspace") ?? mkdtempSync(join(tmpdir(), "wi-upgrade-scale-"));
  mkdirSync(workspace, { recursive: true });
  // The project roots the fixture stores; they stay until the measurements end, as the files read them.
  try {
    mkdirSync(FIXTURE_ROOT);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const why = "another upgrade bench is running, or a stopped one left it; remove it if none is running";
    throw new Error(`${FIXTURE_ROOT} exists: ${why}.`, { cause: error });
  }
  try {
    const fixture = buildFixture({ tier, variants, baseRoot, workspace });
    const report = {
      tier,
      base: readBaseRef(),
      readyMs,
      halfReadyMs: readyMs / 2,
      fileBytes: fixture.fileBytes,
      timeColumnsListed: fixture.timeColumnsListed,
      timeColumnsPresent: fixture.timeColumnsPresent,
      tableRows: fixture.tableRows,
      sourceSha256: fixture.sourceSha256,
      variants: {},
    };
    for (const variant of variants) {
      const every = respellEvery(variant);
      const { file, sha256, values, respelled, indexCopies, hashHolders, temporaryBytesCounted } =
        fixture.variants[variant];
      console.error(
        `variant ${variant}: ${respelled} of ${values} stored times respelled, ${indexCopies} index copies follow, ` +
          `hash holders ${hashHolders.join("/")}, sha256 ${sha256}`,
      );
      if (args.includes("--fixture-only")) {
        report.variants[variant] = { sha256, values, respelled, indexCopiesRespelled: indexCopies, hashHolders };
        continue;
      }
      const plainRuns = [];
      const stagedRuns = [];
      for (let run = 0; run < runs; run += 1) {
        for (const mode of run % 2 === 0 ? ["plain", "staged"] : ["staged", "plain"]) {
          const result = runUpgrade(file, workspace, mode);
          console.error(`variant ${variant}: ${mode} upgrade ${round(result.totalMs)} ms (run ${run + 1})`);
          (mode === "plain" ? plainRuns : stagedRuns).push(result);
        }
      }
      const carried = plainRuns.map((result) => result.hashes.currentAfterUpgrade);
      console.error(
        `variant ${variant}: hashes current after the upgrade ${carried.map((run) => run.join("/")).join(", ")}`,
      );
      if (carried.some((run) => run.some((count, index) => count !== hashHolders[index])))
        throw new Error(`variant ${variant}: a hash current before the upgrade is not current after it.`);
      const digest = runUpgrade(file, workspace, "digest").digest;
      console.error(
        `variant ${variant}: index after the upgrade equals a full rebuild: search ${digest.searchEqual}, ` +
          `related work ${digest.relatedEqual}; copies differing from their source ${digest.mismatchesAfterUpgrade.join("/")}`,
      );
      if (!digest.searchEqual || !digest.relatedEqual || digest.mismatchesAfterUpgrade.some((count) => count !== 0))
        throw new Error(`variant ${variant}: the index after the upgrade differs from a full rebuild.`);
      for (const { name, rows, equal } of digest.projections) {
        console.error(`variant ${variant}: projection ${name}, ${rows} rows, equals a full rebuild: ${equal}`);
        if (!equal) throw new Error(`variant ${variant}: projection ${name} differs from a full rebuild, or is empty.`);
      }
      const desktop = await runDesktop(file, workspace, searchTermOf(file));
      console.error(
        `variant ${variant}: desktop ready ${desktop.processStartToReadyMs} ms, first search ${desktop.firstSearchMs} ms, ` +
          `whole wait ${desktop.totalWaitMs} ms, matches a full rebuild: ${desktop.matchesFullRebuild}`,
      );
      if (!desktop.matchesFullRebuild)
        throw new Error(`variant ${variant}: the first search after the upgrade differs from a full rebuild.`);
      rmSync(file, { force: true });
      const plain = plainRuns[0];
      report.variants[variant] = {
        respellEvery: every,
        sha256,
        values,
        respelled,
        indexCopiesRespelled: indexCopies,
        rewrittenByMigration57: Object.values(plain.report?.rewritten ?? {}).reduce((sum, count) => sum + count, 0),
        dirtyAfterUpgrade: plain.dirtyAfterUpgrade,
        // The Sessions migration 57 rebuilt in its own transaction because their event order changed (F-1), as its
        // report records them; nothing is left marked for a read, so the dirty counts cannot show them (B32 S-d).
        // S-g: the rows holding a hash over stored times (Attention preferences, cleanup snapshot rows, review items),
        // each current before the upgrade, how many are current after it, and one read of them on the upgraded file.
        hashHolders,
        hashesCurrentAfterUpgrade: carried,
        hashReadMs: plainRuns.map((result) => round(result.hashes.readMs)),
        digest,
        firstSearchMs: plainRuns.map((result) => round(result.firstSearchMs)),
        plain: {
          totalMs: plainRuns.map((result) => round(result.totalMs)),
          coldCache: plainRuns.map((result) => result.coldCache),
          walBytesWhenOpen: plainRuns.map((result) => result.walBytesWhenOpen),
          walBytesAfterFirstWrite: plainRuns.map((result) => result.walBytesAfterFirstWrite),
          // MF-C: the largest total of unnamed temporary files the upgrade held open (bytes), and how many.
          temporaryFilePeakBytes: plainRuns.map((result) => result.temporaryFilePeak?.peakBytes ?? null),
          temporaryFilePeakFiles: plainRuns.map((result) => result.temporaryFilePeak?.peakFiles ?? null),
          temporaryBytesCounted,
          fromVersion: plain.fromVersion,
          migratedTo: plain.migratedTo,
          overHalfReadyMs: plainRuns.map((result) => result.totalMs > readyMs / 2),
        },
        staged: stagedRuns.map((result) => ({
          totalMs: round(result.totalMs),
          coldCache: result.coldCache,
          ...summarizeStaged(result.staged),
        })),
        migration57Report: plain.report,
        desktop,
      };
    }
    const text = JSON.stringify(report, null, 2);
    if (reportPath) writeFileSync(reportPath, `${text}\n`);
    console.log(REPORT_BEGIN);
    console.log(text);
    console.log(REPORT_END);
  } finally {
    rmSync(FIXTURE_ROOT, { recursive: true, force: true });
    if (!option("workspace")) rmSync(workspace, { recursive: true, force: true });
  }
}

if (args.includes("--child")) await runChild();
else if (args.includes("--build")) await runBuild();
else await runParent();
