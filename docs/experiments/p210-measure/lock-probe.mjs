// `node --import lock-probe.mjs`: writes one line per write transaction of the process to PROBE_FILE.
//   { t, pid, kind: "slice" | "write" | "busy" | "wait", ms, checkpointMs }
// slice = a projection's transaction (it runs with busy_timeout 0); ms is from BEGIN IMMEDIATE to the end of COMMIT, the
// lock hold; busy = a slice that found the lock taken; write = any other transaction; wait = one that gave up on it.
//
// SQLite's automatic checkpoint runs inside COMMIT after the write lock is released. So the probe turns it off and runs
// the same PASSIVE checkpoint itself at the same threshold right after COMMIT, and times it apart as `checkpointMs`.
import { appendFileSync, closeSync, openSync, readSync } from "node:fs";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

const AUTOCHECKPOINT_FRAMES = 1_000;
const file = process.env.PROBE_FILE;
const noWait = new WeakSet();
const started = new WeakMap();
const { exec, prepare } = DatabaseSync.prototype;

/** What a script that imports the probe itself gets of each event. */
export const listeners = [];

function log(kind, ms, checkpointMs = 0) {
  const event = { t: Date.now(), pid: process.pid, kind, ms, checkpointMs };
  if (file) appendFileSync(file, `${JSON.stringify(event)}\n`);
  for (const listener of listeners) listener(event);
}

/** `mxFrame` of the WAL index header: the frames the WAL holds now, whatever the size of its file. */
function walFrames(path) {
  const handle = openSync(`${path}-shm`, "r");
  try {
    const bytes = new Uint8Array(4);
    readSync(handle, bytes, 0, 4, 16);
    return new DataView(bytes.buffer).getUint32(0, true);
  } finally {
    closeSync(handle);
  }
}

DatabaseSync.prototype.prepare = function (sql, ...rest) {
  if (sql === "PRAGMA busy_timeout = 0") noWait.add(this);
  else if (sql.startsWith("PRAGMA busy_timeout =")) noWait.delete(this);
  return prepare.call(this, sql, ...rest);
};
DatabaseSync.prototype.exec = function (sql) {
  if (sql !== "BEGIN IMMEDIATE" && sql !== "COMMIT") return exec.call(this, sql);
  const slice = noWait.has(this);
  const before = performance.now();
  if (sql === "COMMIT") {
    const from = started.get(this);
    started.delete(this);
    exec.call(this, sql);
    if (from === undefined) return;
    const committed = performance.now();
    if (walFrames(this.location()) >= AUTOCHECKPOINT_FRAMES) prepare.call(this, "PRAGMA wal_checkpoint(PASSIVE)").get();
    log(slice ? "slice" : "write", committed - from, performance.now() - committed);
    return;
  }
  exec.call(this, "PRAGMA wal_autocheckpoint = 0");
  try {
    exec.call(this, sql);
    started.set(this, performance.now());
  } catch (error) {
    log(slice ? "busy" : "wait", performance.now() - before);
    throw error;
  }
};
