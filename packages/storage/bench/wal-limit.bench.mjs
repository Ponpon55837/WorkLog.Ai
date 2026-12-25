// The WAL size limit (#672, docs/architecture.md): the routine transactions' WAL use that the limit is derived from,
// truncation counts over routine workloads, and the two-process acceptance after a transaction of 1 GiB or more.
// Synthetic data only. `--check` exits non-zero when a routine write other than a deletion shrinks the WAL, a deletion
// does not leave it empty, or it ends above the limit.
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { generateScaleDatabase } from "./lib/synthetic-scale.mjs";
import { projectionSettler } from "./lib/settle-projections.mjs";
import { largeTransactionScenario, MIB, startPeer, walBytes } from "./lib/wal-limit.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const checkMode = args.includes("--check");
const parts = option("part", "routine").split(",");
const tier = option("tier", "S");
const bigMiB = Number(option("mib", "1100"));
const reportPath = option("report");
const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const { WAL_SIZE_LIMIT_BYTES, WorkIntelligenceStore } = await import(
  pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href
);
const AUTOCHECKPOINT_PAGES = 1000;
const ROUTINE_ROUNDS = 200;
const EVERY = 20;
// Runs per routine path for its distribution; deletion writes a full backup first, so it runs fewer times.
const RUNS = { finalize: Number(option("runs", "400")), page: 100, outstanding: 100, deletion: 20, import: 3 };
// The routine import is a project of this size (the largest at tier S); a larger project's import is a large transaction.
const ROUTINE_IMPORT_SESSIONS = 1_001;

function round(value, digits = 2) {
  return Number(value.toFixed(digits));
}

function percentile(sorted, fraction) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
}

/**
 * The WAL growth of each transaction the store commits while `operation` runs, and of the whole operation: the part
 * outside BEGIN…COMMIT (autocommit statements) is the difference, so nothing written goes unmeasured.
 */
function transactionWal(store, databasePath, operation) {
  const database = store.databaseHandle;
  const originalExec = database.exec;
  const transactions = [];
  let startBytes;
  database.exec = function (statement) {
    const normalized = statement.trim().toUpperCase();
    if (normalized.startsWith("BEGIN")) startBytes = walBytes(databasePath);
    const result = originalExec.call(database, statement);
    if (normalized === "COMMIT" && startBytes !== undefined) {
      transactions.push(walBytes(databasePath) - startBytes);
      startBytes = undefined;
    }
    if (normalized === "ROLLBACK") startBytes = undefined;
    return result;
  };
  // No checkpoint rewinds the WAL while it is measured, so each transaction's frames are its growth.
  database.exec("PRAGMA wal_autocheckpoint = 0");
  database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  try {
    operation();
  } finally {
    database.exec = originalExec;
    database.exec(`PRAGMA wal_autocheckpoint = ${AUTOCHECKPOINT_PAGES}`);
  }
  const total = walBytes(databasePath);
  const inTransactions = transactions.reduce((sum, bytes) => sum + bytes, 0);
  return { largest: Math.max(0, ...transactions), total, outside: total - inTransactions };
}

/**
 * The distribution of runs: `largest` is each run's largest transaction, `run` its whole WAL growth (all of its
 * transactions and autocommit statements). The limit is derived from the largest transaction: the auto-checkpoint runs
 * after every commit that leaves 1,000 pages or more, so the WAL a rewind finds is under the threshold plus the one
 * transaction that crossed it, however many transactions a run has. The run's growth is reported for comparison.
 */
function summarize(name, runs) {
  const largest = runs.map((run) => run.largest).sort((left, right) => left - right);
  const whole = runs.map((run) => run.total).sort((left, right) => left - right);
  return {
    name,
    runs: runs.length,
    p50MiB: round(percentile(largest, 0.5) / MIB, 3),
    p99MiB: round(percentile(largest, 0.99) / MIB, 3),
    maxMiB: round(largest.at(-1) / MIB, 3),
    runP50MiB: round(percentile(whole, 0.5) / MIB, 3),
    runP99MiB: round(percentile(whole, 0.99) / MIB, 3),
    runMaxMiB: round(whole.at(-1) / MIB, 3),
    outsideTransactionsMaxMiB: round(Math.max(...runs.map((run) => run.outside)) / MIB, 3),
  };
}

