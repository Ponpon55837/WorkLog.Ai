import console from "node:console";
import { copyFileSync, fstatSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { loadBuild, openStore, settle } from "./build.mjs";

/* node size.mjs <root of a build> <directory of w.sqlite>: what upgrading, building and rewriting cost it, as JSON. */

const FILE = "w.sqlite";
/** How long one slice of the sweep may take, and how many records it may hold (projector/sweep.ts). */
const SLICE = { maxEntities: 500, budgetMs: 50 };
const TAKEN_UP = 100;

/* ---------- the peak of the disk, seen from a second thread while the first one is inside SQLite ---------- */

/**
 * What `read` gives, or `otherwise` when what it reads is gone since it was listed.
 * @template T
 * @param {T} otherwise
 * @param {() => T} read
 */
function unlessGone(otherwise, read) {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

const bytesUnder = (/** @type {string} */ directory) =>
  unlessGone([], () => readdirSync(directory, { recursive: true, withFileTypes: true })).reduce(
    (sum, entry) => sum + unlessGone(0, () => (entry.isFile() ? statSync(join(entry.parentPath, entry.name)).size : 0)),
    0,
  );

/** SQLite unlinks its temporary files at once: only the process's open files show them. Linux only. */
const unlinkedBytes = () =>
  unlessGone([], () => readdirSync("/proc/self/fd")).reduce(
    (sum, fd) =>
      sum +
      unlessGone(0, () => (readlinkSync(`/proc/self/fd/${fd}`).endsWith("(deleted)") ? fstatSync(Number(fd)).size : 0)),
    0,
  );

function watchPeak() {
  const peak = { files: 0, temporary: 0, total: 0 };
  let watching = true;
  parentPort?.once("message", () => {
    watching = false;
  });
  const look = () => {
    const [files, temporary] = [bytesUnder(workerData), unlinkedBytes()];
    peak.files = Math.max(peak.files, files);
    peak.temporary = Math.max(peak.temporary, temporary);
    peak.total = Math.max(peak.total, files + temporary);
    if (watching) setImmediate(look);
    else parentPort?.postMessage(peak);
  };
  look();
}

async function peakWhile(/** @type {string} */ directory, /** @type {() => void} */ run) {
  const watcher = new Worker(fileURLToPath(import.meta.url), { workerData: directory });
  await new Promise((resolve) => watcher.once("online", resolve));
  run();
  const peak = new Promise((resolve) => watcher.once("message", resolve));
  watcher.postMessage("stop");
  return peak;
}

/* ---------- the measurements ---------- */

/** The bytes and rows of every table and index, each once, and the pages that hold nothing. */
function sizes(/** @type {string} */ path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const trees = db
    .prepare(
      `SELECT name, SUM(pgsize) AS bytes, SUM(unused) AS unused, SUM(payload) AS payload,
         SUM(CASE WHEN pagetype = 'leaf' THEN ncell END) AS cells
       FROM dbstat GROUP BY name ORDER BY bytes DESC`,
    )
    .all();
  const one = (/** @type {string} */ pragma) => Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get() ?? {})[0]);
  const result = { file: one("page_count") * one("page_size"), free: one("freelist_count") * one("page_size"), trees };
  db.close();
  return result;
}

/** @param {number[]} values */
const spread = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (/** @type {number} */ share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1) };
};

/** Every Session voided or restored, renamed, given other files and other times: twice over. */
function rewrite(/** @type {any} */ db) {
  for (const round of [1, 2]) {
    db.exec(`BEGIN;
      UPDATE sessions SET title = title || ' rewritten ${round}' WHERE rowid % 3 = 0;
      UPDATE sessions SET changed_files_json = json_insert(changed_files_json, '$[#]', 'rewritten/' || rowid % 97 || '.ts')
        WHERE rowid % 3 = 1 AND json_valid(changed_files_json);
      UPDATE sessions SET completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', completed_at, '+${round} hours') WHERE rowid % 4 = 0;
      UPDATE sessions SET voided_at = CASE WHEN voided_at IS NULL THEN '2026-12-01T00:00:00.000Z' END WHERE rowid % 7 = 0;
      COMMIT`);
  }
}

async function measure() {
  const [root, directory] = process.argv.slice(2);
  if (!root || !directory) throw new Error("size.mjs <root> <directory>");
  const build = await loadBuild(root);
  const path = join(directory, FILE);
  /** @type {any} */
  let store;
  let upgradeMs = 0;
  const peak = await peakWhile(directory, () => {
    const started = performance.now();
    store = openStore(build, directory, FILE);
    upgradeMs = performance.now() - started;
  });
  const db = store.databaseHandle;
  const buildAll = () =>
    Object.fromEntries(
      build.projections.map((/** @type {any} */ projection) => {
        let longest = 0;
        const started = performance.now();
        const onSlice = (/** @type {number} */ ms) => (longest = Math.max(longest, ms));
        settle(build, db, projection, { ...SLICE, onSlice });
        return [projection.name, { ms: performance.now() - started, longestSliceMs: longest }];
      }),
    );
  const built = buildAll();
  const cold = sizes(path);
  // For readers.mjs, before this file gets rows with ids of its own.
  copyFileSync(path, join(directory, "readers.sqlite"));
  const { id, root_path: projectRoot } = db
    .prepare("SELECT id, root_path FROM projects WHERE status = 'tracked' ORDER BY rowid LIMIT 1")
    .get();
  const files = db
    .prepare("SELECT changed_files_json AS files FROM sessions WHERE project_id = ? ORDER BY rowid DESC LIMIT 1")
    .get(id).files;
  const takeUp = Object.fromEntries(build.projections.map((/** @type {any} */ { name }) => [name, []]));
  for (let index = 0; index < TAKEN_UP; index += 1) {
    store.finalizeSession({
      projectRoot,
      idempotencyKey: `taken-up-${index}`,
      title: `Taken up ${index}`,
      summary: "Synthetic session about the search ranking.",
      changedFiles: JSON.parse(files),
      verification: { status: "passed" },
    });
    for (const projection of build.projections) {
      const started = performance.now();
      settle(build, db, projection, SLICE);
      takeUp[projection.name].push(performance.now() - started);
    }
  }
  rewrite(db);
  const rewritten = buildAll();
  const used = sizes(path);
  store.close();
  const sessions = db.isOpen ? undefined : new DatabaseSync(path).prepare("SELECT COUNT(*) AS n FROM sessions").get();
  console.log(
    JSON.stringify({
      sessions: sessions?.n,
      upgrade: { ms: upgradeMs, peak },
      build: built,
      takeUp: Object.fromEntries(Object.entries(takeUp).map(([name, ms]) => [name, spread(/** @type {any} */ (ms))])),
      rewrite: rewritten,
      cold,
      used,
    }),
  );
}

if (isMainThread) await measure();
else watchPeak();
