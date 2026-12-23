/*
 * Measurements under a real second process; one configuration per run, one JSON line per run.
 *   node measure.mjs '{"rule":"sizeTruncate","shape":"indexes","n":40000,"gap":20}'
 *   node measure.mjs '{"daily":true,"shape":"tables","n":40000}'
 * shape  indexes: one table with both query orders as secondary indexes, filled in primary-key order (A)
 *        tables: the two query orders as WITHOUT ROWID tables, each filled in its own key order (B)
 * gap    ms the second process waits between two commits; 0 commits back to back; null runs no second process
 * autocheckpoint  of the second process, in frames; 1000 is what every product connection has, 0 turns it off
 * The proxy shape is not the product's DDL. The facts are in a second file, one rowid-ordered table per fill order, so
 * reading them adds nothing to the measured WAL.
 */
import { fork, spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { checkpoint, createGate, FRAME_BYTES, makeTempDirectory, openConnection } from "./lib.mjs";

const PATHS = 100;
const SELF = fileURLToPath(import.meta.url);
const FILLS = [
  { table: "p", source: "by_key", columns: ["session_id", "path", "project_id", "completed_at", "kind"] },
  { table: "p_path", source: "by_path", columns: ["project_id", "path", "completed_at", "session_id"] },
  { table: "p_time", source: "by_time", columns: ["project_id", "completed_at", "session_id", "path"] },
];

function percentile(values, share) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((x, y) => x - y);
  return Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))].toFixed(1));
}

const summary = (values) => ({
  p50: percentile(values, 0.5),
  p95: percentile(values, 0.95),
  p99: percentile(values, 0.99),
  max: percentile(values, 1),
});

function randomSource(seed) {
  let state = seed;
  const next = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 2 ** 32;
  };
  const hex = (length) => {
    let text = "";
    while (text.length < length) {
      text += Math.floor(next() * 65536)
        .toString(16)
        .padStart(4, "0");
    }
    return text.slice(0, length);
  };
  return { next, hex };
}

function createPathSource({ next, hex }) {
  const directories = Array.from({ length: 400 }, () => `packages/${hex(12)}/src/features/${hex(16)}`);
  return () => {
    const base = Math.floor(next() * 20000);
    return (index) => {
      const file = (base + index * 37) % 20000;
      return `${directories[file % 400]}/component-file-${file}.ts`;
    };
  };
}

/** Runs in its own process, so the memory of making the facts is not in the measured process. */
function generate({ source, n, shape }) {
  const db = new DatabaseSync(source);
  db.exec(`PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
    CREATE TABLE raw(session_id TEXT, path TEXT, project_id TEXT, completed_at TEXT, kind TEXT); BEGIN`);
  const insert = db.prepare("INSERT INTO raw VALUES(?,?,?,?,'modified')");
  const random = randomSource(12345);
  const pathsOf = createPathSource(random);
  for (let session = 0; session < n / PATHS; session += 1) {
    const [id, at, path] = [random.hex(32), new Date(1.7e12 + session * 6e5).toISOString(), pathsOf()];
    for (let i = 0; i < PATHS; i += 1) insert.run(id, path(i), `project-${session % 20}`, at);
  }
  db.exec("COMMIT");
  const sortMs = [];
  for (const { source: table, columns } of FILLS.slice(0, shape === "tables" ? 3 : 1)) {
    const start = performance.now();
    db.exec(`CREATE TABLE ${table} AS SELECT ${columns} FROM raw ORDER BY ${columns}`);
    sortMs.push(Math.round(performance.now() - start));
  }
  db.exec("DROP TABLE raw");
  db.close();
  console.log(JSON.stringify(sortMs));
}

/** The second process: one small commit per gap, as the product's connections do, with SQLite's own autocheckpoint. */
async function runForeground({ file, gap, autocheckpoint }) {
  const db = openConnection(file, { autocheckpoint });
  const waits = [];
  const totals = [];
  let failures = 0;
  let stopped = false;
  process.on("message", () => (stopped = true));
  process.on("disconnect", () => process.exit());
  process.send("ready");
  while (!stopped) {
    const start = performance.now();
    try {
      db.exec("BEGIN IMMEDIATE");
      waits.push(performance.now() - start);
      db.exec("UPDATE fg SET v = v + 1 WHERE id = 1; COMMIT");
      totals.push(performance.now() - start);
    } catch {
      failures += 1;
      if (db.isTransaction) db.exec("ROLLBACK");
    }
    await sleep(gap);
  }
  process.send({ commits: totals.length, failures, wait: summary(waits), total: summary(totals) });
  db.close();
  process.disconnect();
}