/** Runs one routine path `runs` times on the same database. */
function distribution(name, store, databasePath, runs, operation) {
  const measured = [];
  const started = performance.now();
  for (let run = 0; run < runs; run += 1) measured.push(transactionWal(store, databasePath, operation));
  return { ...summarize(name, measured), msPerRun: round((performance.now() - started) / runs, 0) };
}

/**
 * Tracks the WAL file after every step. A deletion rewrites the database file, so the WAL grows to its size and must be
 * empty when the step ends; after any other step a drop in size is a truncation by the limit, and counts.
 */
function walTracker(databasePath) {
  let previous = walBytes(databasePath);
  const tracker = { steps: 0, truncations: 0, largestMiB: round(previous / MIB), deletions: 0, deletionsNotEmptied: 0 };
  tracker.after = ({ deletion = false } = {}) => {
    const size = walBytes(databasePath);
    tracker.steps += 1;
    if (deletion) {
      tracker.deletions += 1;
      if (size > 0) tracker.deletionsNotEmptied += 1;
    } else {
      if (size < previous) tracker.truncations += 1;
      tracker.largestMiB = Math.max(tracker.largestMiB, round(size / MIB));
    }
    previous = size;
  };
  return tracker;
}

function routineWrites(store, refs, settle) {
  const database = store.databaseHandle;
  const project = refs.projects[0];
  let count = 0;
  const finalize = () => {
    count += 1;
    const result = store.finalizeSession({
      projectRoot: project.root,
      idempotencyKey: `wal-routine-${count}`,
      title: `Routine ${count}`,
      summary: "Synthetic routine write.",
      changedFiles: Array.from({ length: 20 }, (_, file) => `src/area-${file}/mod-${count % 20}/file-${file}.ts`),
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      events: Array.from({ length: 10 }, (_, event) => ({
        type: "execution",
        summary: `Step ${event}`,
        occurredAt: new Date().toISOString(),
      })),
    });
    if (result.outcome !== "finalized") throw new Error(`finalize: ${result.outcome}`);
    return result.session.id;
  };
  const sources = database
    .prepare("SELECT id FROM sessions WHERE project_id = ? AND voided_at IS NULL ORDER BY id LIMIT 300")
    .all(project.id)
    .map((row) => row.id);
  const page = database.prepare("SELECT id FROM knowledge_pages WHERE project_id = ? LIMIT 1").get(project.id);
  let pageEdits = 0;
  const updatePage = () => {
    pageEdits += 1;
    const result = store.updateKnowledgePage({
      pageId: page.id,
      sections: Array.from({ length: 12 }, (_, section) => ({
        heading: `Topic ${section}`,
        content: `Edit ${pageEdits} of topic ${section}. `.padEnd(7990, "Synthetic rule text. "),
        sourceSessionIds: sources.slice(section * 20, section * 20 + 20),
      })),
    });
    if (result.outcome !== "knowledge_page_updated") throw new Error(`page update: ${result.outcome}`);
  };
  const items = database
    .prepare(
      `SELECT i.id, i.source_session_id AS sessionId FROM outstanding_items i
       JOIN sessions s ON s.id = i.source_session_id AND s.project_id = i.project_id AND s.voided_at IS NULL
       WHERE i.project_id = ? AND i.status = 'pending' ORDER BY i.id LIMIT 100`,
    )
    .all(project.id);
  const itemIds = items.map((row) => row.id);
  // Deleted Sessions are neither cited by the page nor the source of a batched item.
  const kept = new Set(items.map((row) => row.sessionId));
  const deletable = sources.slice(240).filter((id) => !kept.has(id));
  let batches = 0;
  // The same 100 items go back and forth, so every batch changes all of them.
  const resolveOutstanding = () => {
    batches += 1;
    const result = store.batchUpdateOutstandingItemStatus({ itemIds, status: batches % 2 ? "completed" : "pending" });
    if (result.outcome !== "outstanding_items_updated") throw new Error(`outstanding batch: ${result.outcome}`);
  };
  let deleted = 0;
  const deleteSession = () => {
    const sessionId = deletable[deleted++];
    store.setSessionVoid({ sessionId, voided: true, reason: "Synthetic deletion." });
    return store.deleteSession(sessionId);
  };
  // A finalize is followed by what indexes it: the search projection's catch-up and the related-work read.
  const finalizeAndIndex = () => {
    const sessionId = finalize();
    settle(store);
    store.getRelatedWork(sessionId);
  };
  return { finalize, finalizeAndIndex, updatePage, resolveOutstanding, deleteSession };
}

