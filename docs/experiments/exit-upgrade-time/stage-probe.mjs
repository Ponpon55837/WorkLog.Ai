import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";

/*
 * Splits one upgrade into consecutive segments. Every statement the product runs goes through `node:sqlite`, so the
 * methods of its two classes are wrapped: `segmentBefore` and `segmentAfter` look at the statement text and say when the
 * next segment begins. A segment ends where the next begins, so nothing is left out or counted twice; time outside any
 * statement (JavaScript, file operations) stays in the segment it happens in and is reported as `jsMs`.
 *
 * The segments follow the product's own order (packages/storage/src/database-initialization.ts):
 * `initializeWorkIntelligenceDatabase` up to `BEGIN IMMEDIATE`, `migrateInsideLock`, one segment per migration
 * (`applySchemaMigrations` records each with an INSERT into schema_migrations), the steps after them, COMMIT, and
 * what follows it.
 */

const COUNTERS = ["vmSteps", "scanSteps", "sorts", "autoIndexRows", "statements", "pagesWritten", "pagesSpilled", "pagesRead", "ticks"];
const EMPTY = /^\s*(?:(?:--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)\s*)*$/;
const INDEX_NAME = /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/i;

/** Builds vm-probe.c (needs a C compiler and sqlite3ext.h) and returns the path, or undefined where it cannot. */
export function buildVmProbe() {
  if (process.env.WI_VM_PROBE && existsSync(process.env.WI_VM_PROBE)) return process.env.WI_VM_PROBE;
  const target = join(mkdtempSync(join(tmpdir(), "wi-vm-probe-")), "vm-probe.so");
  const source = fileURLToPath(new URL("vm-probe.c", import.meta.url));
  const built = spawnSync("cc", ["-O2", "-shared", "-fPIC", "-o", target, source], { encoding: "utf8" });
  if (built.status === 0) return target;
  console.error(`No VM step counts: ${built.error?.message ?? built.stderr}`);
  return undefined;
}

/** Loads the counters into this process; returns a function that reads the totals. */
export function loadCounters(path, stride = 1) {
  if (!path) return () => COUNTERS.map(() => 0);
  const reader = new DatabaseSync(":memory:", { allowExtension: true });
  reader.loadExtension(path, "sqlite3_vmprobe_init");
  reader.prepare("SELECT wi_stride(?)").get(stride);
  const statement = reader.prepare("SELECT wi_probe() AS totals");
  return () => JSON.parse(statement.get().totals);
}

/**
 * Installs the probe. `versions` are the migrations that will run. `mistake` plants a wrong probe for the self-check:
 * "late-boundary" starts every migration after the first when its second statement begins, "lost-counter" drops the VM steps of
 * statements run by `exec`.
 */