function createTarget(file, shape) {
  const db = openConnection(file, { autocheckpoint: 0 });
  db.exec(`
    CREATE TABLE p(session_id TEXT, path TEXT, project_id TEXT, completed_at TEXT, kind TEXT,
      PRIMARY KEY(session_id, path)) WITHOUT ROWID;
    CREATE TABLE cur(id INTEGER PRIMARY KEY, k INTEGER);
    INSERT INTO cur VALUES(1, 0);
    CREATE TABLE fg(id INTEGER PRIMARY KEY, v INTEGER);
    INSERT INTO fg VALUES(1, 0)`);
  if (shape === "indexes") {
    db.exec(`CREATE INDEX p_path ON p(project_id, path, completed_at, session_id);
      CREATE INDEX p_time ON p(project_id, completed_at, session_id, path)`);
  } else {
    db.exec(`
      CREATE TABLE p_path(project_id TEXT, path TEXT, completed_at TEXT, session_id TEXT,
        PRIMARY KEY(project_id, path, completed_at, session_id)) WITHOUT ROWID;
      CREATE TABLE p_time(project_id TEXT, completed_at TEXT, session_id TEXT, path TEXT,
        PRIMARY KEY(project_id, completed_at, session_id, path)) WITHOUT ROWID`);
  }
  checkpoint(db, "TRUNCATE");
  return db;
}

const nap = new Int32Array(new SharedArrayBuffer(4));
const pause = (ms) => Atomics.wait(nap, 0, 0, Math.max(1, ms));

/**
 * Fills the target. A batch aims at `holdMs` in the write lock and at most W / 2 frames (at most doubling, 50 to 20000 rows), its frames are
 * expected at the frames per row of the batch before it, and the lock is then free for as long as the batch held it.
 */
function fill(db, source, options, file) {
  const { shape, rule, limit, holdMs, capMs, giveUpAfter } = options;
  const gate = createGate(db, { rule, limit, giveUpAfter });
  const { stats } = gate;
  const facts = new DatabaseSync(source, { readOnly: true });
  const move = db.prepare("UPDATE cur SET k = ? WHERE id = 1");
  const seen = { frames: 0, notCopied: 0, bytes: 0, rows: [], rowsDone: 0, stoppedAt: undefined };
  const start = performance.now();
  let size = 500;
  let expected = 100;
  for (const { table, source: from, columns } of FILLS.slice(0, shape === "tables" ? 3 : 1)) {
    const read = facts.prepare(`SELECT * FROM ${from} WHERE rowid > ? ORDER BY rowid LIMIT ?`);
    const insert = db.prepare(`INSERT OR REPLACE INTO ${table} VALUES(${columns.map(() => "?")})`);
    let done = 0;
    let rows = read.all(0, size);
    while (rows.length > 0) {
      const { ran } = gate.attempt(expected, () => {
        for (const row of rows) insert.run(...columns.map((column) => row[column]));
        move.run(done + rows.length);
      });
      const { log, checkpointed } = checkpoint(db, "NOOP");
      seen.frames = Math.max(seen.frames, log);
      seen.notCopied = Math.max(seen.notCopied, log - checkpointed);
      if (ran) {
        const held = stats.holds.at(-1);
        const { frames } = stats;
        seen.bytes = Math.max(seen.bytes, statSync(`${file}-wal`).size);
        seen.rows.push(rows.length);
        seen.rowsDone += rows.length;
        done += rows.length;
        const factor = Math.min(2, Math.max(0.25, Math.min(holdMs / held, limit / 2 / frames)));
        size = Math.round(Math.min(20000, Math.max(50, size * factor)));
        expected = Math.ceil((frames * size) / rows.length);
        rows = read.all(done, size);
        pause(held);
      } else if (rule !== "commits" && rule !== "giveUp") pause(1);
      if (performance.now() - start > capMs) {
        seen.stoppedAt = `${table} at ${done} rows`;
        facts.close();
        return { seen, stats, ms: performance.now() - start };
      }
    }
  }
  facts.close();
  return { seen, stats, ms: performance.now() - start };
}