async function routinePart(workspace) {
  console.log(`Generating tier ${tier}...`);
  const generated = await generateScaleDatabase({ tier, directory: join(workspace, tier), repositoryRoot });
  const { store, databasePath, refs } = generated;
  const pageSize = store.databaseHandle.prepare("PRAGMA page_size").get().page_size;
  const thresholdMiB = round(((AUTOCHECKPOINT_PAGES - 1) * (pageSize + 24) + 32) / MIB, 3);
  const settle = await projectionSettler(repositoryRoot);
  const writes = routineWrites(store, refs, settle);
  const counts = store.databaseHandle
    .prepare("SELECT project_id AS id, count(*) AS sessions FROM sessions GROUP BY project_id ORDER BY sessions")
    .all();
  const largestProject = counts.at(-1);
  const routineProject = counts.filter((row) => row.sessions <= ROUTINE_IMPORT_SESSIONS).at(-1);
  const importProject = store.exportProjectData({ type: "project", projectId: routineProject.id });
  const importLargest =
    largestProject.sessions > ROUTINE_IMPORT_SESSIONS
      ? store.exportProjectData({ type: "project", projectId: largestProject.id })
      : undefined;
  const importAll = store.exportProjectData({ type: "all" });
  const freshStore = (name) => {
    const directory = join(workspace, name);
    mkdirSync(directory, { recursive: true });
    const path = join(directory, `${name}.sqlite`);
    return { path, store: new WorkIntelligenceStore(path) };
  };

  // 1. Each routine write path's transactions, many times each, on the scale database.
  for (let index = 0; index < 3; index += 1) writes.finalize();
  settle(store);
  const measured = [
    ["finalize Session with its index and related-work syncs", RUNS.finalize, () => writes.finalizeAndIndex()],
    ["Knowledge page update (12 sections × 8,000 chars)", RUNS.page, () => writes.updatePage()],
    ["outstanding items, one batch of 100", RUNS.outstanding, () => writes.resolveOutstanding()],
  ].map(([name, runs, operation]) => distribution(name, store, databasePath, runs, operation));
  // Not a routine write for the limit: its WAL use follows the size of the file, and it empties the WAL itself.
  let walAfterDeletionBytes = 0;
  const deletionsStarted = performance.now();
  for (let run = 0; run < RUNS.deletion; run += 1) {
    writes.deleteSession();
    walAfterDeletionBytes = Math.max(walAfterDeletionBytes, walBytes(databasePath));
  }
  const deletion = {
    name: "delete one Session",
    runs: RUNS.deletion,
    databaseMiB: round(statSync(databasePath).size / MIB, 3),
    walAfterMaxMiB: round(walAfterDeletionBytes / MIB, 3),
    msPerRun: round((performance.now() - deletionsStarted) / RUNS.deletion, 0),
  };
  let importRun = 0;
  const importOnce = (bundle) => () => {
    const target = freshStore(`import-measure-${(importRun += 1)}`);
    try {
      return transactionWal(target.store, target.path, () => target.store.importProjectData({ bundle, remap: [] }));
    } finally {
      target.store.close();
    }
  };
  const importDistribution = (name, bundle) => summarize(name, Array.from({ length: RUNS.import }, importOnce(bundle)));
  measured.push(
    importDistribution(`import one project (${routineProject.sessions} Sessions) with its index sync`, importProject),
  );
  // Writes whose size follows a whole project or database: listed as large transactions, not routine.
  const allName = `import every project (${counts.reduce((sum, row) => sum + row.sessions, 0)} Sessions) with its index sync`;
  const large = [];
  if (importLargest)
    large.push(
      importDistribution(
        `import the largest project (${largestProject.sessions} Sessions) with its index sync`,
        importLargest,
      ),
    );
  // From tier M on, the whole database is over the import format's item limit, so the file is refused before writing.
  let importAllRefused;
  try {
    large.push(importDistribution(allName, importAll));
  } catch (error) {
    if (error?.code !== "invalid_input") throw error;
    importAllRefused = error.message;
    large.push({ name: allName, refused: importAllRefused });
  }
  const project = refs.projects.find((entry) => entry.id === largestProject.id);
  const timedLarge = (name, operation) => {
    const started = performance.now();
    const { largest } = transactionWal(store, databasePath, operation);
    large.push({ name, maxMiB: round(largest / MIB, 3), ms: round(performance.now() - started, 0) });
  };
  const anySession = store.databaseHandle
    .prepare("SELECT id FROM sessions WHERE project_id = ? AND voided_at IS NULL LIMIT 1")
    .get(project.id).id;
  timedLarge(`rename the largest project (${largestProject.sessions} Sessions), then read related work`, () => {
    store.updateProject(project.id, { name: "Synthetic project 0 renamed" });
    store.getRelatedWork(anySession);
  });
  store.updateProject(project.id, { status: "paused" });
  timedLarge("track the paused largest project again, then read related work", () => {
    store.updateProject(project.id, { status: "tracked" });
    store.getRelatedWork(anySession);
  });
  const largestRoutineMiB = Math.max(...measured.map((entry) => entry.maxMiB));
  const neededMiB = round(thresholdMiB + largestRoutineMiB, 3);

  // 2. Routine workloads with the production settings, another process reading between writes.
  const peer = startPeer();
  const workloads = [];
  let deletionWithReader;
  try {
    await peer.call("open", { path: databasePath });
    // The large transactions above leave their WAL behind; the workload starts from an empty one.
    store.databaseHandle.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    const onScale = walTracker(databasePath);
    for (let round_ = 0; round_ < ROUTINE_ROUNDS; round_ += 1) {
      writes.finalizeAndIndex();
      onScale.after();
      await peer.call("read");
      if (round_ % EVERY === EVERY - 1) {
        for (const step of [writes.updatePage, writes.resolveOutstanding, writes.deleteSession]) {
          step();
          onScale.after({ deletion: step === writes.deleteSession });
          await peer.call("read");
        }
      }
    }
    workloads.push({
      name: `tier ${tier}: ${ROUTINE_ROUNDS} finalizes with index syncs, page updates, batches, deletions`,
      ...onScale,
    });
    // A reader across a deletion keeps the rewritten file in the WAL; the second write after it lets go bounds it.
    await peer.call("hold");
    const { fileRewritten } = writes.deleteSession();
    const walWithReaderMiB = round(walBytes(databasePath) / MIB);
    await peer.call("release");
    writes.finalize();
    writes.finalize();
    deletionWithReader = { fileRewritten, walWithReaderMiB, walAfterMiB: round(walBytes(databasePath) / MIB) };
    await peer.call("close");
  } finally {
    peer.stop();
  }
  const importWorkload = async (name, bundle) => {
    const target = freshStore(name);
    const project = { root: join(workspace, `${name}-root`) };
    mkdirSync(project.root, { recursive: true });
    const added = target.store.addProject(`WAL ${name}`, project.root);
    target.store.updateProject(added.id, { status: "tracked" });
    const targetPeer = startPeer();
    try {
      await targetPeer.call("open", { path: target.path });
      const tracker = walTracker(target.path);
      const started = performance.now();
      target.store.importProjectData({ bundle, remap: [] });
      const importMs = round(performance.now() - started, 0);
      tracker.after();
      await targetPeer.call("read");
      const fresh = routineWrites(target.store, { projects: [{ ...project, id: added.id }] }, settle);
      for (let index = 0; index < 50; index += 1) {
        fresh.finalizeAndIndex();
        tracker.after();
        await targetPeer.call("read");
      }
      await targetPeer.call("close");
      return { name, importMs, ...tracker };
    } finally {
      targetPeer.stop();
      target.store.close();
    }
  };
  workloads.push(await importWorkload("import-project", importProject));
  const beyond = importAllRefused
    ? { name: "import-all", refused: importAllRefused }
    : await importWorkload("import-all", importAll);
  store.close();
  for (const workload of [...workloads, beyond]) delete workload.after;
  return {
    pageSize,
    autocheckpointThresholdMiB: thresholdMiB,
    measured,
    deletion,
    deletionWithReader,
    largestRoutineMiB,
    neededMiB,
    limitMiB: WAL_SIZE_LIMIT_BYTES / MIB,
    workloads,
    large,
    largeImportWorkload: beyond,
  };
}

