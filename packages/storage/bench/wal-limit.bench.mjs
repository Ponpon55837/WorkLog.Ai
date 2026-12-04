// The WAL size limit (#672, docs/architecture.md): the routine transactions' WAL use that the limit is derived from,
// truncation counts over routine workloads, and the two-process acceptance after a transaction of 1 GiB or more.
// Synthetic data only. `--check` exits non-zero when routine writes truncate or the WAL ends above the limit.
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { generateScaleDatabase } from "./lib/synthetic-scale.mjs";
import { largeTransactionScenario, MIB, startPeer, walBytes } from "./lib/wal-limit.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const checkMode = args.includes("--check");
const parts = option("part", "routine,large").split(",");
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

function round(value, digits = 2) {
  return Number(value.toFixed(digits));
}

/** Counts the WAL growth of each transaction the store commits while `operation` runs. */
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
  return { transactions: transactions.length, largestMiB: round(Math.max(0, ...transactions) / MIB, 3) };
}

/** Tracks the WAL file after every step: a drop in size is a truncation. */
function walTracker(databasePath) {
  let previous = walBytes(databasePath);
  const tracker = { steps: 0, truncations: 0, largestMiB: round(previous / MIB) };
  tracker.after = () => {
    const size = walBytes(databasePath);
    tracker.steps += 1;
    if (size < previous) tracker.truncations += 1;
    previous = size;
    tracker.largestMiB = Math.max(tracker.largestMiB, round(size / MIB));
  };
  return tracker;
}

function routineWrites(store, refs) {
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
    store.deleteSession(sessionId);
  };
  // A finalize is followed by the reads that index it, as the next request does.
  const finalizeAndIndex = () => {
    const sessionId = finalize();
    store.syncSearchIndex();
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
  const writes = routineWrites(store, refs);
  const counts = store.databaseHandle
    .prepare("SELECT project_id AS id, count(*) AS sessions FROM sessions GROUP BY project_id ORDER BY sessions")
    .all();
  const largestProject = counts.at(-1);
  const importProject = store.exportProjectData({ type: "project", projectId: largestProject.id });
  const importAll = store.exportProjectData({ type: "all" });
  const freshStore = (name) => {
    const directory = join(workspace, name);
    mkdirSync(directory, { recursive: true });
    const path = join(directory, `${name}.sqlite`);
    return { path, store: new WorkIntelligenceStore(path) };
  };

  // 1. Each routine write path's largest transaction, on the scale database.
  for (let index = 0; index < 3; index += 1) writes.finalize();
  store.syncSearchIndex();
  const measured = [
    ["finalize Session (20 files, 10 events)", () => writes.finalize()],
    ["finalize Session with its index and related-work syncs", () => writes.finalizeAndIndex()],
    ["Knowledge page update (12 sections × 8,000 chars)", () => writes.updatePage()],
    ["outstanding items, one batch of 100", () => writes.resolveOutstanding()],
    ["delete one Session", () => writes.deleteSession()],
  ].map(([name, operation]) => ({ name, ...transactionWal(store, databasePath, operation) }));
  const projectImport = freshStore("import-project-measure");
  measured.push({
    name: `import one project (${largestProject.sessions} Sessions) with its index sync`,
    ...transactionWal(projectImport.store, projectImport.path, () =>
      projectImport.store.importProjectData({ bundle: importProject, remap: [] }),
    ),
  });
  projectImport.store.close();
  const allImport = freshStore("import-all-measure");
  const largeImport = {
    name: `import every project (${counts.reduce((sum, row) => sum + row.sessions, 0)} Sessions) with its index sync`,
    ...transactionWal(allImport.store, allImport.path, () =>
      allImport.store.importProjectData({ bundle: importAll, remap: [] }),
    ),
  };
  allImport.store.close();
  const largestRoutineMiB = Math.max(...measured.map((entry) => entry.largestMiB));
  const neededMiB = round(thresholdMiB + largestRoutineMiB, 3);

  // 2. Routine workloads with the production settings, another process reading between writes.
  const peer = startPeer();
  const workloads = [];
  try {
    await peer.call("open", { path: databasePath });
    const onScale = walTracker(databasePath);
    for (let round_ = 0; round_ < ROUTINE_ROUNDS; round_ += 1) {
      writes.finalizeAndIndex();
      onScale.after();
      await peer.call("read");
      if (round_ % EVERY === EVERY - 1) {
        for (const step of [writes.updatePage, writes.resolveOutstanding, writes.deleteSession]) {
          step();
          onScale.after();
          await peer.call("read");
        }
      }
    }
    workloads.push({
      name: `tier ${tier}: ${ROUTINE_ROUNDS} finalizes with index syncs, page updates, batches, deletions`,
      ...onScale,
    });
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
      const fresh = routineWrites(target.store, { projects: [{ ...project, id: added.id }] });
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
  const beyond = await importWorkload("import-all", importAll);
  store.close();
  for (const workload of [...workloads, beyond]) delete workload.after;
  return {
    pageSize,
    autocheckpointThresholdMiB: thresholdMiB,
    measured,
    largestRoutineMiB,
    neededMiB,
    limitMiB: WAL_SIZE_LIMIT_BYTES / MIB,
    workloads,
    beyondRoutine: { ...largeImport, workload: beyond },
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
    const { neededMiB, limitMiB, workloads } = report.routine;
    if (neededMiB > limitMiB) problems.push(`routine WAL use ${neededMiB} MiB exceeds the limit ${limitMiB} MiB`);
    for (const workload of workloads) {
      if (workload.truncations > 0) problems.push(`${workload.name}: ${workload.truncations} truncations`);
      if (workload.largestMiB > limitMiB) problems.push(`${workload.name}: WAL reached ${workload.largestMiB} MiB`);
    }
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