/** Compares every order, row by row, with the sorted facts. */
function isCorrect(db, source, shape) {
  const facts = new DatabaseSync(source, { readOnly: true });
  if (shape === "indexes" && db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") return false;
  for (const { table, source: from, columns } of FILLS.slice(0, shape === "tables" ? 3 : 1)) {
    const actual = db.prepare(`SELECT ${columns} FROM ${table} ORDER BY ${columns}`).iterate();
    for (const row of facts.prepare(`SELECT * FROM ${from} ORDER BY rowid`).iterate()) {
      const other = actual.next().value;
      if (!other || columns.some((column) => row[column] !== other[column])) return false;
    }
    if (!actual.next().done) return false;
  }
  facts.close();
  return true;
}

function spaceMiB(db) {
  const rows = db
    .prepare("SELECT name, SUM(pgsize) AS bytes FROM dbstat WHERE name LIKE 'p' OR name LIKE 'p\\_%' ESCAPE '\\' GROUP BY 1")
    .all();
  return Object.fromEntries(rows.map(({ name, bytes }) => [name, Number((bytes / 2 ** 20).toFixed(1))]));
}

async function startForeground(options) {
  const child = fork(SELF, ["foreground", JSON.stringify(options)]);
  const message = () => new Promise((resolve) => child.once("message", resolve));
  await message();
  return {
    async stop() {
      const result = message();
      child.send("stop");
      const value = await result;
      if (child.exitCode === null) await new Promise((resolve) => child.once("exit", resolve));
      return value;
    },
  };
}

/** What one session costs per ordinary write: pages in the WAL and time, for a new session and for a corrected one. */
function measureDaily(db, shape) {
  const random = randomSource(777);
  const pathsOf = createPathSource(randomSource(12345));
  const tables = FILLS.slice(0, shape === "tables" ? 3 : 1).map(({ table, columns }) => {
    const key = table === "p" ? ["session_id", "path"] : columns;
    return {
      columns,
      key,
      insert: db.prepare(`INSERT INTO ${table} VALUES(${columns.map(() => "?")})`),
      remove: db.prepare(`DELETE FROM ${table} WHERE (${key}) = (${key.map(() => "?")})`),
    };
  });
  const write = (rows, old) => {
    checkpoint(db, "TRUNCATE");
    const start = performance.now();
    db.exec("BEGIN IMMEDIATE");
    for (const { columns, key, insert, remove } of tables) {
      for (const row of old) remove.run(...key.map((column) => row[column]));
      for (const row of rows) insert.run(...columns.map((column) => row[column]));
    }
    db.exec("COMMIT");
    return { ms: performance.now() - start, pages: checkpoint(db, "NOOP").log };
  };
  const result = {};
  for (const paths of [1, 20, 200, 800]) {
    const added = [];
    const corrected = [];
    for (let i = 0; i < 30; i += 1) {
      const [id, path] = [random.hex(32), pathsOf()];
      const make = (at) =>
        Array.from({ length: paths }, (_, index) => ({
          session_id: id,
          path: path(index),
          project_id: `project-${i % 20}`,
          completed_at: new Date(at + i * 1000).toISOString(),
          kind: "modified",
        }));
      const first = make(1.9e12);
      added.push(write(first, []));
      corrected.push(write(make(1.8e12), first));
    }
    const report = (runs) => ({
      pages: percentile(runs.map(({ pages }) => pages), 0.5),
      ms: percentile(runs.map(({ ms }) => ms), 0.5),
      msMax: percentile(runs.map(({ ms }) => ms), 1),
    });
    result[paths] = { added: report(added), corrected: report(corrected) };
  }
  return result;
}

async function main() {
  const given = JSON.parse(process.argv[2] ?? "{}");
  const options = { rule: "sizeTruncate", shape: "indexes", n: 40000, gap: 20, limit: 1000, holdMs: 30, autocheckpoint: 1000, ...given };
  options.capMs ??= 240_000;
  options.giveUpAfter ??= 200;
  const directory = makeTempDirectory();
  const [file, source] = [join(directory, "target.db"), join(directory, "facts.db")];
  const made = spawnSync(process.execPath, [SELF, "generate", JSON.stringify({ source, ...options })], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (made.status !== 0) throw new Error("the facts could not be generated");
  const db = createTarget(file, options.shape);
  const foreground =
    options.gap === null || options.daily ? undefined : await startForeground({ file, gap: options.gap, autocheckpoint: options.autocheckpoint });
  const { seen, stats, ms } = fill(db, source, options, file);
  const rssMiB = Math.round(process.resourceUsage().maxRSS / 1024);
  const other = await foreground?.stop();
  checkpoint(db, "TRUNCATE");
  const finished = seen.stoppedAt === undefined;
  const correct = finished ? isCorrect(db, source, options.shape) : undefined;
  const { rule, shape, n, gap, limit } = options;
  const base = { rule, shape, n, gap, W: limit, s: Number((ms / 1000).toFixed(2)), correct, stoppedAt: seen.stoppedAt };
  if (options.daily) {
    console.log(JSON.stringify({ shape, n, correct, daily: measureDaily(db, shape) }));
  } else {
    console.log(
      JSON.stringify({
        ...base,
        sortMs: JSON.parse(made.stdout),
        batches: stats.batches,
        rowsPerBatch: percentile(seen.rows, 0.5),
        attempts: stats.attempts,
        locks: `${stats.locks}/${stats.lockTries}`,
        refused: stats.refused,
        maxRefusedRun: stats.maxRefusedRun,
        maxBusyRun: stats.maxBusyRun,
        hold: summary(stats.holds),
        truncates: { n: stats.truncates.length, ...summary(stats.truncates) },
        checkpoint: summary(stats.checkpoints),
        walMiB: Number((seen.bytes / 2 ** 20).toFixed(1)),
        L: seen.frames,
        LMiB: Number(((seen.frames * FRAME_BYTES) / 2 ** 20).toFixed(1)),
        notCopied: seen.notCopied,
        batchFrames: stats.maxFrames,
        rssMiB,
        spaceMiB: finished ? spaceMiB(db) : undefined,
        foreground: other,
      }),
    );
  }
  db.close();
  if (correct === false) process.exitCode = 1;
}

if (process.argv[2] === "generate") generate(JSON.parse(process.argv[3]));
else if (process.argv[2] === "foreground") await runForeground(JSON.parse(process.argv[3]));
else await main();