async function largePart(workspace) {
  const directory = join(workspace, "large");
  mkdirSync(directory, { recursive: true });
  const results = [];
  for (const peerHolds of [false, true]) {
    console.log(`Large transaction of ${bigMiB} MiB, peer ${peerHolds ? "holding a snapshot" : "idle"}...`);
    results.push(
      await largeTransactionScenario({
        Store: WorkIntelligenceStore,
        directory,
        bigMiB,
        limitBytes: WAL_SIZE_LIMIT_BYTES,
        peerHolds,
      }),
    );
  }
  return results;
}

function failures(report) {
  const problems = [];
  if (report.routine) {
    const { neededMiB, limitMiB, workloads, deletionWithReader } = report.routine;
    if (neededMiB > limitMiB) problems.push(`routine WAL use ${neededMiB} MiB exceeds the limit ${limitMiB} MiB`);
    for (const workload of workloads) {
      if (workload.truncations > 0) problems.push(`${workload.name}: ${workload.truncations} truncations`);
      if (workload.largestMiB > limitMiB) problems.push(`${workload.name}: WAL reached ${workload.largestMiB} MiB`);
      if (workload.deletionsNotEmptied > 0)
        problems.push(`${workload.name}: ${workload.deletionsNotEmptied} deletions left a WAL`);
    }
    // Without the reader holding the deletion back there is nothing to bound.
    if (deletionWithReader.fileRewritten !== false) problems.push("deletion with a reader: the file was rewritten");
    if (deletionWithReader.walAfterMiB > limitMiB)
      problems.push(`deletion with a reader: WAL ${deletionWithReader.walAfterMiB} MiB after the reader left`);
  }
  for (const scenario of report.large ?? []) {
    if (!scenario.withinLimit)
      problems.push(`${scenario.scenario}: WAL ${scenario.walJudgedMiB} MiB after the judged write`);
    if (scenario.busy > 0) problems.push(`${scenario.scenario}: ${scenario.busy} SQLITE_BUSY`);
    if (scenario.journalSizeLimit !== WAL_SIZE_LIMIT_BYTES) problems.push(`${scenario.scenario}: limit not set`);
  }
  return problems;
}

async function main() {
  const workspace = mkdtempSync(join(tmpdir(), "work-intelligence-wal-limit-"));
  const report = { limitBytes: WAL_SIZE_LIMIT_BYTES, platform: process.platform, node: process.version };
  try {
    if (parts.includes("routine")) report.routine = await routinePart(workspace);
    if (parts.includes("large")) report.large = await largePart(workspace);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
  report.failures = failures(report);
  console.log(JSON.stringify(report, null, 2));
  if (reportPath) writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  if (checkMode && report.failures.length > 0) {
    console.error(`WAL size limit check failed:\n${report.failures.join("\n")}`);
    process.exitCode = 1;
  }
}

await main();