export function installStageProbe({ versions, readCounters, mistake }) {
  const original = {
    exec: DatabaseSync.prototype.exec,
    prepare: DatabaseSync.prototype.prepare,
    run: StatementSync.prototype.run,
    all: StatementSync.prototype.all,
    get: StatementSync.prototype.get,
    iterate: StatementSync.prototype.iterate,
  };
  const started = performance.now();
  const segments = [];
  const statements = [];
  let current;
  let owner;
  let phase = "open";
  let pending;
  let sqlDepth = 0;
  let lockBegin;
  let lockEnd;
  // The totals move only when a statement ends inside `call`, so the last read stands until the next one ends.
  let totals = readCounters();

  const close = (at, counters) => {
    current.ms += at - current.at;
    counters.forEach((value, index) => (current[COUNTERS[index]] += value - current.from[index]));
  };
  const enter = (name) => {
    if (current?.name === name) return;
    const at = performance.now() - started;
    if (current) close(at, totals);
    current = segments.find((segment) => segment.name === name);
    if (!current) {
      current = { name, ms: 0, sqlMs: 0, ...Object.fromEntries(COUNTERS.map((counter) => [counter, 0])) };
      segments.push(current);
    }
    current.at = at;
    current.from = totals;
  };
  enter("open: checks before the lock");

  const segmentBefore = (db, sql) => {
    if (pending?.waited) {
      enter(pending.name);
      pending = undefined;
    } else if (pending) pending.waited = true;
    if (phase === "open") {
      if (/dbstat/.test(sql)) enter("open: size of the largest b-tree (dbstat)");
      else if (/wal_checkpoint/.test(sql)) enter("open: empty an old WAL");
      else if (/^\s*BEGIN\s+IMMEDIATE/i.test(sql)) {
        owner = db;
        phase = "locked";
        lockBegin = performance.now() - started;
        enter("lock: state and write checks");
      }
      return;
    }
    if (phase === "locked") {
      if (/PRAGMA encoding/.test(sql) && db === owner) enter("preflight of the stored times");
      else if (/^\s*VACUUM\s+INTO/i.test(sql)) enter("backup: VACUUM INTO");
      else if (/quick_check/.test(sql)) enter("backup: quick_check of the copy");
      else if (db === owner && /^\s*CREATE TABLE IF NOT EXISTS schema_migrations/.test(sql) && current.name === "schema and legacy steps")
        enter(`migration ${versions[0]}`);
      else if (db === owner && /^backup/.test(current.name)) enter("schema and legacy steps");
      else if (current.name.startsWith("after migrations")) {
        if (/origin .*pragma_index_list/s.test(sql)) enter("after migrations: named read indexes, statistics");
        else if (/FROM projects/.test(sql)) enter("after migrations: project roots");
      }
      if (db === owner && /^\s*COMMIT\b/i.test(sql)) enter("COMMIT and checkpoint");
    }
  };
  const segmentAfter = (db, sql, parameters) => {
    if (phase !== "locked" || db !== owner) return;
    if (/^\s*INSERT INTO schema_migrations\b/.test(sql)) {
      const index = versions.indexOf(Number(parameters[0]));
      const next = index + 1 < versions.length ? `migration ${versions[index + 1]}` : "after migrations: stored-time triggers";
      if (mistake === "late-boundary") pending = { name: next, waited: false };
      else enter(next);
    } else if (/^\s*COMMIT\b/i.test(sql)) {
      phase = "committed";
      lockEnd = performance.now() - started;
      enter("after commit: backups, services");
    }
  };

  const known = new WeakMap();
  const entries = new Map();
  /** One call into SQLite: its own time (calls inside it, from a function or an iterator's reader, are theirs). */
  const call = (db, sql, viaExec, run, ended = () => true) => {
    segmentBefore(db, sql);
    const segment = current;
    const outer = sqlDepth === 0;
    const from = totals;
    const at = performance.now();
    let result;
    sqlDepth += 1;
    try {
      result = run();
      return result;
    } finally {
      sqlDepth -= 1;
      const ms = performance.now() - at;
      if (ended(result)) totals = readCounters();
      const to = totals;
      if (outer) segment.sqlMs += ms;
      if (mistake === "lost-counter" && viaExec) segment.vmSteps -= to[0] - from[0];
      let entry = entries.get(sql)?.get(segment.name);
      if (!entry) {
        entry = { segment: segment.name, sql: sql.replace(/\s+/g, " ").trim(), index: INDEX_NAME.exec(sql)?.[1], calls: 0, ms: 0, vmSteps: 0, scanSteps: 0, pagesWritten: 0 };
        if (!entries.has(sql)) entries.set(sql, new Map());
        entries.get(sql).set(segment.name, entry);
        statements.push(entry);
      }
      entry.calls += 1;
      entry.ms += ms;
      entry.vmSteps += to[0] - from[0];
      entry.scanSteps += to[1] - from[1];
      entry.pagesWritten += to[5] - from[5];
    }
  };

  DatabaseSync.prototype.exec = function exec(sql) {
    let rest = sql;
    while (!EMPTY.test(rest)) {
      const statement = original.prepare.call(this, rest);
      const text = statement.sourceSQL;
      if (!text || !rest.startsWith(text)) throw new Error("The stage probe could not split an exec into statements.");
      const method = statement.columns().length > 0 ? "all" : "run";
      // `exec` returns nothing, so a row id past 2^53 (the index resets it to one) must not make `run` throw.
      statement.setReadBigInts(true);
      call(this, text, true, () => original[method].call(statement));
      segmentAfter(this, text, []);
      rest = rest.slice(text.length);
    }
  };
  DatabaseSync.prototype.prepare = function prepare(sql, ...options) {
    const statement = original.prepare.call(this, sql, ...options);
    known.set(statement, { db: this, sql });
    return statement;
  };
  for (const method of ["run", "all", "get"])
    StatementSync.prototype[method] = function probed(...parameters) {
      const source = known.get(this);
      if (!source) return original[method].apply(this, parameters);
      const result = call(source.db, source.sql, false, () => original[method].apply(this, parameters));
      segmentAfter(source.db, source.sql, parameters);
      return result;
    };
  // The product's iterators are read one row at a time, as without the probe: each step is a call of its own.
  StatementSync.prototype.iterate = function iterate(...parameters) {
    const source = known.get(this);
    const rows = original.iterate.apply(this, parameters);
    if (!source) return rows;
    return {
      next: () => call(source.db, source.sql, false, () => rows.next(), (step) => step?.done !== false),
      return: (value) => (rows.return ? rows.return(value) : { done: true, value }),
      [Symbol.iterator]() {
        return this;
      },
    };
  };

  return {
    finish() {
      const at = performance.now() - started;
      close(at, totals);
      Object.assign(DatabaseSync.prototype, { exec: original.exec, prepare: original.prepare });
      for (const method of ["run", "all", "get", "iterate"]) StatementSync.prototype[method] = original[method];
      return {
        totalMs: at,
        lockHeldMs: lockEnd - lockBegin,
        segments: segments.map((segment) => {
          const { name, ms, sqlMs } = segment;
          return { name, ms, sqlMs, jsMs: ms - sqlMs, ...Object.fromEntries(COUNTERS.map((key) => [key, segment[key]])) };
        }),
        statements,
      };
    },
  };
}
