/*
 * What the path projection costs (#659): the size of its tables, the time and longest write lock of a build over a
 * scale tier, and a 200-file Session taken up from the queue. It gates no time and writes no ledger; a measurement that
 * ran no slice is an error. Times are this machine's.
 * `node packages/storage/bench/session-paths.bench.mjs [--tier=S,M]`, after `pnpm build`.
 */
import console from "node:console";
import { rmSync } from "node:fs";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { join, resolve } from "node:path";
import { generateScaleDatabase } from "./lib/synthetic-scale.mjs";
import { fixtureRoot } from "./lib/work-baseline.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const dist = (path) => import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", path)).href);
const { isProjectionCurrent, resetProjection, runProjectionSlice } = await dist("projector/projector.js");
const { SESSION_PATHS } = await dist("projector/session-paths.js");
const { SWEEP_MAX_UNITS, SWEEP_SLICE_MS } = await dist("projector/sweep.js");
const { runImmediateTransaction } = await dist("sqlite-transaction.js");

const args = process.argv.slice(2);
const tiers = (args.find((argument) => argument.startsWith("--tier="))?.slice(7) ?? "S,M").split(",");
const RUNS = 15;
// What the sweep and `projections rebuild` give each slice, so the longest hold is the one the product has.
const SLICE = { maxEntities: SWEEP_MAX_UNITS, budgetMs: SWEEP_SLICE_MS };

/** Runs slices until the projection is current, at least one; each is one write transaction. */
function catchUp(db) {
  let slices = 0;
  let longest = 0;
  const started = performance.now();
  while (!isProjectionCurrent(db, SESSION_PATHS)) {
    for (const work of ["changes", "walk"]) {
      const before = performance.now();
      const result = runProjectionSlice(db, SESSION_PATHS, work, SLICE);
      if (result.busy) throw new Error("Another connection holds the database.");
      longest = Math.max(longest, performance.now() - before);
      slices += 1;
    }
  }
  if (slices === 0) throw new Error("Nothing was measured: the projection was current already.");
  return { totalMs: Math.round(performance.now() - started), longestHoldMs: Math.round(longest), slices };
}

function sizes(db) {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const trees = db
    .prepare(
      `SELECT d.name, SUM(d.pgsize) AS bytes FROM dbstat d JOIN sqlite_master m ON m.name = d.name
       WHERE m.tbl_name IN ('session_path_sets', 'session_paths', 'path_stats', 'graph_file_totals') GROUP BY d.name ORDER BY d.name`,
    )
    .all();
  // A WITHOUT ROWID table's b-tree goes by the table's name, which the join above covers.
  const { pages } = db.prepare("SELECT page_count AS pages FROM pragma_page_count").get();
  const { size } = db.prepare("SELECT page_size AS size FROM pragma_page_size").get();
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const rows = count("session_paths");
  const total = trees.reduce((sum, tree) => sum + tree.bytes, 0);
  return {
    rows,
    statsRows: count("path_stats"),
    graphFileRows: count("graph_file_totals"),
    trees: Object.fromEntries(trees.map((tree) => [tree.name, tree.bytes])),
    bytesPerRow: Math.round(total / rows),
    databaseBytes: pages * size,
    share: Number((total / (pages * size)).toFixed(4)),
  };
}

/** A 200-file Session through the product's writers, taken up after each. */
function wideSession(store, db, root) {
  const files = Array.from({ length: 200 }, (_, i) => `src/wide/module-${i % 20}/file-${i}.ts`);
  const samples = { finalize: [], first: [], retime: [], title: [], void: [] };
  const timed = (list, work) => {
    const before = performance.now();
    const result = work();
    list.push(performance.now() - before);
    return result;
  };
  for (let run = 0; run < RUNS; run += 1) {
    const saved = timed(samples.finalize, () =>
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `wide-${run}`,
        title: "Wide",
        summary: "A Session of 200 files.",
        changedFiles: files,
      }),
    );
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    const sessionId = saved.session.id;
    timed(samples.first, () => catchUp(db));
    store.updateSessionMetadata({ sessionId, completedAt: `2027-01-01T00:00:${String(run).padStart(2, "0")}.000Z` });
    timed(samples.retime, () => catchUp(db));
    store.updateSessionTitle({ sessionId, title: "Renamed" });
    timed(samples.title, () => catchUp(db));
    store.setSessionVoid({ sessionId, voided: true, reason: "bench" });
    timed(samples.void, () => catchUp(db));
  }
  return Object.fromEntries(
    Object.entries(samples).map(([name, list]) => {
      const sorted = list.sort((a, b) => a - b);
      const at = (fraction) => Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(1));
      return [name, { medianMs: at(0.5), p90Ms: at(0.9) }];
    }),
  );
}

for (const tier of tiers) {
  const { directory, root } = fixtureRoot("work-intelligence-paths-");
  try {
    const generated = await generateScaleDatabase({ tier, directory: join(root, tier), repositoryRoot });
    generated.store.close();
    const db = new DatabaseSync(generated.databasePath);
    db.exec("PRAGMA busy_timeout = 0");
    // The generator leaves every projection current.
    runImmediateTransaction(db, () => resetProjection(db, SESSION_PATHS));
    const build = catchUp(db);
    const size = sizes(db);
    db.close();
    const { WorkIntelligenceStore } = await dist("index.js");
    const store = new WorkIntelligenceStore(generated.databasePath);
    const wide = wideSession(store, store.databaseHandle, generated.refs.projects[0].root);
    store.close();
    console.log(JSON.stringify({ tier, build, size, wide }, null, 2));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
