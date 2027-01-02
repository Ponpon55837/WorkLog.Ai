import console from "node:console";
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { clearInterval, setInterval, setTimeout } from "node:timers";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { backdateKnowledgeCreation, copier, pageReadAtSave, templateRow } from "./lib/synthetic-scale.mjs";
import { historyProblem } from "./lib/ledger-history.mjs";
import { workClock } from "./lib/work-gates.mjs";
import { observeCallSites } from "./lib/call-site-observer.mjs";
import { observationProblems, readCallSiteLists } from "./lib/call-site-lists.mjs";
import { projectionSettler } from "./lib/settle-projections.mjs";
import { databaseFiles, fixtureHash, seedDatabaseId } from "./lib/work-result.mjs";
import {
  advanceDataRevision,
  checkAgainstLedger,
  coldDifferences,
  fixtureRoot,
  measureCaseWork,
  measureColdPair,
  measureWork,
  pinClock,
  planLedgerUpdate,
  printWork,
  readBaseline,
  seedRandomUuids,
  writeLedger,
} from "./lib/work-baseline.mjs";

const args = process.argv.slice(2);
const sessionCountArgument = args.find((argument) => !argument.startsWith("--"));
const sessionCount = Number(sessionCountArgument ?? 5000);
const checkMode = args.includes("--check");
// --work measures each case's SQL work once instead of timing it, against bench/work-baseline.json (--check) or into it
// (--update-baseline [--reason="..." --issue=#n] [--retire="<case>"]). docs/testing.md, "讀取工作量".
const workMode = args.includes("--work");
const updateMode = args.includes("--update-baseline");
// --verify-cold (with --work) measures every case twice, once after `data_revision` is advanced and once from service
// instances made new, and fails where they differ: the value --work records is the cold one only if they are equal.
const verifyCold = args.includes("--verify-cold");
// --emit=<file> (with --work) writes what the run measured, `result` and (fixture) included, for work-stability.mjs.
const valueOf = (name) => args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const benchRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const baselinePath = resolve(
  valueOf("baseline") ?? join(benchRoot, "packages", "storage", "bench", "work-baseline.json"),
);
if (updateMode && !workMode) throw new Error("--update-baseline needs --work.");
// The write reads the history (R2b) after a run of minutes; a clone that cannot supply it is refused before the run.
const shallow = updateMode ? historyProblem(benchRoot) : undefined;
if (shallow) {
  console.error(`REFUSED ${shallow}`);
  process.exit(1);
}
if ((verifyCold || valueOf("emit")) && !workMode) throw new Error("--verify-cold and --emit need --work.");
// A pending mark holds until a release version (package.json), never a calendar date.
const clock = workClock(benchRoot);
// Seeded before the store loads, so ids are the same on every run (their random order and B-tree shape are kept), and
// the clock starts at the same instant, so reads relative to now see the same dates on any day.
let logicalClock;
if (workMode) {
  seedRandomUuids();
  logicalClock = pinClock(undefined, { logical: true });
}
const backupWorkerOnly = args.includes("--backup-worker-only");
const caseArgument = args.find((argument) => argument.startsWith("--case="));
const caseFilter = caseArgument?.slice("--case=".length);
const benchmarkCaseFilter =
  caseFilter === "finalize-related-reminder" ? "finalizeSession (related pending reminder)" : caseFilter;
const backupWorkerModeArgument = args.find((argument) => argument.startsWith("--backup-worker-mode="));
const backupWorkerMode = backupWorkerModeArgument?.slice("--backup-worker-mode=".length) ?? "worker";
if (!Number.isSafeInteger(sessionCount) || sessionCount < 1) {
  throw new Error("Session count must be a positive safe integer.");
}
if (backupWorkerMode !== "worker" && backupWorkerMode !== "sync") {
  throw new Error("Backup worker benchmark mode must be 'worker' or 'sync'.");
}
const repositoryRoot = resolve(
  process.env.WI_BACKUP_BENCH_BUILD_ROOT ?? fileURLToPath(new URL("../../..", import.meta.url)),
);
const [
  {
    agentContextFrameLength,
    agentSourceWeight,
    LATEST_SCHEMA_VERSION,
    toAgentReportContext,
    toSessionDigest,
    toSessionDigests,
    compareBackup,
    openDatabaseConnection,
    WorkIntelligenceStore,
  },
  recallEvaluation,
  mcpRuntime,
  {
    appliesToStrength,
    clearAppliesToCaches,
    compileAppliesTo,
    createAppliesToBudget,
    settleAppliesTo,
    setAppliesToBudgetProbe,
    storedAppliesTo,
  },
  { findKnowledgeCandidateOverlaps },
  { findKnowledgeToReview },
  { scanAppliesToBreadth },
  { findUnreportedKnowledge },
] = await Promise.all([
  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href),
  import(pathToFileURL(join(repositoryRoot, "apps", "mcp", "dist", "recall-evaluation.js")).href),
  import(pathToFileURL(join(repositoryRoot, "packages", "shared", "dist", "mcp-runtime.js")).href),
  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "applies-to-match.js")).href),
  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "knowledge-candidate-overlap.js")).href),
  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "knowledge-review-hint.js")).href),
  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "knowledge-breadth.js")).href),
  import(pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "unreported-knowledge.js")).href),
]);
// Before any store is opened: the cold check judges a connection new by the order of its first prepare (connectionMark).
// The probe comes from this checkout: WI_BACKUP_BENCH_BUILD_ROOT may point the store at another build (an older one has
// no VM steps), and the probe hooks node:sqlite for the whole process either way.
const { withProcessReadProbe, trackConnections, connectionMark } = await import(
  pathToFileURL(join(benchRoot, "packages", "storage", "dist", "query", "read-probe.js")).href
);
if (verifyCold) trackConnections();
const { AGENT_ANSWER_CHARACTERS, itemWeight, REPORT_LISTS } = await import(
  pathToFileURL(join(repositoryRoot, "packages", "core", "dist", "index.js")).href
);
const { SESSION_DIGESTS_PAGE_LIMIT } = await import(
  pathToFileURL(join(repositoryRoot, "packages", "schema", "dist", "index.js")).href
);
const { evaluateRecallQuestions, parseRecallEvaluationQuestions } = recallEvaluation;
const { getMcpRuntimeDirectory, getMcpRuntimeStatus, readMcpBuildIdentity, registerMcpProcess } = mcpRuntime;
const runs = 15;
// The fixture's project paths are part of the rows the work baseline measures (`bytes`) and of the appliesTo matching
// it counts (`appliesToUnits`), so the root has the same length whatever the temporary directory (lib/work-baseline.mjs,
// fixtureRoot; the scale bench uses the same root).
const { directory: fixtureDirectory, root } = fixtureRoot("wi-bench-");
const alphaRoot = join(root, "alpha");
const betaRoot = join(root, "beta");
mkdirSync(alphaRoot);
mkdirSync(betaRoot);

const cachePath = process.env.WI_BENCH_CACHE ? `${process.env.WI_BENCH_CACHE}.${sessionCount}.sqlite` : undefined;
const databasePath = join(root, "bench.sqlite");
const cached = cachePath !== undefined && existsSync(cachePath);
if (cached) {
  copyFileSync(cachePath, databasePath);
}
// Under --verify-cold every store a case reads from is behind a handle that can be replaced by a new instance on the same
// file; otherwise it is the store itself. An in-memory store has nothing to reopen and stays (the weighted-overlap cases).
const trackedStores = [];
// A database draws its identity from `randomblob`, which no seed reaches; the work bench sets it from the file's name, so
// the cursors and revisions the store hands out are the same on every run (lib/work-result.mjs, seedDatabaseId).
// Creating a database reads the clock once per migration (`applied_at`), which would move every instant seeded after it
// with each new migration. A creation therefore takes a constant number of reads, the count the ledger was recorded with.
// Opening an existing file applies no migration.
const CREATION_CLOCK_READS = 70;
const createStore = (path) => {
  const open = () => new WorkIntelligenceStore(path);
  const creates = path === ":memory:" || !existsSync(path);
  const created = logicalClock && creates ? logicalClock.within(CREATION_CLOCK_READS, open) : open();
  if (workMode && path !== ":memory:") seedDatabaseId(path, relative(root, path));
  return created;
};
const openStore = (path) => {
  const instance = { current: createStore(path) };
  if (!verifyCold || path === ":memory:") return instance.current;
  trackedStores.push({ path, instance });
  return new Proxy(
    {},
    {
      get: (_target, key) => {
        const value = instance.current[key];
        return typeof value === "function" ? value.bind(instance.current) : value;
      },
    },
  );
};
const renewStores = () => {
  for (const { path, instance } of trackedStores) {
    instance.current.close();
    instance.current = new WorkIntelligenceStore(path);
  }
};
const store = openStore(databasePath);
let closeBenchmarkApi = async () => {};
let benchmarkApiClosed = false;

const heavyApiClientScript = `
import { request } from "node:http";
import { performance } from "node:perf_hooks";
const [baseUrl, path, sessionCountArgument, healthArgument] = process.argv.slice(1);
const sessionCount = Number(sessionCountArgument);
const collectHealth = healthArgument === "health";
const bodyChunks = [];
for await (const chunk of process.stdin) bodyChunks.push(Buffer.from(chunk));
const body = Buffer.concat(bodyChunks);
const operationStarted = performance.now();
let operationEnded = operationStarted;
const operationPromise = new Promise((resolve, reject) => {
  const operation = request(new URL(path, baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(body.length) },
  }, (response) => {
    const chunks = [];
    response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    response.once("error", reject);
    response.once("end", () => {
      // The timed operation ends at the last byte of the response, what a client waits for. Buffer.concat,
      // toString, JSON.parse and the shape checks below are verification and stay outside the measurement.
      operationEnded = performance.now();
      const content = Buffer.concat(chunks);
      if ((response.statusCode ?? 500) < 200 || (response.statusCode ?? 500) >= 300) {
        reject(new Error("Heavy API request failed: " + response.statusCode + " " + content.toString("utf8")));
        return;
      }
      if (path === "/api/backups") {
        const result = JSON.parse(content.toString("utf8"));
        if (result.outcome !== "database_backups" || !result.created?.bytes) {
          reject(new Error("Expected a written backup."));
          return;
        }
      } else if (path === "/api/export" && body.toString("utf8").includes("projectIds")) {
        const result = JSON.parse(content.toString("utf8"));
        if (!Array.isArray(result.tables?.sessions) || result.tables.sessions.length < sessionCount) {
          reject(new Error("Expected every synthetic Session exported."));
          return;
        }
      } else if (path === "/api/import/preview") {
        const result = JSON.parse(content.toString("utf8"));
        if (result.outcome !== "project_data_import_preview" || (result.skipped?.sessions ?? 0) < sessionCount) {
          reject(new Error("Expected every synthetic Session previewed as already present."));
          return;
        }
      } else if (path === "/api/import") {
        const result = JSON.parse(content.toString("utf8"));
        if (
          result.outcome !== "project_data_imported" ||
          (result.skipped?.sessions ?? 0) < sessionCount ||
          result.changed !== false ||
          result.backupFileName !== undefined
        ) {
          // Since 1.6.30 an import that changes nothing writes no pre-import snapshot.
          reject(new Error("Expected every synthetic Session skipped, with no change and no pre-import backup."));
          return;
        }
      } else if (path === "/api/export" && content.byteLength === 0) {
        reject(new Error("Expected a written database export."));
        return;
      }
      resolve({ status: response.statusCode, bytes: content.byteLength });
    });
  });
  operation.once("error", (error) => {
    reject(error);
  });
  operation.end(body);
});
const healthSamples = [];
let operationComplete = false;
let healthMonitor = Promise.resolve();
if (collectHealth) {
  let nextProbeAt = performance.now();
  healthMonitor = (async () => {
    while (!operationComplete) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, nextProbeAt - performance.now())));
      if (operationComplete) break;
      const scheduledAt = nextProbeAt;
      const response = await fetch(new URL("/api/health", baseUrl));
      await response.arrayBuffer();
      if (!response.ok) throw new Error("Health request failed: " + response.status);
      healthSamples.push(performance.now() - scheduledAt);
      nextProbeAt = Math.max(scheduledAt + 10, performance.now() + 10);
    }
  })();
}
const [operationResult] = await Promise.allSettled([operationPromise]);
operationComplete = true;
const [healthResult] = await Promise.allSettled([healthMonitor]);
if (healthResult.status === "rejected") throw healthResult.reason;
if (operationResult.status === "rejected") throw operationResult.reason;
const operation = operationResult.value;
healthSamples.sort((left, right) => left - right);
const healthP90Ms = healthSamples[Math.ceil(healthSamples.length * 0.9) - 1] ?? 0;
const healthMaxMs = healthSamples.at(-1) ?? 0;
process.stdout.write(JSON.stringify({
  ...(collectHealth ? { healthP90Ms, healthMaxMs, healthProbeCount: healthSamples.length } : {}),
  // operationMs is the gated metric (last byte); verifiedOperationMs also includes the client's own concat, toString,
  // JSON.parse and shape checks, which is what the gate measured before 1.6.45. Both are reported.
  operationMs: operationEnded - operationStarted,
  verifiedOperationMs: performance.now() - operationStarted,
  ...operation,
}));
`;

/** The first page of each list of the year's report; with a filter, of the one it is for. */
function reportListPages(store, filter) {
  return (filter.evidenceQuery ? ["evidence"] : REPORT_LISTS).map((list) => {
    const page = store.getReportList(list, { period: "year", date: "2026-03-11", ...filter });
    if (page.outcome !== "report_list") throw new Error(`The report list ${list} was refused: ${page.outcome}.`);
    return page;
  });
}

function runHeavyApiClient(baseUrl, path, body, targetSessionCount, probeHealth = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        heavyApiClientScript,
        baseUrl,
        path,
        String(targetSessionCount),
        probeHealth ? "health" : "operation",
      ],
      {
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.once("error", reject);
    child.once("close", (code) => {
      const output = Buffer.concat(stdout).toString("utf8");
      if (code !== 0) {
        reject(new Error(`Heavy API client failed (${code}): ${Buffer.concat(stderr).toString("utf8")}`));
        return;
      }
      try {
        resolve(JSON.parse(output));
      } catch (error) {
        reject(new Error(`Heavy API client returned invalid output: ${output}`, { cause: error }));
      }
    });
    child.stdin.once("error", (/** @type {NodeJS.ErrnoException} */ error) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin.end(body);
  });
}

async function measureProcessResources(run) {
  const eventLoop = monitorEventLoopDelay({ resolution: 10 });
  const rssBefore = process.memoryUsage.rss();
  let rssPeak = rssBefore;
  const rssTimer = setInterval(() => {
    rssPeak = Math.max(rssPeak, process.memoryUsage.rss());
  }, 10);
  eventLoop.enable();
  let value;
  try {
    value = await run();
  } finally {
    clearInterval(rssTimer);
    eventLoop.disable();
  }
  const rssAfter = process.memoryUsage.rss();
  rssPeak = Math.max(rssPeak, rssAfter);
  const toMs = (nanoseconds) => (Number.isFinite(nanoseconds) ? Number((nanoseconds / 1e6).toFixed(2)) : 0);
  const toMb = (bytes) => Number((bytes / 1024 / 1024).toFixed(1));
  return {
    value,
    eventLoopP90Ms: toMs(eventLoop.percentile(90)),
    eventLoopMaxMs: toMs(eventLoop.max),
    rssBeforeMb: toMb(rssBefore),
    rssPeakMb: toMb(rssPeak),
    rssAfterMb: toMb(rssAfter),
  };
}

function observeWriteTransactionDurations(targetStore) {
  const database = targetStore.db;
  const originalExec = database.exec;
  const samples = [];
  let transactionStartedAt;
  database.exec = function (statement) {
    const normalized = statement.trim().toUpperCase();
    const result = originalExec.call(database, statement);
    if (normalized === "BEGIN IMMEDIATE") transactionStartedAt = performance.now();
    if (normalized === "COMMIT" && transactionStartedAt !== undefined) {
      samples.push(performance.now() - transactionStartedAt);
      transactionStartedAt = undefined;
    }
    if (normalized === "ROLLBACK") transactionStartedAt = undefined;
    return result;
  };
  return {
    samples,
    restore() {
      database.exec = originalExec;
    },
  };
}

function seed() {
  const roots = [alphaRoot, betaRoot];
  for (const [index, projectRoot] of roots.entries()) {
    const project = store.addProject(index === 0 ? "alpha" : "beta", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
  }

  const start = Date.parse("2025-10-01T00:00:00.000Z");
  const span = 365 * 24 * 3600 * 1000;
  const started = performance.now();
  for (let index = 0; index < sessionCount; index += 1) {
    const completedAt = new Date(start + Math.floor((span * index) / sessionCount)).toISOString();
    store.finalizeSession({
      projectRoot: roots[index % 2],
      idempotencyKey: `bench-${index}`,
      title: `Session ${index} ${index % 7 === 0 ? "graph renderer" : "report pipeline"}`,
      summary:
        index === 0
          ? `Completed synthetic task ${index} for benchmark coverage. 路由效能詞彙供 recall 基準使用。`
          : `Completed synthetic task ${index} for benchmark coverage.`,
      completedAt,
      workSummary: {
        outcomes: [`Outcome ${index}`],
        scope: [`src/module-${index % 40}.ts`],
        decisions: index % 10 === 0 ? [{ text: `Synthetic Agent decision ${index}`, origin: "agent_autonomous" }] : [],
        verification: ["pnpm test passed"],
        nextSteps: [],
      },
      changedFiles: [`src/module-${index % 40}.ts`, `src/feature-${index % 90}/index.ts`],
      verification: { status: index % 5 === 0 ? "not_run" : "passed", summary: "synthetic" },
      events: [
        { type: "execution", summary: `Implemented step ${index}`, occurredAt: completedAt },
        {
          type: index % 3 === 0 ? "closing" : "verification",
          summary: `Verified step ${index}`,
          occurredAt: completedAt,
        },
      ],
    });
  }
  console.log(`seeded ${sessionCount} sessions in ${(performance.now() - started).toFixed(0)} ms`);
}

function seedStaleKnowledge(targetStore, project) {
  for (let index = 0; index < 20; index += 1) {
    targetStore.recordKnowledge(
      {
        projectRoot: alphaRoot,
        idempotencyKey: `bench-knowledge-${index}`,
        kind: "gotcha",
        title: `Synthetic knowledge ${index}`,
        body: "Synthetic knowledge body used to measure the staleness check.",
        appliesTo: [`src/module-${index}.ts`, "src/feature-*/index.ts"],
      },
      "agent",
    );
  }
  const database = new DatabaseSync(databasePath);
  try {
    database
      .prepare("UPDATE knowledge SET created_at = ?, last_confirmed_at = NULL WHERE project_id = ?")
      .run("2025-09-01T00:00:00.000Z", project.id);
  } finally {
    database.close();
  }
}

function seedKnowledgePages(targetStore, project) {
  const [source] = targetStore.listSessionsPage({ projectId: project.id, page: 1, pageSize: 1 }).items;
  for (const slug of ["architecture", "in-progress", "pitfalls"]) {
    targetStore.requestKnowledgePageUpdate({ projectRoot: alphaRoot, slug });
    const saved = targetStore.saveKnowledgePage({
      projectRoot: alphaRoot,
      slug,
      idempotencyKey: `bench-page-${slug}`,
      sections: Array.from({ length: 6 }, (_, index) => ({
        heading: `Synthetic section ${index}`,
        content: "Synthetic page content used to measure the bounded context digest. ".repeat(8),
        sourceSessionIds: [source.id],
      })),
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Could not seed page ${slug}: ${saved.outcome}`);
  }
  const database = new DatabaseSync(databasePath);
  try {
    for (const { id } of database.prepare("SELECT id FROM knowledge_pages WHERE project_id = ?").all(project.id)) {
      pageReadAtSave(databasePath, String(id));
    }
    // Every section cites this Session, so naming it in each section's marks leaves every section to check, without
    // writing a row of the shared seed.
    database
      .prepare(
        `UPDATE knowledge_pages SET source_marks_json =
           (SELECT json_group_array(json_object('k', json_extract(value, '$.k'), 'stale', json_array(?)))
            FROM json_each(source_marks_json))
         WHERE project_id = ?`,
      )
      .run(source.id, project.id);
  } finally {
    database.close();
  }
}

/**
 * A page whose review cursor sits on the 30th newest Session of its project: the review read must find the Sessions
 * after it from that bound, not walk the project from its oldest Session (docs/architecture.md, "資料庫沒有規劃器統計").
 * The page is reviewed through the current data revision, so the late-Session check reads only what the cases after
 * it write, and the case measures the cursor read.
 */
function seedRecentCoveragePage(targetStore, project, projectRoot) {
  const [source] = targetStore.listSessionsPage({ projectId: project.id, page: 1, pageSize: 1 }).items;
  targetStore.requestKnowledgePageUpdate({ projectRoot, slug: "pitfalls" });
  const saved = targetStore.saveKnowledgePage({
    projectRoot,
    slug: "pitfalls",
    idempotencyKey: "bench-page-beta-pitfalls",
    sections: [
      {
        heading: "Synthetic section",
        content: "Synthetic page reviewed up to its newest Sessions.",
        sourceSessionIds: [source.id],
      },
    ],
  });
  if (saved.outcome !== "knowledge_page_saved")
    throw new Error(`Could not seed the beta pitfalls page: ${saved.outcome}`);
  const database = new DatabaseSync(databasePath);
  try {
    pageReadAtSave(databasePath, saved.page.id);
    const cursor = database
      .prepare(
        `SELECT id, completed_at FROM sessions WHERE project_id = ? AND voided_at IS NULL
         ORDER BY completed_at DESC, id DESC LIMIT 1 OFFSET 29`,
      )
      .get(project.id);
    if (!cursor) throw new Error("The fixture has fewer than 30 Sessions to cover the Knowledge page through.");
    database
      .prepare(
        `UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ?,
           reviewed_through_revision = (SELECT data_revision FROM change_revisions WHERE singleton = 1)
         WHERE project_id = ? AND slug = 'pitfalls'`,
      )
      .run(cursor.completed_at, cursor.id, project.id);
  } finally {
    database.close();
  }
}

function seedOutstandingItems(targetStore, projectIds) {
  const candidateByProject = new Map();
  const database = new DatabaseSync(targetStore.databasePath);
  try {
    const sessions = database
      .prepare("SELECT id, project_id, created_at FROM sessions WHERE project_id IN (?, ?) ORDER BY id")
      .all(...projectIds);
    const insertItem = database.prepare(
      `INSERT OR IGNORE INTO outstanding_items
       (id, source_session_id, project_id, position, text, status, created_at, updated_at, retired_at)
       VALUES (?, ?, ?, (SELECT COALESCE(MAX(position) + 1, 0) FROM outstanding_items WHERE source_session_id = ?),
         ?, 'pending', ?, ?, ?)`,
    );
    const insertEvent = database.prepare(
      `INSERT OR IGNORE INTO outstanding_item_events
       (id, item_id, project_id, from_status, to_status, source, actor_session_id, created_at)
       VALUES (?, ?, ?, NULL, 'pending', 'migration', NULL, ?)`,
    );
    sessions.forEach((session, index) => {
      if (index % 5 !== 0) return;
      const id = `benchmark-outstanding-${index}`;
      const createdAt = String(session.created_at);
      const term = `candidatekey${index}x`;
      // The Session's list does not hold these words, so the row stands behind it.
      const text = `Synthetic pending ${term}`;
      insertItem.run(id, session.id, session.project_id, session.id, text, createdAt, createdAt, createdAt);
      insertEvent.run(`benchmark-outstanding-event-${index}`, id, session.project_id, createdAt);
      if (!candidateByProject.has(session.project_id)) candidateByProject.set(session.project_id, { id, term });
    });
  } finally {
    database.close();
  }
  return candidateByProject;
}

function seedOutstandingCleanupReview(targetStore, project, keptItemId) {
  const database = new DatabaseSync(targetStore.databasePath);
  try {
    const insertRequest = database.prepare(
      `INSERT INTO outstanding_cleanup_requests
       (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
       VALUES (?, ?, ?, 'completed', ?, ?, 0)`,
    );
    for (let index = 0; index < 100; index += 1) {
      const at = new Date(Date.UTC(2025, 0, 1, 0, 0, index)).toISOString();
      insertRequest.run(
        `benchmark-cleanup-history-${index}`,
        project.id,
        `benchmark-cleanup-history-key-${index}`,
        at,
        at,
      );
    }
  } finally {
    database.close();
  }

  const laterEvidence = targetStore.finalizeSession({
    projectRoot: project.rootPath,
    idempotencyKey: "benchmark-cleanup-later-evidence",
    title: "Synthetic later cleanup evidence",
    summary: "A finalized same-project Session used by the synthetic cleanup benchmark.",
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [],
      verification: ["Synthetic benchmark evidence."],
      nextSteps: [],
    },
    changedFiles: [],
    verification: { status: "passed", summary: "Synthetic benchmark evidence." },
  });
  if (laterEvidence.outcome !== "finalized") {
    throw new Error(`Could not finalize cleanup benchmark evidence: ${laterEvidence.outcome}`);
  }

  const created = targetStore.createOutstandingCleanupRequest({
    projectId: project.id,
    idempotencyKey: "benchmark-outstanding-cleanup-request",
  });
  if (created.outcome !== "outstanding_cleanup_request_created") {
    throw new Error(`Could not create cleanup benchmark request: ${created.outcome}`);
  }
  const pending = targetStore.listOutstandingItems({
    projectId: project.id,
    status: "pending",
    page: 1,
    pageSize: 100,
  });
  if (pending.outcome !== "outstanding_items" || pending.items.length === 0) {
    throw new Error("The cleanup benchmark needs at least one synthetic pending item.");
  }
  // Submitting closes each proposed item, so the finalize reminder candidate must stay out of it.
  const proposed = pending.items.filter((item) => item.id !== keptItemId);
  const submitted = targetStore.submitOutstandingCleanupProposals({
    requestId: created.request.id,
    idempotencyKey: "benchmark-outstanding-cleanup-submission",
    examinedItemIds: proposed.map((item) => item.id),
    proposals: proposed.map((item) => ({
      itemId: item.id,
      status: "completed",
      reason: "Synthetic benchmark proposal with same-project later evidence.",
      evidenceSessionIds: [laterEvidence.session.id],
    })),
  });
  if (submitted.outcome !== "outstanding_cleanup_proposals_submitted") {
    throw new Error(`Could not seed cleanup benchmark proposals: ${submitted.outcome}`);
  }
  return created.request.id;
}

function seedStoredTextWorstCases(baseRoot) {
  const worstRoot = join(baseRoot, "worst-text");
  const listRoot = join(baseRoot, "worst-list");
  mkdirSync(worstRoot, { recursive: true });
  mkdirSync(listRoot, { recursive: true });
  const path = join(baseRoot, "worst-text.sqlite");
  const worstStore = createStore(path);
  const project = worstStore.addProject("worst-text", worstRoot);
  worstStore.updateProject(project.id, { status: "tracked" });
  worstStore.updateProject(worstStore.addProject("worst-list", listRoot).id, { status: "tracked" });
  const record = (key, appliesTo, kind = "gotcha", projectRoot = worstRoot) => {
    const recorded = worstStore.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: key,
        kind,
        title: `Synthetic worst-case rule ${key}`,
        body: "Synthetic body.",
        appliesTo,
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(`Could not seed ${key}`);
    return recorded.knowledge.id;
  };
  const finalize = (key, changedFiles, completedAt) => {
    const result = worstStore.finalizeSession({
      projectRoot: worstRoot,
      idempotencyKey: key,
      title: `Synthetic worst-case Session ${key}`,
      summary: "Synthetic.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles,
      verification: { status: "passed" },
      completedAt,
    });
    if (result.outcome !== "finalized") throw new Error(`Could not seed ${key}`);
    return result.session;
  };
  record("list-0", [], "gotcha", listRoot);
  for (let index = 0; index < 200; index += 1) record(`review-${index}`, ["src/shared/lease.ts"]);
  record("stale", ["src/stale/target.ts"], "decision");
  finalize("touch", ["src/shared/lease.ts"], "2026-01-02T00:00:00.000Z");
  finalize("template", ["src/x.ts"], "2026-01-03T00:00:00.000Z");
  worstStore.close();
  const database = new DatabaseSync(path);
  try {
    database
      .prepare("UPDATE knowledge SET created_at = ?, updated_at = ?")
      .run("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
    const appliesTo = JSON.stringify(
      Array.from({ length: 30 }, (_, entry) =>
        entry === 29 ? `${"a".repeat(992)}bbbbbbbb` : `${entry}${"a".repeat(999)}`,
      ),
    );
    database.prepare("UPDATE knowledge SET applies_to_json = ? WHERE idempotency_key = 'list-0'").run(appliesTo);
    const copyRows = (table, key, count, change) => {
      const row = templateRow(database, `SELECT * FROM ${table} WHERE idempotency_key = ?`, key);
      const columns = Object.keys(row);
      const insert = database.prepare(
        `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      );
      database.exec("BEGIN");
      for (let index = 0; index < count; index += 1) {
        const copy = { ...row, ...change(index) };
        insert.run(...columns.map((column) => copy[column]));
      }
      database.exec("COMMIT");
    };
    copyRows("knowledge", "list-0", 199, (index) => ({
      id: `list-${index + 1}`,
      idempotency_key: `list-${index + 1}`,
    }));
    copyRows("sessions", "template", 5_000, (index) => ({
      id: `later-${index}`,
      idempotency_key: `later-${index}`,
      completed_at: new Date(Date.parse("2026-01-04T00:00:00.000Z") + index * 1_000).toISOString(),
      changed_files_json: JSON.stringify(
        Array.from({ length: 20 }, (_, file) => `src/other/${index}/${file}/${"z".repeat(80)}.ts`),
      ),
    }));
  } finally {
    database.close();
  }
  const reopened = openStore(path);
  const focus = (() => {
    const session = reopened.finalizeSession({
      projectRoot: worstRoot,
      idempotencyKey: "focus",
      title: "Synthetic focus",
      summary: "Synthetic.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/shared/lease.ts"],
      verification: { status: "passed" },
      completedAt: "2026-06-01T00:00:00.000Z",
    });
    if (session.outcome !== "finalized") throw new Error("Could not seed the focus Session.");
    return {
      projectId: project.id,
      sessionId: session.session.id,
      completedAt: session.session.completedAt,
      changedFiles: ["src/shared/lease.ts"],
      project: { name: "worst-text", rootPath: worstRoot },
    };
  })();
  reopened.recordKnowledge(
    {
      projectRoot: worstRoot,
      idempotencyKey: "recent-wide",
      kind: "gotcha",
      title: "Synthetic recent wide knowledge",
      body: "Synthetic recent knowledge body.",
      appliesTo: ["src/other/**"],
    },
    "agent",
  );
  const recentDatabase = new DatabaseSync(path);
  try {
    recentDatabase
      .prepare("UPDATE knowledge SET created_at = ?, last_confirmed_at = NULL WHERE title = ?")
      .run("2026-06-02T00:00:00.000Z", "Synthetic recent wide knowledge");
  } finally {
    recentDatabase.close();
  }
  reopened.finalizeSession({
    projectRoot: worstRoot,
    idempotencyKey: "recent-later",
    title: "Synthetic recent later",
    summary: "Synthetic.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/other/recent.ts"],
    verification: { status: "passed" },
    completedAt: "2026-06-03T00:00:00.000Z",
  });
  const nearMiss = Array.from({ length: 8 }, (_, index) => `${"a".repeat(199 - index)}${"b".repeat(index + 1)}`).join(
    " ",
  );
  return { store: reopened, path, root: worstRoot, listRoot, focus, nearMiss };
}

function seedUnreportedKnowledgeReads(databasePath, projectId) {
  const database = new DatabaseSync(databasePath);
  try {
    const knowledgeIds = database
      .prepare("SELECT id FROM knowledge WHERE project_id = ? ORDER BY id")
      .all(projectId)
      .map((row) => row.id);
    const tools = ["work_get_context", "work_recall", "work_search", "work_search_knowledge"];
    const startedAt = "2026-07-01T00:00:00.000Z";
    database.exec("BEGIN");
    const insertRead = database.prepare(
      `INSERT INTO agent_read_audit (id, created_at, tool, agent_client, project_id, outcome, returned_count,
         session_ids_json, knowledge_ids_json, omitted_session_count, omitted_knowledge_count)
       VALUES (?, ?, ?, 'bench-agent', ?, 'ok', 50, '[]', '[]', 0, 0)`,
    );
    const insertRecord = database.prepare(
      "INSERT INTO agent_read_audit_records (audit_id, record_type, record_id) VALUES (?, 'knowledge', ?)",
    );
    for (let read = 0; read < 5_000; read += 1) {
      const auditId = `bench-unreported-read-${read}`;
      insertRead.run(auditId, new Date(Date.parse(startedAt) + read * 1_000).toISOString(), tools[read % 4], projectId);
      for (let offset = 0; offset < 50; offset += 1) {
        insertRecord.run(auditId, knowledgeIds[(read + offset * 4) % knowledgeIds.length]);
      }
    }
    database.exec("COMMIT");
    return {
      projectId,
      sessionId: "bench-unreported-session",
      agentClient: "bench-agent",
      startedAt,
      completedAt: "2026-07-02T00:00:00.000Z",
      excludedIds: [],
      knowledgeCount: knowledgeIds.length,
    };
  } finally {
    database.close();
  }
}

function seedDistinctPathStaleness(baseRoot) {
  const distinctRoot = join(baseRoot, "distinct-paths");
  const starRoot = join(baseRoot, "star-glob");
  mkdirSync(distinctRoot, { recursive: true });
  mkdirSync(starRoot, { recursive: true });
  const path = join(baseRoot, "distinct-paths.sqlite");
  const seedStore = createStore(path);
  const projects = [distinctRoot, starRoot].map((projectRoot, index) => {
    const project = seedStore.addProject(index === 0 ? "distinct-paths" : "star-glob", projectRoot);
    seedStore.updateProject(project.id, { status: "tracked" });
    return project;
  });
  const record = (projectRoot, key, appliesTo) => {
    const recorded = seedStore.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: key,
        kind: "gotcha",
        title: `Synthetic staleness rule ${key}`,
        body: "Synthetic body.",
        appliesTo,
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(`Could not seed ${key}`);
  };
  for (let index = 0; index < 200; index += 1) {
    record(distinctRoot, `distinct-${index}`, [
      `src/m${index}/*.ts`,
      index % 3 === 0 ? `src/d${index * 7}/*.ts` : `docs/g${index}/*.md`,
      `src/zz${index}.ts`,
      `packages/p${index}/index.ts`,
      index % 5 === 0 ? `src/d${index * 3}` : `lib/q${index}`,
    ]);
  }
  for (let index = 0; index < 20; index += 1) record(starRoot, `star-${index}`, ["*a".repeat(15)]);
  for (const [index, projectRoot] of [distinctRoot, starRoot].entries()) {
    const template = seedStore.finalizeSession({
      projectRoot,
      idempotencyKey: `template-${index}`,
      title: "Synthetic template",
      summary: "Synthetic.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/x.ts"],
      verification: { status: "passed" },
      completedAt: "2026-01-02T00:00:00.000Z",
    });
    if (template.outcome !== "finalized") throw new Error("Could not seed the staleness template.");
  }
  seedStore.close();
  const database = new DatabaseSync(path);
  try {
    database
      .prepare("UPDATE knowledge SET created_at = ?, updated_at = ?")
      .run("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
    const copies = [
      [
        "template-0",
        projects[0].id,
        2_000,
        (session) => Array.from({ length: 50 }, (_, file) => `src/d${session}/${"f".repeat(85)}${file}.ts`),
      ],
      [
        "template-1",
        projects[1].id,
        10,
        (session) => Array.from({ length: 200 }, (_, file) => `${session}-${file}-${"a".repeat(990)}`),
      ],
    ];
    database.exec("BEGIN");
    for (const [key, projectId, count, files] of copies) {
      const row = templateRow(database, "SELECT * FROM sessions WHERE idempotency_key = ?", key);
      const columns = Object.keys(row);
      const insert = database.prepare(
        `INSERT INTO sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      );
      for (let index = 0; index < count; index += 1) {
        const copy = {
          ...row,
          id: `${key}-${index}`,
          idempotency_key: `${key}-${index}`,
          project_id: projectId,
          completed_at: new Date(Date.parse("2026-02-01T00:00:00.000Z") + index * 1_000).toISOString(),
          changed_files_json: JSON.stringify(files(index)),
        };
        insert.run(...columns.map((column) => copy[column]));
      }
    }
    database.exec("COMMIT");
  } finally {
    database.close();
  }
  return { store: openStore(path), distinctRoot, starRoot };
}

/**
 * Two tracked projects for the graph's scope costs (graph red team round 3, H1): a small one (one Session, 10
 * Knowledge items) beside a large one (10,000 Sessions, 30,000 Knowledge items on them). A page of one project must
 * cost what that project's own rows cost, whatever the other project holds, in either statistics state.
 */
function seedGraphNeighbours(baseRoot) {
  const path = join(baseRoot, "graph-neighbours.sqlite");
  const seedStore = createStore(path);
  const [small, large] = ["graph-small", "graph-large"].map((name) => {
    const projectRoot = join(baseRoot, name);
    mkdirSync(projectRoot, { recursive: true });
    const project = seedStore.addProject(name, projectRoot);
    seedStore.updateProject(project.id, { status: "tracked" });
    const finalized = seedStore.finalizeSession({
      projectRoot,
      idempotencyKey: `${name}-template`,
      title: `Synthetic ${name} Session`,
      summary: "Synthetic.",
      changedFiles: ["src/x.ts"],
      completedAt: "2026-01-02T00:00:00.000Z",
    });
    if (finalized.outcome !== "finalized") throw new Error(`Could not seed the ${name} Session.`);
    const recorded = seedStore.recordKnowledge(
      {
        projectRoot,
        sessionId: finalized.session.id,
        idempotencyKey: `${name}-knowledge`,
        kind: "gotcha",
        title: `Synthetic ${name} rule`,
        body: "Synthetic body.",
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(`Could not seed the ${name} Knowledge.`);
    return { id: project.id, sessionId: finalized.session.id };
  });
  seedStore.close();
  const database = new DatabaseSync(path);
  try {
    const knowledgeOf = (project) =>
      copier(database, "knowledge", templateRow(database, "SELECT * FROM knowledge WHERE project_id = ?", project.id));
    const addSession = copier(
      database,
      "sessions",
      templateRow(database, "SELECT * FROM sessions WHERE id = ?", large.sessionId),
    );
    const [addSmall, addLarge] = [small, large].map(knowledgeOf);
    const at = (base, index) => new Date(Date.parse(base) + index * 1_000).toISOString();
    database.exec("BEGIN");
    for (let index = 0; index < 9; index += 1)
      addSmall({
        id: `gs-k-${index}`,
        idempotency_key: `gs-k-${index}`,
        updated_at: at("2026-01-03T00:00:00.000Z", index),
      });
    for (let session = 0; session < 10_000; session += 1) {
      const id = `gl-s-${session}`;
      const completedAt = at("2026-02-01T00:00:00.000Z", session);
      addSession({ id, idempotency_key: id, completed_at: completedAt });
      for (let item = 0; item < 3; item += 1) {
        const key = `gl-k-${session}-${item}`;
        addLarge({ id: key, idempotency_key: key, session_id: id, updated_at: completedAt });
      }
    }
    database.exec("COMMIT");
  } finally {
    database.close();
  }
  const graphStore = openStore(path);
  return { store: graphStore, small };
}

/**
 * Two hundred tracked projects, one of them with one Session and its Knowledge item, and 600 Knowledge items across
 * them that cite no Session (graph red team round 4, M1, after migration 61 removed the step for Knowledge citing
 * another project's Session). The walk's tail merges one statement per tracked project: a page must grow with the
 * project count, never with its square, and read each project's index from the cursor on.
 */
function seedGraphManyProjects(baseRoot) {
  const path = join(baseRoot, "graph-many-projects.sqlite");
  const seedStore = createStore(path);
  const projects = Array.from({ length: 200 }, (_, index) => {
    const projectRoot = join(baseRoot, `graph-many-${index}`);
    mkdirSync(projectRoot, { recursive: true });
    return { project: seedStore.addProject(`graph-many-${index}`, projectRoot), projectRoot };
  });
  for (const { project } of projects) seedStore.updateProject(project.id, { status: "tracked" });
  const [first] = projects;
  const finalized = seedStore.finalizeSession({
    projectRoot: first.projectRoot,
    idempotencyKey: "graph-many-template",
    title: "Synthetic many-projects Session",
    summary: "Synthetic.",
    changedFiles: ["src/x.ts"],
    completedAt: "2026-01-02T00:00:00.000Z",
  });
  if (finalized.outcome !== "finalized") throw new Error("Could not seed the many-projects Session.");
  const recorded = seedStore.recordKnowledge(
    {
      projectRoot: first.projectRoot,
      sessionId: finalized.session.id,
      idempotencyKey: "graph-many-knowledge",
      kind: "gotcha",
      title: "Synthetic many-projects rule",
      body: "Synthetic body.",
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Could not seed the many-projects Knowledge.");
  seedStore.close();
  const database = new DatabaseSync(path);
  try {
    const addKnowledge = copier(
      database,
      "knowledge",
      templateRow(database, "SELECT * FROM knowledge WHERE id = ?", recorded.knowledge.id),
    );
    const at = (base, index) => new Date(Date.parse(base) + index * 1_000).toISOString();
    database.exec("BEGIN");
    for (let index = 0; index < 600; index += 1) {
      const key = `gm-u-${index}`;
      addKnowledge({
        id: key,
        idempotency_key: key,
        project_id: projects[index % projects.length].project.id,
        session_id: null,
        updated_at: at("2026-02-01T00:00:00.000Z", index),
      });
    }
    database.exec("COMMIT");
  } finally {
    database.close();
  }
  const graphStore = openStore(path);
  const firstPage = graphStore.getGraph({ pageSize: 500 });
  if (firstPage.outcome !== "graph" || !firstPage.nextCursor || firstPage.pageInfo.phase !== "project_knowledge")
    throw new Error("The many-projects first graph page must end inside the Knowledge that cites no Session.");
  return { store: graphStore, cursor: firstPage.nextCursor };
}

function seedAttentionKnowledge(baseRoot) {
  const attentionRoot = join(baseRoot, "attention-knowledge");
  mkdirSync(attentionRoot, { recursive: true });
  const path = join(baseRoot, "attention-knowledge.sqlite");
  const seedStore = createStore(path);
  const project = seedStore.addProject("attention-knowledge", attentionRoot);
  seedStore.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < 600; index += 1) {
    const recorded = seedStore.recordKnowledge(
      {
        projectRoot: attentionRoot,
        idempotencyKey: `attention-${index}`,
        kind: "gotcha",
        title: `Synthetic attention rule ${index}`,
        body: "Synthetic body.",
        appliesTo: [`src/area-${index}/*.ts`, `docs/area-${index}.md`],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(`Could not seed attention rule ${index}`);
  }
  const template = seedStore.finalizeSession({
    projectRoot: attentionRoot,
    idempotencyKey: "attention-template",
    title: "Synthetic template",
    summary: "Synthetic.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/x.ts"],
    verification: { status: "passed" },
    completedAt: "2026-01-02T00:00:00.000Z",
  });
  if (template.outcome !== "finalized") throw new Error("Could not seed the attention template.");
  seedStore.close();
  const database = new DatabaseSync(path);
  try {
    database
      .prepare("UPDATE knowledge SET created_at = ?, updated_at = ?")
      .run("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
    const row = templateRow(database, "SELECT * FROM sessions WHERE idempotency_key = 'attention-template'");
    const columns = Object.keys(row);
    const insert = database.prepare(
      `INSERT INTO sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    );
    database.exec("BEGIN");
    for (let index = 0; index < 5_000; index += 1) {
      const copy = {
        ...row,
        id: `attention-session-${index}`,
        idempotency_key: `attention-session-${index}`,
        project_id: project.id,
        completed_at: new Date(Date.parse("2026-02-01T00:00:00.000Z") + index * 1_000).toISOString(),
        changed_files_json: JSON.stringify(
          Array.from({ length: 12 }, (_, file) => `src/area-${(index * 7 + file * 61) % 900}/file-${file}.ts`),
        ),
      };
      insert.run(...columns.map((column) => copy[column]));
    }
    database.exec("COMMIT");
  } finally {
    database.close();
  }
  return { store: openStore(path), path, projectId: project.id };
}

/**
 * The first page of `work_list_sessions` across projects, with the budget the MCP passes for it: the limit L, a Session
 * weighed as its digest without open items (`itemWeight`), `exact` with the page's open items read once; frame 0 (the
 * MCP's is its answer's envelope, about 240 characters). This case pins four numbers of one input; that exact weights cut
 * a page is held by tests/storage/session-list-names.test.ts. Its weight holds the project's name, so each project of the
 * rows weighed is read once (#659 U1).
 */
function listSessionsAgentBudgetPage(targetStore) {
  let openItemRows = 0;
  const result = targetStore.listSessionsForAgent({
    limit: SESSION_DIGESTS_PAGE_LIMIT,
    budget: {
      capacity: AGENT_ANSWER_CHARACTERS,
      frame: () => 0,
      weigh: (session) => itemWeight(toSessionDigest(session, [])),
      exact: (sessions) => {
        const pending = targetStore.pendingOutstandingItemsForSessions(sessions.map(({ id }) => id));
        openItemRows = pending.length;
        return toSessionDigests(sessions, pending).map((digest) => itemWeight(digest));
      },
    },
  });
  // The case measures what it says: the budget cut the page, its Sessions have open items, and two projects are on it.
  if (result.outcome !== "sessions" || result.completeness.reason !== "response_budget")
    throw new Error("The Agent budget page was not cut by the answer's size.");
  if (openItemRows === 0) throw new Error("The Agent budget page read no open item.");
  if (new Set(result.items.map((session) => session.projectId)).size < 2)
    throw new Error("The Agent budget page holds one project, so it shows no name statement for each.");
  return result;
}

function listSessionDigestPage(targetStore, projectId) {
  const result = targetStore.listSessionsPage({ projectId, trackedOnly: true, page: 1, pageSize: 100 });
  const pendingItems = targetStore.pendingOutstandingItemsForSessions(result.items.map(({ id }) => id));
  return { ...result, items: toSessionDigests(result.items, pendingItems) };
}

try {
  if (!cached) {
    seed();
    if (cachePath) {
      store.close();
      copyFileSync(databasePath, cachePath);
    }
  }
  const mcpRuntimeRoot = join(root, "synthetic-runtime");
  mkdirSync(mcpRuntimeRoot);
  copyFileSync(join(repositoryRoot, "package.json"), join(mcpRuntimeRoot, "package.json"));
  for (const directory of [
    "apps/mcp/dist",
    "packages/core/dist",
    "packages/project-policy/dist",
    "packages/schema/dist",
    "packages/shared/dist",
    "packages/storage/dist",
  ]) {
    cpSync(join(repositoryRoot, directory), join(mcpRuntimeRoot, directory), { recursive: true });
  }
  const runtimeBuild = readMcpBuildIdentity(mcpRuntimeRoot);
  const runtimeDirectory = getMcpRuntimeDirectory(mcpRuntimeRoot);
  mkdirSync(runtimeDirectory, { recursive: true });
  const seedExpiredLeases = () => {
    rmSync(runtimeDirectory, { recursive: true, force: true });
    mkdirSync(runtimeDirectory, { recursive: true });
    const old = new Date(Date.now() - 120_000);
    for (let index = 0; index < 286; index += 1) {
      const instanceId = randomUUID();
      const path = join(runtimeDirectory, `${instanceId}.${index % 2 === 0 ? "json" : "tmp"}`);
      writeFileSync(path, JSON.stringify({ instanceId, heartbeatAt: old.toISOString(), buildId: "synthetic" }));
      utimesSync(path, old, old);
    }
  };
  const benchStore = cachePath && !cached ? openStore(databasePath) : store;
  if (cached) {
    const projects = benchStore.listProjects();
    for (const [name, projectRoot] of [
      ["alpha", alphaRoot],
      ["beta", betaRoot],
    ]) {
      const project = projects.find((entry) => entry.name === name);
      if (!project) throw new Error(`Synthetic cache is missing project ${name}.`);
      benchStore.updateProjectLocation(project.id, projectRoot, true);
    }
  }
  const alpha = benchStore.listProjects().find((project) => project.name === "alpha");
  const beta = benchStore.listProjects().find((project) => project.name === "beta");
  let maintenanceFinalizeIndex = 0;
  const finalizeWithKnowledgePageMaintenance = () => {
    const index = ++maintenanceFinalizeIndex;
    const result = benchStore.finalizeSession({
      projectRoot: alphaRoot,
      idempotencyKey: `bench-page-maintenance-${index}`,
      title: `Synthetic maintenance Session ${index}`,
      summary: "Synthetic Session used to measure the knowledge-page maintenance reminder.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") {
      throw new Error(`Could not finalize the maintenance benchmark Session: ${result.outcome}`);
    }
    return result;
  };
  /** Twenty changed files: those of the seeded modules and `lastFile`. */
  const finalizeModuleRefactor = (lastFile) => {
    const index = ++maintenanceFinalizeIndex;
    const changedFiles = [
      ...Array.from({ length: 9 }, (_, fileIndex) => [
        `src/module-${fileIndex}.ts`,
        `src/feature-${fileIndex}/index.ts`,
      ]).flat(),
      `src/module-9.ts`,
      lastFile,
    ];
    return benchStore.finalizeSession({
      projectRoot: alphaRoot,
      idempotencyKey: `bench-changed-files-finalize-${index}`,
      title: `Synthetic module refactor ${index}`,
      summary: "Refactored synthetic modules and their feature entry points; verified with the synthetic suite.",
      changedFiles,
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    });
  };
  const freshReviewKnowledge = { id: "", path: "" };
  let freshReviewIndex = 0;
  const seedFreshReviewKnowledge = () => {
    freshReviewIndex += 1;
    freshReviewKnowledge.path = `src/fresh-review-${freshReviewIndex}.ts`;
    const recorded = benchStore.recordKnowledge(
      {
        projectRoot: alphaRoot,
        idempotencyKey: `bench-fresh-review-${freshReviewIndex}`,
        kind: "gotcha",
        title: `Synthetic fresh review rule ${freshReviewIndex}`,
        body: "Synthetic Knowledge that a benchmark finalize puts in doubt for the first time.",
        appliesTo: [freshReviewKnowledge.path],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Could not seed the fresh review Knowledge.");
    freshReviewKnowledge.id = recorded.knowledge.id;
    const database = new DatabaseSync(databasePath);
    try {
      backdateKnowledgeCreation(database, recorded.knowledge.id);
    } finally {
      database.close();
    }
  };
  const outstandingCandidates = seedOutstandingItems(benchStore, [alpha.id, beta.id]);
  const finalizeReminderCandidate = outstandingCandidates.get(alpha.id);
  if (!finalizeReminderCandidate) throw new Error("Expected a synthetic finalize reminder candidate.");
  // Captured before cleanup adds an evidence Session with no changed files.
  const [newestAlpha] = benchStore.listSessionsPage({ projectId: alpha.id, page: 1, pageSize: 1 }).items;
  const cleanupRequestId = seedOutstandingCleanupReview(benchStore, alpha, finalizeReminderCandidate.id);
  seedStaleKnowledge(benchStore, alpha);
  seedKnowledgePages(benchStore, alpha);
  seedRecentCoveragePage(benchStore, beta, betaRoot);
  const pathTarget = `file:${alpha.id}:${newestAlpha.changedFiles.at(-1)}`;
  // Asked only by its case: an answer before the projections are built holds no path.
  const readBenchPath = () => {
    const answer = benchStore.getGraphPath({ projectId: alpha.id, from: `project:${alpha.id}`, to: pathTarget });
    if (answer.outcome !== "graph_path" || !answer.found) {
      throw new Error("The graph path benchmark must measure a path that exists.");
    }
    return answer;
  };
  benchStore.finalizeSession({
    projectRoot: alphaRoot,
    idempotencyKey: "bench-verification-progress",
    title: "Synthetic verification progress",
    summary: "Completed synthetic checkpoint with an unfinished verification.",
    completedAt: "2026-03-11T12:00:00.000Z",
    changedFiles: [],
    verification: { status: "in_progress" },
  });
  const architectureSession = benchStore.finalizeSession({
    projectRoot: alphaRoot,
    idempotencyKey: "bench-architecture",
    title: "Synthetic architecture",
    summary: "Bounded diagram snapshot",
    changedFiles: [],
    verification: { status: "passed" },
    diagrams: [
      {
        title: "200 synthetic nodes",
        kind: "architecture",
        formatVersion: 1,
        source: JSON.stringify({
          version: 1,
          nodes: Array.from({ length: 200 }, (_, index) => ({
            id: `n${index}`,
            label: `Node ${index}`,
            description: "Synthetic architecture source",
          })),
          edges: Array.from({ length: 199 }, (_, index) => ({
            id: `e${index}`,
            from: `n${index}`,
            to: `n${index + 1}`,
          })),
        }),
      },
    ],
  });
  if (architectureSession.outcome !== "finalized") throw new Error("Expected the synthetic architecture Session.");
  const architectureDetail = benchStore.getSessionDetailForAgent({ sessionId: architectureSession.session.id });
  if (architectureDetail.outcome !== "session_detail") throw new Error("Expected the architecture Session detail.");
  const architectureRevision = architectureDetail.session.revision;
  const evaluationQuestions = parseRecallEvaluationQuestions([
    {
      id: "read-path-benchmark-recall",
      mode: "recall",
      query: "report pipeline",
      projectRoot: alpha.rootPath,
      expectedIds: [newestAlpha.id],
    },
    {
      id: "read-path-benchmark-context",
      mode: "context",
      query: "report pipeline",
      projectRoot: alpha.rootPath,
      expectedIds: [newestAlpha.id],
    },
  ]);

  const presentationRequest = benchStore.createReportSynthesisRequest({
    period: "year",
    date: "2026-03-11",
    projectId: alpha.id,
  });
  if (presentationRequest.outcome !== "report_synthesis_request") throw new Error("Missing presentation request");
  // One work_get_report_context view=agent call, as the MCP makes it (24,000 characters, the source page bound).
  const agentContextPage = (cursor) =>
    toAgentReportContext(
      benchStore.getReportSynthesisContext({
        requestId: presentationRequest.request.id,
        ...(cursor ? { cursor } : {}),
        budget: {
          capacity: 24_000,
          frame: (frame) => agentContextFrameLength(frame, 24_000, benchStore.sessionSources()),
          weigh: agentSourceWeight,
        },
      }),
      24_000,
      benchStore.sessionSources(),
    );
  const nextCursorOf = (result) => {
    if (result.completeness?.state !== "partial" || !result.completeness.nextCursor)
      throw new Error("The presentation request must span more than one context page");
    return result.completeness.nextCursor;
  };
  let agentCursor;
  let fixedCursor;
  const agentContextCursor = () => (agentCursor ??= nextCursorOf(agentContextPage()));
  const fixedSourceCursor = () =>
    (fixedCursor ??= nextCursorOf(
      benchStore.getReportSynthesisContext({ requestId: presentationRequest.request.id, limit: 24 }),
    ));
  benchStore.getReportSynthesisContext({ requestId: presentationRequest.request.id });
  const presentationBase = benchStore.saveReportSummary({
    requestId: presentationRequest.request.id,
    title: "Synthetic presentation",
    executiveSummary: "Synthetic immutable base.",
    highlights: [{ title: "Synthetic outcome", detail: "Synthetic evidence.", sourceSessionIds: [newestAlpha.id] }],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [newestAlpha.id],
    generatedByAgent: "benchmark",
    promptVersion: "benchmark-v1",
  });
  if (presentationBase.outcome !== "report_summary_saved") throw new Error("Missing presentation base");
  benchStore.updateReportPresentation({
    summaryId: presentationBase.summary.id,
    expectedRevision: 0,
    state: { pinned: ["highlights"], hidden: [], overrides: [] },
  });

  const reminder = benchStore.getAttention({ projectId: alpha.id, kind: "outstanding" });
  if (reminder.outcome !== "attention" || !reminder.items.length)
    throw new Error("Missing preference benchmark source");
  const pointer = reminder.items[0];
  benchStore.updateAttentionPreference({
    projectId: alpha.id,
    kind: pointer.kind,
    sourceId: pointer.sourceId,
    sourceRevision: pointer.sourceRevision,
    expectedRevision: pointer.preference.revision,
    action: "hide",
  });

  const pendingLargeReport = benchStore.createReportSynthesisRequest({
    period: "year",
    date: "2026-03-11",
    projectId: alpha.id,
  });
  if (pendingLargeReport.outcome !== "report_synthesis_request") throw new Error("Missing pending source request");
  const metadataFollowUpPreview = benchStore.previewMetadataBackfill({ limit: 1 });
  if (metadataFollowUpPreview.outcome !== "backfill_preview")
    throw new Error("Missing metadata follow-up benchmark source");
  const expectedMetadataFollowUpTotals = metadataFollowUpPreview.totals;
  const withBenchConnection = (path, operation) => {
    const connection = new DatabaseSync(path);
    try {
      connection.prepare("PRAGMA busy_timeout = 5000").run();
      operation(connection);
    } finally {
      connection.close();
    }
  };
  const recallPathsAppliesTo = () => {
    const result = benchStore.recall({
      paths: ["src/module-3.ts", "src/feature-7/index.ts"],
      projectRoot: alphaRoot,
      limit: 8,
    });
    if (result.outcome !== "recall" || !result.hits.some((hit) => hit.type === "knowledge"))
      throw new Error("Path recall must return appliesTo-matched Knowledge.");
    return result;
  };
  const getContextPathsAppliesTo = () => {
    const result = benchStore.getContext(alphaRoot, {
      task: "adjust module wiring",
      paths: ["src/module-3.ts", "src/feature-7/index.ts"],
    });
    if (result.outcome !== "context" || !result.relevant?.knowledge.length)
      throw new Error("Path-focused context must offer appliesTo-matched Knowledge.");
    return result;
  };
  // The baseline flips the private `inferTaskPaths` field, which only this benchmark reaches.
  const getContextTaskOnly = (inference) => () => {
    const taskContextService = benchStore.contextRecallService;
    const original = taskContextService.inferTaskPaths;
    const searchIndex = taskContextService.searchIndex;
    const rank = searchIndex.knowledgeForWeightedPaths;
    let passes = 0;
    taskContextService.inferTaskPaths = inference;
    searchIndex.knowledgeForWeightedPaths = (...args) => {
      passes += 1;
      return rank.apply(searchIndex, args);
    };
    try {
      const result = benchStore.getContext(alphaRoot, { task: "graph renderer module" });
      if (result.outcome !== "context" || passes !== (inference ? 1 : 0))
        throw new Error("Task-only context must run the weighted scan exactly when inference is on.");
      return result;
    } finally {
      searchIndex.knowledgeForWeightedPaths = rank;
      taskContextService.inferTaskPaths = original;
    }
  };
  const reindexPath = join(root, "bench-reindex.sqlite");
  withBenchConnection(databasePath, (connection) =>
    connection.exec(`VACUUM INTO '${reindexPath.replaceAll("'", "''")}'`),
  );
  const reindexStore = openStore(reindexPath);
  const weightedStore = createStore(":memory:");
  const weightedProjectId = "weighted-bench";
  const weightedNow = new Date().toISOString();
  weightedStore.db
    .prepare(
      "INSERT INTO projects (id, name, root_path, status, created_at, updated_at) VALUES (?, 'weighted', '/weighted', 'tracked', ?, ?)",
    )
    .run(weightedProjectId, weightedNow, weightedNow);
  const insertWeighted = weightedStore.db.prepare(
    `INSERT INTO knowledge (id, project_id, idempotency_key, title, body, kind, status, created_at, updated_at,
       references_json, tags_json, applies_to_json) VALUES (?, ?, ?, ?, 'body', 'pattern', 'active', ?, ?, '[]', '[]', ?)`,
  );
  weightedStore.db.exec("BEGIN");
  for (let index = 0; index < 2000; index += 1) {
    const globs = Array.from({ length: 10 }, (_, part) => `src/mod${index % 50}/**/part${part}/*.ts`);
    insertWeighted.run(
      `weighted-${index}`,
      weightedProjectId,
      `weighted-${index}`,
      `Weighted ${index}`,
      weightedNow,
      weightedNow,
      JSON.stringify(globs),
    );
  }
  weightedStore.db.exec("COMMIT");
  const weightedFiles = new Map(
    Array.from({ length: 100 }, (_, file) => [
      `src/mod${file % 50}/a/b/part${file % 10}/file${file}.ts`,
      1 + (file % 7),
    ]),
  );
  const settleProjections = await projectionSettler(benchRoot);
  const dirtyDocumentCount = Math.min(5000, sessionCount);
  const markSessionsDirty = () =>
    withBenchConnection(reindexPath, (connection) =>
      connection.exec(
        `UPDATE sessions SET title = CASE WHEN title LIKE '% x' THEN substr(title, 1, length(title) - 2)
           ELSE title || ' x' END
         WHERE id IN (SELECT id FROM sessions ORDER BY id LIMIT ${dirtyDocumentCount})`,
      ),
    );
  const backlogPath = join(root, "bench-backlog.sqlite");
  withBenchConnection(databasePath, (connection) =>
    connection.exec(`VACUUM INTO '${backlogPath.replaceAll("'", "''")}'`),
  );
  withBenchConnection(backlogPath, (connection) => {
    const alphaSessions = connection
      .prepare("SELECT id FROM sessions WHERE project_id = ? ORDER BY completed_at, id")
      .all(alpha.id);
    connection.exec("BEGIN");
    connection.exec(
      "UPDATE session_decisions SET review_status = 'confirmed' WHERE rowid % 4 = 0 OR review_status = 'pending'",
    );
    const insertLink = connection.prepare(
      `INSERT OR IGNORE INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES (?, ?, ?, 'continues', 'agent', '2026-03-01T00:00:00.000Z')`,
    );
    const insertUpdate = connection.prepare(
      `INSERT INTO session_verification_updates (id, session_id, source, previous_json, resulting_json, created_at)
       VALUES (?, ?, 'agent', '{"status":"failed"}', '{"status":"passed"}', '2026-03-01T00:00:00.000Z')`,
    );
    const insertAudit = connection.prepare(
      `INSERT INTO agent_read_audit (id, created_at, tool, outcome) VALUES (?, '2026-03-01T00:00:00.000Z', 'work_get_session', 'ok')`,
    );
    const insertRecord = connection.prepare(
      "INSERT INTO agent_read_audit_records (audit_id, record_type, record_id) VALUES (?, 'session', ?)",
    );
    alphaSessions.forEach((session, index) => {
      if (index % 20 === 0 && alphaSessions[index + 1])
        insertLink.run(randomUUID(), alphaSessions[index + 1].id, session.id);
      if (index % 50 === 0) insertUpdate.run(randomUUID(), session.id);
      if (index % 40 === 0) {
        const auditId = `bench-backlog-read-${index}`;
        insertAudit.run(auditId);
        insertRecord.run(auditId, session.id);
      }
    });
    connection.exec("COMMIT");
  });
  // Work threads follow `continues` links, which no other case should start to read, so they get a copy of the database:
  // the newest 30 Sessions are one thread, and every ten of the next 1,000 hold one of three.
  const threadPath = join(root, "bench-threads.sqlite");
  withBenchConnection(databasePath, (connection) =>
    connection.exec(`VACUUM INTO '${threadPath.replaceAll("'", "''")}'`),
  );
  let threadLatest;
  let withNextSteps;
  withBenchConnection(threadPath, (connection) => {
    const ids = connection
      .prepare(
        "SELECT id FROM sessions WHERE project_id = ? AND voided_at IS NULL ORDER BY completed_at DESC, id LIMIT 1030",
      )
      .all(alpha.id)
      .map(({ id }) => String(id));
    const link = connection.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES (?, ?, ?, 'continues', 'agent', '2026-03-01T00:00:00.000Z')`,
    );
    connection.exec("BEGIN");
    connection.exec("DELETE FROM session_links");
    ids.slice(0, -1).forEach((id, index) => {
      if (index < 29 || (index >= 30 && index % 10 < 2)) link.run(`bench-thread-${index}`, id, ids[index + 1]);
    });
    connection.exec("COMMIT");
    threadLatest = ids[0];
    // The seeded items have no next steps in their Session's summary: one Session gets those of its own items.
    const { id, steps } = connection
      .prepare(
        `SELECT source_session_id AS id, json_group_array(text ORDER BY position) AS steps
         FROM outstanding_items GROUP BY source_session_id ORDER BY COUNT(*) DESC, source_session_id LIMIT 1`,
      )
      .get();
    const summary = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: JSON.parse(steps) };
    connection.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(JSON.stringify(summary), id);
    withNextSteps = String(id);
  });
  const threadStore = openStore(threadPath);
  let threadFold;
  const backlogStore = openStore(backlogPath);
  const resetBacklogRequests = () =>
    withBenchConnection(backlogPath, (connection) => connection.exec("DELETE FROM knowledge_candidate_requests"));
  const prepareColdBacklogRead = () =>
    withBenchConnection(backlogPath, (connection) => {
      connection.exec("DELETE FROM knowledge_candidate_requests");
      connection.prepare("UPDATE projects SET updated_at = updated_at WHERE id = ?").run(alpha.id);
    });
  const auditSeed = new DatabaseSync(databasePath);
  try {
    auditSeed
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 4999)
         INSERT OR IGNORE INTO agent_read_audit
           (id, created_at, tool, agent_client, project_id, outcome, returned_count, duration_ms, error_code)
         SELECT 'bench-read-' || i,
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-03-01', '+' || i || ' minutes'),
                'work_tool_' || (i % 12), 'bench-agent-' || (i % 3), CASE WHEN i % 4 = 0 THEN NULL ELSE ? END,
                CASE WHEN i % 50 = 0 THEN 'error' ELSE 'ok' END, i % 9,
                CASE WHEN i % 20 = 0 THEN NULL ELSE (i * 37) % 900 END,
                CASE WHEN i % 50 = 0 THEN 'database_busy' ELSE NULL END
         FROM n`,
      )
      .run(alpha.id);
  } finally {
    auditSeed.close();
  }
  const overlapPath = join(root, "overlap.sqlite");
  const overlapRoot = join(root, "overlap");
  mkdirSync(overlapRoot, { recursive: true });
  const overlapSeed = createStore(overlapPath);
  const overlapProject = overlapSeed.addProject("overlap", overlapRoot);
  overlapSeed.updateProject(overlapProject.id, { status: "tracked" });
  for (let index = 0; index < 500; index += 1)
    overlapSeed.recordKnowledge(
      {
        projectRoot: overlapRoot,
        idempotencyKey: `bench-overlap-${index}`,
        kind: "gotcha",
        title: `Synthetic module ${index} cache keeps stale entries after reload ${index % 7}`,
        body: `Synthetic module ${index} keeps stale cache entries after a reload; clear the cache in the reload handler. `.repeat(
          3,
        ),
      },
      "agent",
    );
  overlapSeed.close();
  const overlapDatabase = openDatabaseConnection(overlapPath, { readOnly: true });
  const overlapCandidates = Array.from({ length: 30 }, (_, index) => ({
    title: `Synthetic module ${index * 3} cache is stale after reload`,
    body: `Synthetic module ${index * 3} returns stale cache entries after a reload until the handler clears it.`,
  }));
  const reviewRoot = join(root, "review");
  mkdirSync(reviewRoot, { recursive: true });
  const reviewStore = openStore(join(root, "review.sqlite"));
  const reviewProject = reviewStore.addProject("review", reviewRoot);
  reviewStore.updateProject(reviewProject.id, { status: "tracked" });
  const reviewSession = reviewStore.finalizeSession({
    projectRoot: reviewRoot,
    idempotencyKey: "bench-review-session",
    title: "Synthetic review session",
    summary: "Synthetic summary.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
  });
  const reviewSeed = new DatabaseSync(join(root, "review.sqlite"));
  try {
    reviewSeed
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 499)
         INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
         SELECT 'bench-review-decision-' || i, ?, ?, i, 'Synthetic decision ' || i || ' about module ' || (i % 17),
                'agent_autonomous', 'pending'
         FROM n`,
      )
      .run(reviewSession.session.id, reviewProject.id);
    for (let index = 0; index < 9; index += 1) {
      const extraRoot = join(root, `review-extra-${index}`);
      mkdirSync(extraRoot, { recursive: true });
      const extraProject = reviewStore.addProject(`review-extra-${index}`, extraRoot);
      reviewStore.updateProject(extraProject.id, { status: "tracked" });
      const extraSession = reviewStore.finalizeSession({
        projectRoot: extraRoot,
        idempotencyKey: `bench-review-extra-session-${index}`,
        title: "Synthetic review session",
        summary: "Synthetic summary.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
      });
      reviewSeed
        .prepare(
          `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99)
           INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
           SELECT 'bench-review-extra-' || ? || '-' || i, ?, ?, i, 'Synthetic decision ' || i,
                  'agent_autonomous', 'pending'
           FROM n`,
        )
        .run(index, extraSession.session.id, extraProject.id);
    }
  } finally {
    reviewSeed.close();
  }
  const knowledgeReviewRoot = join(root, "review-knowledge");
  mkdirSync(knowledgeReviewRoot, { recursive: true });
  const knowledgeReviewStore = openStore(join(root, "review-knowledge.sqlite"));
  const knowledgeReviewProject = knowledgeReviewStore.addProject("review-knowledge", knowledgeReviewRoot);
  knowledgeReviewStore.updateProject(knowledgeReviewProject.id, { status: "tracked" });
  for (let index = 0; index < 200; index += 1)
    knowledgeReviewStore.recordKnowledge(
      {
        projectRoot: knowledgeReviewRoot,
        idempotencyKey: `bench-review-knowledge-${index}`,
        kind: "gotcha",
        title: `Synthetic area ${index} rule`,
        body: `Synthetic area ${index} keeps its cache in a module-level map.`,
        appliesTo: [`src/area-${index}/**`],
      },
      "agent",
    );
  for (let index = 0; index < 200; index += 1)
    knowledgeReviewStore.finalizeSession({
      projectRoot: knowledgeReviewRoot,
      idempotencyKey: `bench-review-knowledge-session-${index}`,
      title: `Synthetic area ${index} change`,
      summary: "Synthetic summary.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [`src/area-${index}/index.ts`],
      verification: { status: "passed" },
    });
  // Without its projections the review lists no Knowledge put in doubt by later work.
  settleProjections(knowledgeReviewStore);
  const seededReview = knowledgeReviewStore.requestAgentReview({
    projectRoot: knowledgeReviewRoot,
    idempotencyKey: "bench-review-knowledge-seed",
  });
  if (seededReview.outcome !== "agent_review_request" || seededReview.request.knowledgeCount !== 200)
    throw new Error("The Knowledge review seed must snapshot all 200 possibly stale items.");
  const knowledgeReviewSeed = new DatabaseSync(join(root, "review-knowledge.sqlite"));
  try {
    knowledgeReviewSeed
      .prepare(
        `UPDATE agent_review_request_items SET verdict = 'confirm', outcome = 'applied', reason = 'Synthetic reason.',
           decided_at = '2030-01-01T00:00:00.000Z' WHERE request_id = ?`,
      )
      .run(seededReview.request.id);
    knowledgeReviewSeed
      .prepare("UPDATE agent_review_requests SET status = 'completed', completed_at = ? WHERE id = ?")
      .run("2030-01-01T00:00:00.000Z", seededReview.request.id);
  } finally {
    knowledgeReviewSeed.close();
  }
  let knowledgeReviewRound = 0;
  let reviewRound = 0;
  const worstText = seedStoredTextWorstCases(root);
  const unreportedFocus = seedUnreportedKnowledgeReads(worstText.path, worstText.focus.projectId);
  const worstTextDatabase = openDatabaseConnection(worstText.path);
  const recentWideStaleness = () => {
    const result = worstText.store.searchKnowledge({
      projectRoot: worstText.root,
      q: "Synthetic recent wide knowledge",
    });
    const item =
      result.outcome === "knowledge" ? result.items.find((entry) => entry.title.includes("recent wide")) : undefined;
    if (!item || result.completeness || item.possiblyStale?.appliesToBreadth?.sessions !== 200)
      throw new Error("The breadth of a recently recorded Knowledge must be measured over the newest 200 Sessions.");
    return result;
  };
  const distinctPaths = seedDistinctPathStaleness(root);
  const attentionKnowledge = seedAttentionKnowledge(root);
  const graphNeighbours = seedGraphNeighbours(root);
  const graphManyProjects = seedGraphManyProjects(root);
  // A hotspot read of an index that is not current would be measured as a cheaper, different answer.
  const completeHotspots = (query) => {
    const result = benchStore.getHotspots(query);
    if (result.completeness.state === "pending") throw new Error("Hotspots were measured on an index not current.");
    return result;
  };
  const dailyRoot = join(root, "daily");
  mkdirSync(dailyRoot);
  // It needs the built packages, which a copy of this directory does not have when it only asks for its history.
  const { dailyCases } = await import("./lib/daily-cases.mjs");
  const daily = dailyCases({
    open: () => openStore(join(root, "daily.sqlite")),
    projectRoot: dailyRoot,
    settle: settleProjections,
  });
  let memberQuery;
  let memberCursor;
  const cases = {
    "getContext (large report source request)": () => {
      const result = benchStore.getContext(alphaRoot);
      if (result.outcome !== "context" || JSON.stringify(result).length > 16_000)
        throw new Error("Pending sources exceeded the context budget");
      if (result.pendingRequests.reportSynthesis[0].sourceSessionIds.length > 5)
        throw new Error("Pending source pointers must be bounded");
      return result;
    },
    "report fixed-source context page": () => {
      const result = benchStore.getReportSynthesisContext({
        requestId: presentationRequest.request.id,
        cursor: fixedSourceCursor(),
        limit: 24,
      });
      if (result.outcome !== "report_context" || !result.sessions.length) throw new Error("Missing fixed sources");
      return result;
    },
    "report Agent context budget": () => {
      const result = agentContextPage();
      if (JSON.stringify(result).length > 24_000) throw new Error("Agent budget exceeded");
      return result;
    },
    "report Agent context later page": () => {
      const result = agentContextPage(agentContextCursor());
      if ("report" in result || JSON.stringify(result).length > 24_000)
        throw new Error(
          "A cursor Agent context page must leave the report block to the first page and keep its budget",
        );
      return result;
    },
    "getAttention (suppressed preferences)": () => {
      const result = benchStore.getAttention({ projectId: alpha.id, kind: "outstanding", view: "suppressed" });
      if (result.outcome !== "attention" || !result.suppressedCount || !result.items.length)
        throw new Error("Suppressed benchmark must read persisted preferences");
      return result;
    },
    "exportReportPresentation (snapshot and Markdown)": () =>
      benchStore.exportReportPresentation({ summaryId: presentationBase.summary.id, revision: 1, locale: "zh-TW" }),
    "getReportPresentation (version and source gate)": () =>
      benchStore.getReportPresentation(presentationBase.summary.id),
    "getRelatedWork (file overlap)": () => {
      const result = benchStore.getRelatedWork(newestAlpha.id);
      if (result.state !== "ready" || !result.items.length) throw new Error("Expected eligible shared-file candidates");
      return result;
    },
    "getAttention (mixed sources)": () => {
      const result = benchStore.getAttention({ limit: 20 });
      if (
        result.outcome !== "attention" ||
        !result.items.length ||
        result.groups.some((group) => group.state === "failed")
      ) {
        throw new Error("Attention benchmark must measure available synthetic source groups.");
      }
      return result;
    },
    "getAttention (600 Knowledge with appliesTo × 5,000 Sessions, cache miss after a write)": () => {
      const result = attentionKnowledge.store.getAttention({
        projectId: attentionKnowledge.projectId,
        kind: "knowledge",
      });
      const [group] = result.outcome === "attention" ? result.groups : [];
      if (group?.state !== "complete" || !result.items.length)
        throw new Error("Attention must tell of all 600 Knowledge records and find some in doubt.");
      return result;
    },
    "getSessionDetail (200 architecture nodes)": () => {
      const result = benchStore.getSessionDetail(architectureSession.session.id);
      if (!result?.diagrams.length) throw new Error("Expected a complete architecture snapshot.");
      return result;
    },
    "getSessionDetailForAgent (full + revision, 200 nodes)": () => {
      const result = benchStore.getSessionDetailForAgent({ sessionId: architectureSession.session.id });
      if (result.outcome !== "session_detail" || !result.session.revision) throw new Error("Expected a revision.");
      return result;
    },
    "getSessionDetailForAgent (unchanged knownRevision, 200 nodes)": () => {
      const result = benchStore.getSessionDetailForAgent({
        sessionId: architectureSession.session.id,
        knownRevision: architectureRevision,
      });
      if (result.outcome !== "session_unchanged") throw new Error("Expected an unchanged revision.");
      return result;
    },
    "getSessionProjection (completion, 200 nodes omitted)": () =>
      benchStore.getSessionDetailForAgent({ sessionId: architectureSession.session.id, view: "completion" }),
    "getSessionProjection (handoff, 200 nodes omitted)": () =>
      benchStore.getSessionDetailForAgent({ sessionId: architectureSession.session.id, view: "handoff" }),
    "getSessionProjection (selected native source)": () =>
      benchStore.getSessionDetailForAgent({
        sessionId: architectureSession.session.id,
        select: ["session.changedFiles", "diagrams"],
      }),
    "listSessionsPage (default)": () => benchStore.listSessionsPage({ page: 1, pageSize: 20 }),
    "listSessionsPage (page 50)": () => benchStore.listSessionsPage({ page: 50, pageSize: 20 }),
    "listSessionsPage (date range)": () =>
      benchStore.listSessionsPage({ from: "2026-03-01", to: "2026-03-31", page: 1, pageSize: 20 }),
    "listSessionsPage (project + range)": () =>
      benchStore.listSessionsPage({ projectId: beta.id, from: "2026-03-01", to: "2026-03-31", page: 1, pageSize: 20 }),
    "listSessionsPage (query)": () => benchStore.listSessionsPage({ query: "graph", page: 1, pageSize: 20 }),
    "listSessionsPage (query, no match)": () =>
      benchStore.listSessionsPage({ query: "zzqxnomatchterm", page: 1, pageSize: 20 }),
    "listSessionDigests (page 100 + pending items)": () => listSessionDigestPage(benchStore, alpha.id),
    "listSessionsForAgent (all projects, Agent budget)": () => listSessionsAgentBudgetPage(benchStore),
    "listSessionsForAgent (commitSha prefix)": () =>
      benchStore.listSessionsForAgent({ commitSha: "abc1234", limit: 20 }),
    getDashboardSummary: () => benchStore.getDashboardSummary(),
    "getReport week": () => benchStore.getReport({ language: "zh-TW", period: "week", date: "2026-03-11" }),
    "getReport (in-progress verification)": () => {
      const result = benchStore.getReport({
        language: "zh-TW",
        period: "week",
        date: "2026-03-11",
        projectId: alpha.id,
      });
      if (
        result.outcome !== "report" ||
        result.inProgress.total !== 1 ||
        result.totals.verification.in_progress !== 0 ||
        result.risks.some((risk) => risk.label === "Verification 進行中")
      )
        throw new Error("Progress report benchmark must preserve its unconfirmed result.");
      return result;
    },
    "getReport month": () => benchStore.getReport({ language: "zh-TW", period: "month", date: "2026-03-11" }),
    "getReport year": () => benchStore.getReport({ language: "zh-TW", period: "year", date: "2026-03-11" }),
    getContext: () => benchStore.getContext(),
    "metadata follow-up counts": () => {
      const result = benchStore.countMetadataBackfillFollowUps();
      if (!result || JSON.stringify(result) !== JSON.stringify(expectedMetadataFollowUpTotals)) {
        throw new Error("Metadata follow-up count query must match the complete preview totals.");
      }
      return result;
    },
    // The sweep applying 5,000 changed documents, then a search over what it wrote.
    "first read after 5,000 dirty documents": () => {
      settleProjections(reindexStore);
      return reindexStore.search("zzqxnomatchterm");
    },
    "requestKnowledgeCandidates selection": () => {
      const result = backlogStore.requestKnowledgeCandidates(alphaRoot);
      if (
        result.outcome !== "knowledge_candidate_request" ||
        result.duplicate ||
        result.request.sourceSessionIds.length !== 10 ||
        result.remaining?.highValueSessions === undefined
      )
        throw new Error("The request benchmark must select ten source Sessions and report what remains.");
      return result;
    },
    "getContext with knowledge backlog (cold token)": () => {
      const result = backlogStore.getContext(alphaRoot);
      if (result.outcome !== "context" || !result.pendingRequests.knowledgeBacklog)
        throw new Error("The backlog benchmark must offer the Knowledge candidate backlog.");
      return result;
    },
    "getContext with knowledge backlog (warm token)": () => {
      const result = backlogStore.getContext(alphaRoot);
      if (result.outcome !== "context" || !result.pendingRequests.knowledgeBacklog)
        throw new Error("The backlog benchmark must offer the Knowledge candidate backlog.");
      return result;
    },
    "getContext (project with pages)": () => benchStore.getContext(alphaRoot),
    "getContext (related pending items)": () => {
      const result = benchStore.getContext(alphaRoot, {
        task: "report pipeline synthetic pending",
        paths: ["src/module-0.ts"],
      });
      if (result.outcome !== "context" || !result.relevant?.outstandingItems?.items.length)
        throw new Error("Related context benchmark must return pending pointers.");
      return result;
    },
    "getContext (paths, appliesTo-matched Knowledge)": getContextPathsAppliesTo,
    "getContext (task only, no inference)": getContextTaskOnly(false),
    "getContext (task only, inferred-path Knowledge)": getContextTaskOnly(true),
    "weighted appliesTo scan (2,000 Knowledge x 10 globs, 100 files)": () => {
      const budgets = [];
      setAppliesToBudgetProbe(budgets);
      try {
        const scans = [];
        const ranked = weightedStore.searchIndex.knowledgeForWeightedPaths(
          weightedFiles,
          weightedProjectId,
          15,
          undefined,
          scans,
        );
        if (ranked.length !== 15 || budgets[0]?.exhausted || scans.some((scan) => scan.state !== "complete"))
          throw new Error("The weighted scan must rank 15 Knowledge completely, without exhausting the match budget.");
        return ranked;
      } finally {
        setAppliesToBudgetProbe(undefined);
      }
    },
    "finalizeSession (related pending reminder)": () => {
      const index = ++maintenanceFinalizeIndex;
      const focus = [
        finalizeReminderCandidate.term,
        ...Array.from({ length: 23 }, (_, termIndex) => `reminderprobe${termIndex}x`),
      ].join(" ");
      const result = benchStore.finalizeSession({
        projectRoot: alphaRoot,
        idempotencyKey: `bench-outstanding-finalize-${index}`,
        title: focus,
        summary: focus,
        changedFiles: [],
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      });
      if (
        result.outcome !== "finalized" ||
        !result.relatedOutstandingItems?.items.some((item) => item.id === finalizeReminderCandidate.id) ||
        result.relatedOutstandingItems.total !== 1
      )
        throw new Error(
          `Related finalize benchmark must return only ${finalizeReminderCandidate.id} for ${finalizeReminderCandidate.term}; ` +
            `got ${JSON.stringify(result.relatedOutstandingItems)}.`,
        );
      return result;
    },
    "finalizeSession (changed files, Knowledge review)": () => {
      const result = finalizeModuleRefactor(freshReviewKnowledge.path);
      if (
        result.outcome !== "finalized" ||
        !result.relatedOutstandingItems?.total ||
        result.knowledgeToReview?.length !== 1 ||
        result.knowledgeToReview[0].id !== freshReviewKnowledge.id
      )
        throw new Error("Changed-files finalize benchmark must return related items and only the fresh Knowledge.");
      return result;
    },
    "listKnowledgePages (staleness)": () => benchStore.listKnowledgePages({}),
    "listKnowledgePagesByCursor (all projects)": () => benchStore.listKnowledgePagesByCursor({}),
    "finalizeSession (knowledge page reminder)": finalizeWithKnowledgePageMaintenance,
    "MCP guarded finalize (schema check)": () =>
      benchStore.withCompatibleSchema(LATEST_SCHEMA_VERSION, finalizeWithKnowledgePageMaintenance),
    "getMcpRuntimeStatus (cached identity)": () => getMcpRuntimeStatus(mcpRuntimeRoot),
    "getMcpRuntimeStatus (286 expired leases)": () => getMcpRuntimeStatus(mcpRuntimeRoot),
    "registerMcpProcess (286 expired leases)": () => registerMcpProcess(mcpRuntimeRoot, runtimeBuild)(),
    "getKnowledgePageContext (review)": () =>
      benchStore.getKnowledgePageContext({ projectRoot: alphaRoot, slug: "pitfalls" }),
    "getKnowledgePageContext (review-only)": () =>
      benchStore.getKnowledgePageContext({ projectRoot: alphaRoot, slug: "pitfalls", reviewOnly: true }),
    "getKnowledgePageContext (not_found diagnostics)": () =>
      benchStore.getKnowledgePageContext({ projectRoot: alphaRoot, slug: "pitfall-notes" }),
    "getKnowledgePageContext (review, cursor near newest)": () => {
      const result = benchStore.getKnowledgePageContext({ projectRoot: betaRoot, slug: "pitfalls", reviewOnly: true });
      if (result.outcome !== "knowledge_page_context")
        throw new Error(`The beta pitfalls review must return its context, not ${result.outcome}.`);
      return result;
    },
    "listSessionDecisions (pending)": () => benchStore.listSessionDecisions({ status: "pending", limit: 50 }),
    "listSessionDecisions (every status, two words)": () => {
      const result = benchStore.listSessionDecisions({ status: "all", q: "synthetic 10", limit: 50 });
      if (result.outcome !== "session_decisions" || result.items.length === 0)
        throw new Error("The decision list benchmark must return synthetic decisions.");
      return result;
    },
    "listOutstandingItems (pending)": () =>
      benchStore.listOutstandingItems({ projectId: alpha.id, status: "pending", page: 1, pageSize: 20 }),
    "listOutstandingItems (source date range)": () =>
      benchStore.listOutstandingItems({
        projectId: alpha.id,
        status: "pending",
        from: "2026-03-01",
        to: "2026-03-31",
        page: 1,
        pageSize: 20,
      }),
    "listOutstandingCleanupRequests (page 5)": () => {
      const result = benchStore.listOutstandingCleanupRequests({ projectId: alpha.id, page: 1, pageSize: 5 });
      if (result.outcome !== "outstanding_cleanup_requests" || result.requests.length === 0) {
        throw new Error("Cleanup request benchmark must return synthetic tracked-project rows.");
      }
      return result;
    },
    "getOutstandingCleanupContext (first page)": () => {
      const result = benchStore.getOutstandingCleanupContext({ requestId: cleanupRequestId });
      if (
        result.outcome !== "outstanding_cleanup_context" ||
        result.items.length === 0 ||
        (result.sessions.length === 0 && result.completeness.state !== "partial")
      ) {
        // The items come first; the later Session pointers follow in the room they leave, or on a later page.
        throw new Error("Cleanup context benchmark must return synthetic items, then later Session pointers.");
      }
      return result;
    },
    "listOutstandingCleanupProposals (page 100)": () => {
      const result = benchStore.listOutstandingCleanupProposals({
        requestId: cleanupRequestId,
        page: 1,
        pageSize: 100,
      });
      if (result.outcome !== "outstanding_cleanup_proposals" || result.proposals.length === 0) {
        throw new Error("Cleanup proposal benchmark must return synthetic proposals.");
      }
      return result;
    },
    search: () => benchStore.search("renderer"),
    "recall (month range)": () =>
      benchStore.recall({ q: "report pipeline", from: "2026-03-01", to: "2026-03-31", limit: 8 }),
    "recall (synonym expansion)": () => benchStore.recall({ q: "endpoint performance", limit: 8 }),
    "recall (20 Knowledge hits with staleness)": () =>
      benchStore.recall({ q: "synthetic knowledge staleness", projectRoot: alphaRoot, limit: 30 }),
    "recall (paths, appliesTo)": recallPathsAppliesTo,
    // The report's `elapsedMs` is wall time, not part of the answer, so it is left out of what `result` hashes.
    "recall evaluator (snapshot + MCP recall/context)": async () =>
      JSON.parse(
        JSON.stringify(await evaluateRecallQuestions(databasePath, evaluationQuestions), (key, value) =>
          key === "elapsedMs" ? undefined : value,
        ),
      ),
    "searchKnowledge (staleness)": () => benchStore.searchKnowledge({ projectRoot: alphaRoot, limit: 20 }),
    "searchKnowledgeForAgent (relaxed fallback)": () =>
      benchStore.searchKnowledgeForAgent({
        projectRoot: alphaRoot,
        q: "synthetic staleness src/feature-a/index.ts zzyzx",
      }),
    "matchingProjects (unregistered subfolder)": () => {
      const result = benchStore.matchingProjects(join(alphaRoot, "packages", "unregistered"));
      if (result.total !== 1) throw new Error("The subfolder must match its tracked project.");
      return result;
    },
    previewMetadataBackfill: () => benchStore.previewMetadataBackfill({}),
    getGraph: () => benchStore.getGraph({}),
    "getGraph (default first page)": () => {
      // One page of the walk ends at the first limit it reaches: 180 nodes, 360 edges besides Session links, or 50
      // Sessions.
      const result = benchStore.getGraph({});
      const edges = result.edges?.filter((edge) => edge.kind !== "session_link").length ?? 0;
      if (
        result.outcome !== "graph" ||
        result.completeness?.state !== "partial" ||
        result.completeness.reason !== "page_limit" ||
        result.nodes.length > 180 ||
        edges > 360 ||
        result.totalNodes <= result.nodes.length
      ) {
        const seen = `${result.nodes?.length} nodes, ${edges} edges, ${JSON.stringify(result.completeness)}`;
        throw new Error(`The default graph benchmark must read one full first page of a larger graph (${seen}).`);
      }
      return result;
    },
    "getGraph (with derived)": () => benchStore.getGraph({ includeDerived: true }),
    "getGraph (10-Knowledge project beside 30,000 Knowledge, first page)": () => {
      const result = graphNeighbours.store.getGraph({ projectId: graphNeighbours.small.id, pageSize: 180 });
      if (result.outcome !== "graph" || result.nodes.filter((node) => node.kind === "knowledge").length !== 10)
        throw new Error("The small project's first graph page must list its 10 Knowledge items.");
      return result;
    },
    "getGraph (200 tracked projects, 600 Knowledge citing no Session, first page)": () => {
      const result = graphManyProjects.store.getGraph({ pageSize: 500 });
      if (result.outcome !== "graph" || result.pageInfo.phase !== "project_knowledge" || result.nodes.length !== 500)
        throw new Error("The all-projects first graph page must list 200 projects, a Session and Knowledge.");
      return result;
    },
    "getGraph (200 tracked projects, 600 Knowledge citing no Session, next page)": () => {
      const result = graphManyProjects.store.getGraph({ pageSize: 500, cursor: graphManyProjects.cursor });
      if (result.outcome !== "graph" || result.nodes.filter((node) => node.kind === "knowledge").length < 300)
        throw new Error("The all-projects next graph page must list the rest of the Knowledge citing no Session.");
      return result;
    },
    "getGraphPath (500 nodes)": readBenchPath,
    "getTimeline (month)": () => benchStore.getTimeline({ from: "2026-03-01", to: "2026-03-31" }),
    "getTimeline (year)": () => benchStore.getTimeline({ from: "2025-10-01", to: "2026-09-30" }),
    "getActivity (year)": () => benchStore.getActivity({ from: "2025-10-01", to: "2026-09-30" }),
    "getHotspots (files)": () => completeHotspots({ limit: 20 }),
    "getHotspots (directories, month)": () =>
      completeHotspots({ groupBy: "directory", from: "2026-03-01", to: "2026-03-31", limit: 20 }),
    // A page after the first of the busiest file's Sessions; the cursor is read once, before the first run.
    "getHotspotSessions (busiest file, second page)": () => {
      const read = (cursor) =>
        benchStore.getHotspotSessions({ ...memberQuery, ...(cursor === undefined ? {} : { cursor }) });
      if (memberCursor === undefined) {
        const [busiest] = completeHotspots({ projectId: alpha.id, limit: 1 }).items;
        memberQuery = { projectId: alpha.id, path: busiest.path, limit: 20 };
        memberCursor = read().completeness.nextCursor;
      }
      const result = read(memberCursor);
      if (result.outcome !== "hotspot_sessions" || result.items.length !== 20)
        throw new Error("The second page of the busiest file must be full.");
      return result;
    },
    "getSessionDetail (next steps)": () => {
      const result = threadStore.getSessionDetail(withNextSteps);
      if (!result?.nextStepStatuses?.length) throw new Error("The Session must answer a status for its next steps.");
      return result;
    },
    "listSessionsPage (verification)": () => {
      const result = benchStore.listSessionsPage({ verification: "passed", page: 1, pageSize: 20 });
      if (result.items.length !== 20) throw new Error("The page of passed Sessions must be full.");
      return result;
    },
    "searchKnowledge (possibly stale only)": () => {
      const result = benchStore.searchKnowledge({ projectId: alpha.id, possiblyStale: true, limit: 20 });
      if (result.items.length === 0) throw new Error("Some synthetic Knowledge must be possibly stale.");
      return result;
    },
    "searchKnowledge (no feedback yet)": () => {
      const result = benchStore.searchKnowledge({ projectId: alpha.id, unreported: true, limit: 20 });
      if (result.items.length === 0) throw new Error("Some synthetic Knowledge must have no feedback.");
      return result;
    },
    "listThreads (first page)": () => {
      const result = threadStore.listThreads({ projectId: alpha.id, limit: 20 });
      if (result.outcome !== "threads_page" || result.items.length !== 20)
        throw new Error("The first page of threads must be full.");
      return result;
    },
    "getThread (30 Sessions)": () => {
      const result = threadStore.getThread(threadLatest);
      if (result.outcome !== "thread" || !result.thread.rows.some(({ kind }) => kind === "fold"))
        throw new Error("The thread of 30 Sessions must fold a stretch.");
      return result;
    },
    "listThreadOwed (30 Sessions)": () => {
      const result = threadStore.listThreadOwed({ sessionId: threadLatest, limit: 20 });
      if (result.outcome !== "thread_owed_page" || result.items.length === 0)
        throw new Error("The thread of 30 Sessions must owe something.");
      return result;
    },
    // The bounds of the fold are read once, before the first run.
    "listThreadSegment (30 Sessions)": () => {
      threadFold ??= threadStore.getThread(threadLatest).thread.rows.find(({ kind }) => kind === "fold");
      const result = threadStore.listThreadSegment({
        sessionId: threadLatest,
        after: threadFold.afterSessionId,
        before: threadFold.beforeSessionId,
        limit: 20,
      });
      if (result.outcome !== "thread_segment_page" || result.items.length === 0)
        throw new Error("The folded stretch must list its Sessions.");
      return result;
    },
    // Two databases of one lineage that differ, so every Session of both sides is compared.
    "compareBackup (5,000 Sessions)": () => {
      const { expected, ...result } = compareBackup(backlogPath, databasePath);
      if (result.status !== "compared" || expected.current === undefined)
        throw new Error("The copy of the database must be comparable with it.");
      return result;
    },
    "getFileHistory (3 paths)": () => {
      const result = benchStore.getFileHistory({
        projectRoot: alphaRoot,
        paths: ["src/module-0.ts", "src/module-2.ts", "src/feature-0/index.ts"],
      });
      if (
        result.outcome !== "file_history" ||
        result.completeness.state !== "complete" ||
        result.files.some((file) => file.totals.sessions < 20)
      )
        throw new Error("File history benchmark must read the synthetic histories of all three paths.");
      return result;
    },
    "appliesTo glob (star-heavy pattern, 500-char paths)": () => {
      const pattern = "**a**a**a**a**a**a**a**b";
      for (const path of ["a".repeat(500), `${"a/".repeat(249)}a`, "ba".repeat(250)])
        if (appliesToStrength(pattern, path) !== 0) throw new Error("The star-heavy pattern must not match.");
    },
    "appliesTo glob (30 x 500-star patterns, 20 x 1,000-char paths, until the match budget runs out)": () => {
      const budget = createAppliesToBudget();
      const pattern = "a*".repeat(500);
      for (let entry = 0; entry < 30; entry += 1)
        for (let path = 0; path < 20; path += 1) appliesToStrength(pattern, "a".repeat(1_000), budget);
      if (!budget.exhausted) throw new Error("A stored glob above the wildcard bound is compared and charged.");
    },
    "appliesTo scan (16-star patterns until the match budget runs out)": () => {
      const budget = createAppliesToBudget();
      const matches = compileAppliesTo(`${`**${"a".repeat(62)}`.repeat(15)}**`);
      for (let pair = 0; pair < 2_000 && !budget.exhausted; pair += 1) matches("a".repeat(1_000), budget);
      if (!budget.exhausted) throw new Error("The scan must stop at its match budget.");
    },
    "appliesTo scan (near-miss literal runs, 2,000 rows x 30 x 20 paths)": () => {
      const budget = createAppliesToBudget();
      const paths = Array.from({ length: 20 }, (_, index) => `x${"a".repeat(996 - index)}y`);
      for (let row = 0; row < 2_000 && !budget.exhausted; row += 1)
        for (let entry = 0; entry < 30 && !budget.exhausted; entry += 1) {
          const matches = compileAppliesTo(`x*${"a".repeat(300)}b${"a".repeat(300 - (entry % 3))}*y`, budget);
          for (const path of paths) if (matches(path, budget)) throw new Error("The near-miss glob must not match.");
        }
      if (!budget.exhausted) throw new Error("The scan must stop at its match budget.");
    },
    "appliesTo stored entries (2 MB entry, distinct 1,000-char entries)": () => {
      const budget = createAppliesToBudget();
      const before = { ...budget };
      const crafted = JSON.stringify([`src/*${"a".repeat(2_000_000)}*.ts`, "src/*.ts"]);
      if (storedAppliesTo(crafted, [], budget, { count: 0, characters: 0 }).length !== 2)
        throw new Error("A loaded entry is normalized and charged, whatever its length.");
      settleAppliesTo(budget, before);
      for (let entry = 0; !budget.exhausted; entry += 1)
        compileAppliesTo(`${entry}-*${"a".repeat(985)}*`, budget)("src/a.ts", budget);
    },
    "knowledgeCandidateOverlaps (30 candidates, 500 Knowledge)": () => {
      const { overlaps: result } = findKnowledgeCandidateOverlaps(
        overlapDatabase,
        { projectId: overlapProject.id, requestId: "bench-request", createdAtOrBefore: "9999-12-31T00:00:00.000Z" },
        overlapCandidates,
      );
      if (result.length !== 30 || result.some((overlaps) => overlaps.length === 0))
        throw new Error("Every synthetic candidate must overlap its module's Knowledge.");
      return result;
    },
    "agentReview (500 pending decisions: snapshot, first context page)": () => {
      reviewRound += 1;
      const created = reviewStore.requestAgentReview({
        projectRoot: reviewRoot,
        idempotencyKey: `bench-review-${reviewRound}`,
      });
      if (created.outcome !== "agent_review_request" || created.duplicate || created.request.itemCount !== 500)
        throw new Error("The review benchmark must snapshot all 500 pending decisions.");
      const context = reviewStore.getAgentReviewContext({ requestId: created.request.id });
      if (
        context.outcome !== "agent_review_context" ||
        context.items.length === 0 ||
        context.completeness.state !== "partial"
      )
        throw new Error("The review benchmark must read one full context page.");
      reviewStore.cancelAgentReviewRequest(created.request.id);
      return context;
    },
    "agentReview (200 possibly stale Knowledge: snapshot, first context page)": () => {
      knowledgeReviewRound += 1;
      const created = knowledgeReviewStore.requestAgentReview({
        projectRoot: knowledgeReviewRoot,
        idempotencyKey: `bench-review-knowledge-${knowledgeReviewRound}`,
      });
      if (created.outcome !== "agent_review_request" || created.duplicate || created.request.knowledgeCount !== 200)
        throw new Error("The Knowledge review benchmark must snapshot all 200 possibly stale items.");
      const context = knowledgeReviewStore.getAgentReviewContext({ requestId: created.request.id });
      if (
        context.outcome !== "agent_review_context" ||
        context.items.length === 0 ||
        context.completeness.state !== "partial" ||
        !context.items[0].laterSessions
      )
        throw new Error("The Knowledge review benchmark must read one full context page with later Sessions.");
      knowledgeReviewStore.cancelAgentReviewRequest(created.request.id);
      return context;
    },
    "listAgentReviewPending (10 projects, 1,400 pending decisions: counts only)": () => {
      const result = reviewStore.listAgentReviewPending();
      if (result.outcome !== "agent_review_pending" || result.projects.length !== 10)
        throw new Error("The pending review list must count every synthetic project's items.");
      return result;
    },
    "listAgentReviewPending (200 possibly stale Knowledge: one trust batch)": () => {
      const result = knowledgeReviewStore.listAgentReviewPending();
      if (result.outcome !== "agent_review_pending" || result.projects[0]?.knowledgeCount !== 200)
        throw new Error("The pending review list must count the possibly stale Knowledge.");
      return result;
    },
    "listAgentReviewedKnowledge (200 standing verdicts)": () => {
      const result = knowledgeReviewStore.listAgentReviewedKnowledge({ projectRoot: knowledgeReviewRoot, limit: 200 });
      if (result.outcome !== "agent_reviewed_knowledge" || result.items.length !== 200)
        throw new Error("The reviewed Knowledge list must return all 200 standing verdicts.");
      return result;
    },
    "searchKnowledge (200 x 30 x 1,000-char appliesTo, 8 near-miss words)": () => {
      const result = worstText.store.searchKnowledge({ projectRoot: worstText.listRoot, q: worstText.nearMiss });
      if (result.outcome !== "knowledge" || result.pageInfo.total !== 200 || result.warnings)
        throw new Error("The worst-case list search must read every row within its cap, without a warning.");
      return result;
    },
    "searchKnowledgeCompactForAgent (200 x 30 x 1,000-char appliesTo, page of 100)": () => {
      const result = worstText.store.searchKnowledgeCompactForAgent({ projectRoot: worstText.listRoot, limit: 100 });
      if (result.outcome !== "knowledge" || result.items.length !== 100 || result.items[0].appliesToCount !== 30)
        throw new Error("The compact list must return a full page with appliesTo counts.");
      return result;
    },
    "knowledgeToReview (200 candidates, 5,000 later Sessions)": () => {
      const result = findKnowledgeToReview(worstTextDatabase, worstText.focus);
      if (result.hints.length !== 0 || result.truncated)
        throw new Error("Knowledge that an earlier Session put in doubt must not be listed.");
      return result;
    },
    "unreportedKnowledge (5,000 reads x 50 Knowledge, one client)": () => {
      const result = findUnreportedKnowledge(worstTextDatabase, unreportedFocus);
      if (result?.items.length !== 3 || result.total !== unreportedFocus.knowledgeCount)
        throw new Error("Every read active Knowledge must be counted and the newest three listed.");
      return result;
    },
    "scanAppliesToBreadth (write-time, newest 200 of 5,000 Sessions)": () => {
      const { projectId, project } = worstText.focus;
      const result = scanAppliesToBreadth(worstTextDatabase, projectId, project, [
        "src/other/**",
        "src/shared/lease.ts",
      ]);
      if (result.unchecked || result.breadth?.sessions !== 200 || result.breadth.windowLimit !== 200)
        throw new Error("The breadth scan must read exactly the newest 200 focused Sessions and say so.");
      return result;
    },
    "searchKnowledge (staleness over 5,000 Sessions of 20 x 100-char files)": () => {
      const result = worstText.store.searchKnowledge({ projectRoot: worstText.root, kind: "decision" });
      if (result.outcome !== "knowledge" || result.items.length !== 1 || result.completeness)
        throw new Error("The staleness check must finish on legitimate history.");
      return result;
    },
    "searchKnowledge (staleness, Knowledge newer than 5,000 Sessions, project-wide breadth)": recentWideStaleness,
    "searchKnowledge (staleness, 2,000 Sessions of 50 distinct files, page 20)": () => {
      const result = distinctPaths.store.searchKnowledge({ projectRoot: distinctPaths.distinctRoot, pageSize: 20 });
      if (
        result.outcome !== "knowledge" ||
        result.items.length !== 20 ||
        result.completeness !== undefined ||
        result.items.some((item) => item.possiblyStale)
      )
        throw new Error("Sessions of 50 files count for no Knowledge, and the answer must be whole.");
      return result;
    },
    "searchKnowledge (15-star glob over long paths, decided or stopped at the match ceiling)": () => {
      const result = distinctPaths.store.searchKnowledge({ projectRoot: distinctPaths.starRoot, pageSize: 20 });
      if (result.outcome !== "knowledge" || result.items.length === 0)
        throw new Error("A 15-star glob tested against every long path must be answered.");
      return result;
    },
    "summarizeAgentReads (5,000 rows)": () => {
      const result = benchStore.summarizeAgentReads({});
      if (result.tools.length !== 12 || result.tools.some((tool) => tool.p95Ms === null))
        throw new Error("Agent read stats must cover the seeded tools");
      return result;
    },
    // From here on in the order added: a case between others moves the logical clock of those after it, and their
    // results with it.
    "searchKnowledgePages (words in page text)": () => {
      const result = benchStore.searchKnowledgePages({ q: "synthetic digest" });
      if (!result.items.length || result.completeness.state !== "complete")
        throw new Error("The page search benchmark must find the seeded pages completely.");
      return result;
    },
    // What most saves are: the only change waiting for the path projection is the Session just saved.
    "finalizeSession (changed files, no Knowledge waiting)": () => {
      const result = finalizeModuleRefactor("src/feature-9/index.ts");
      if (result.outcome !== "finalized" || !result.relatedOutstandingItems?.total || result.knowledgeToReview?.length)
        throw new Error("The finalize with no Knowledge waiting must return related items and no Knowledge to review.");
      return result;
    },
    // The last case of these stores: the page it asks for would change what the cases before it read.
    "getKnowledgePageContext (never written, read on)": () => {
      const page = { projectRoot: betaRoot, slug: "architecture" };
      const first = benchStore.getKnowledgePageContext(page);
      const next = benchStore.getKnowledgePageContext({ ...page, cursor: first.reviewToken });
      if (!next.sessions?.length) throw new Error(`The read on must return older Sessions, not ${next.outcome}.`);
      return next;
    },
    ...daily.cases,
    "listProjectDataCounts (each project's Sessions, Knowledge and pages)": () => benchStore.listProjectDataCounts(),
    "previewProjectDataExport (one project's counts, left-out links and edited reports)": () =>
      benchStore.previewProjectDataExport({ projectIds: [newestAlpha.projectId] }),
    "getReportPage year": () => benchStore.getReportPage({ language: "zh-TW", period: "year", date: "2026-03-11" }),
    "getReportList year (each list's first page)": () => reportListPages(benchStore, {}),
    "getReportList year (evidence of a rare text)": () => reportListPages(benchStore, { evidenceQuery: "zzqxnomatch" }),
  };

  const everyProject = { projectIds: benchStore.listProjects().map((project) => project.id) };
  const projectDataBundle = benchStore.exportProjectData(everyProject);
  // Heavy cases copy or read the whole file, and the other cases write into benchStore, so the heavy cases run on a
  // byte copy taken here, after seeding and before any case: the same file with or without --backup-worker-only.
  withBenchConnection(databasePath, (connection) => connection.exec("PRAGMA wal_checkpoint(TRUNCATE)"));
  const heavyDatabasePath = join(root, "bench-heavy.sqlite");
  copyFileSync(databasePath, heavyDatabasePath);
  const heavyStore = createStore(heavyDatabasePath);
  const heavyDatabaseBytes = () => statSync(heavyDatabasePath).size;
  const exportDirectory = join(root, "export");
  const resetHeavyOutputs = () => {
    rmSync(join(root, "backups"), { recursive: true, force: true });
    rmSync(exportDirectory, { recursive: true, force: true });
    mkdirSync(exportDirectory);
  };
  // The SQLite work a backup cannot avoid, on the same file and the same disk: VACUUM INTO and a quick_check of the
  // copy, through a plain connection. Timed next to every createBackup run, so the runner's speed moves both.
  const referenceDirectory = join(root, "reference-backup");
  const rawBackupMs = () => {
    rmSync(referenceDirectory, { recursive: true, force: true });
    mkdirSync(referenceDirectory);
    const copyPath = join(referenceDirectory, "copy.sqlite");
    const started = performance.now();
    const source = new DatabaseSync(heavyDatabasePath, { readOnly: true });
    try {
      source.prepare("VACUUM INTO ?").run(copyPath);
    } finally {
      source.close();
    }
    const copy = new DatabaseSync(copyPath, { readOnly: true });
    try {
      copy.prepare("PRAGMA quick_check").get();
    } finally {
      copy.close();
    }
    return performance.now() - started;
  };
  // Fixed work that neither the product nor the fixture moves, of the kind an import spends its time on: rows written
  // and read as JSON, kept in a database and hashed.
  const fixedRows = Array.from({ length: 20_000 }, (_, index) => ({
    id: `row-${index}`,
    title: `Fictional title ${index}`,
    summary: "A fictional sentence about a lantern. ".repeat(8),
    files: ["src/a.ts", "src/b.ts"],
  }));
  const fixedWorkMs = () => {
    const started = performance.now();
    const memory = new DatabaseSync(":memory:");
    try {
      memory.exec("CREATE TABLE t (id TEXT PRIMARY KEY, body TEXT)");
      const insert = memory.prepare("INSERT INTO t VALUES (?, ?)");
      for (const row of fixedRows) insert.run(row.id, JSON.stringify(row));
      const hash = createHash("sha256");
      for (const { body } of memory.prepare("SELECT body FROM t ORDER BY id").iterate())
        hash.update(JSON.stringify(JSON.parse(String(body))));
      hash.digest("hex");
    } finally {
      memory.close();
    }
    return performance.now() - started;
  };
  const { createApiHandler } = await import(
    pathToFileURL(join(repositoryRoot, "apps", "server", "dist", "server.js")).href
  );
  const workerClientModule =
    backupWorkerMode === "worker"
      ? await import(pathToFileURL(join(repositoryRoot, "apps", "server", "dist", "backup-worker-client.js")).href)
      : undefined;
  const BackupWorkerClient = workerClientModule?.BackupWorkerClient;
  // The client is built as start-api builds it (no explicit idle timeout), so the bench measures production's idle policy.
  const backupWorkerIdleTimeoutMs = workerClientModule?.DEFAULT_IDLE_TIMEOUT_MS;
  const backgroundStore = BackupWorkerClient
    ? new BackupWorkerClient(heavyDatabasePath, {}, LATEST_SCHEMA_VERSION)
    : undefined;
  const coldStartWorkers = new Set();
  const coldStartWorkerClosures = new Set();
  function runColdStartWorker(operation) {
    const worker = new BackupWorkerClient(heavyDatabasePath, {}, LATEST_SCHEMA_VERSION, { idleTimeoutMs: 0 });
    coldStartWorkers.add(worker);
    const result = operation(worker);
    const closeWorker = () => {
      const closing = worker.close().finally(() => coldStartWorkers.delete(worker));
      coldStartWorkerClosures.add(closing);
      void closing.then(
        () => coldStartWorkerClosures.delete(closing),
        () => coldStartWorkerClosures.delete(closing),
      );
    };
    void result.then(closeWorker, closeWorker);
    return result;
  }
  async function waitForColdStartWorkersClosed() {
    while (coldStartWorkerClosures.size > 0) {
      await Promise.allSettled([...coldStartWorkerClosures]);
    }
  }
  const coldStartBackgroundStore = BackupWorkerClient
    ? {
        createBackup: () => runColdStartWorker((worker) => worker.createBackup()),
        backupIfDue: () => runColdStartWorker((worker) => worker.backupIfDue()),
        exportTo: (target) => runColdStartWorker((worker) => worker.exportTo(target)),
        exportProjectData: (scope, target) => runColdStartWorker((worker) => worker.exportProjectData(scope, target)),
        previewProjectDataImport: (upload) => runColdStartWorker((worker) => worker.previewProjectDataImport(upload)),
        importProjectData: (upload) => runColdStartWorker((worker) => worker.importProjectData(upload)),
        async close() {
          await Promise.all([...coldStartWorkers].map((worker) => worker.close()));
          await waitForColdStartWorkersClosed();
        },
      }
    : undefined;
  const benchmarkServer = createServer(
    createApiHandler(heavyStore, {
      ...(backgroundStore ? { backgroundStore } : {}),
    }),
  );
  await new Promise((resolve, reject) => {
    benchmarkServer.once("error", reject);
    benchmarkServer.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const benchmarkAddress = benchmarkServer.address();
  if (!benchmarkAddress || typeof benchmarkAddress === "string") {
    throw new Error("The synthetic benchmark API did not expose a TCP address.");
  }
  const benchmarkBaseUrl = `http://127.0.0.1:${benchmarkAddress.port}`;
  let coldStartServer;
  let coldStartBaseUrl;
  if (coldStartBackgroundStore) {
    coldStartServer = createServer(createApiHandler(heavyStore, { backgroundStore: coldStartBackgroundStore }));
    await new Promise((resolve, reject) => {
      coldStartServer.once("error", reject);
      coldStartServer.listen(0, "127.0.0.1", resolve);
    });
    const coldStartAddress = coldStartServer.address();
    if (!coldStartAddress || typeof coldStartAddress === "string") {
      throw new Error("The cold-start synthetic benchmark API did not expose a TCP address.");
    }
    coldStartBaseUrl = `http://127.0.0.1:${coldStartAddress.port}`;
  }
  closeBenchmarkApi = async () => {
    if (benchmarkApiClosed) return;
    benchmarkApiClosed = true;
    const closeServer = (server) =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve(undefined)));
      });
    await closeServer(benchmarkServer);
    if (coldStartServer) await closeServer(coldStartServer);
    await backgroundStore?.close();
    await coldStartBackgroundStore?.close();
  };

  const makeHeavyCases = (baseUrl, probeHealth) => ({
    createBackup: () => runHeavyApiClient(baseUrl, "/api/backups", "{}", sessionCount, probeHealth),
    "exportTo (whole database)": () => runHeavyApiClient(baseUrl, "/api/export", "{}", sessionCount, probeHealth),
    "exportProjectData (all projects)": () =>
      runHeavyApiClient(baseUrl, "/api/export", JSON.stringify(everyProject), sessionCount, probeHealth),
    "previewProjectDataImport (all projects)": () =>
      runHeavyApiClient(
        baseUrl,
        "/api/import/preview",
        JSON.stringify({ bundle: projectDataBundle }),
        sessionCount,
        probeHealth,
      ),
    "importProjectData (all projects, already present)": () =>
      runHeavyApiClient(
        baseUrl,
        "/api/import",
        JSON.stringify({ bundle: projectDataBundle }),
        sessionCount,
        probeHealth,
      ),
  });
  const heavyCases = makeHeavyCases(benchmarkBaseUrl, false);
  const heavyHealthCases = makeHeavyCases(benchmarkBaseUrl, true);
  const coldStartHeavyCases = coldStartBaseUrl ? makeHeavyCases(coldStartBaseUrl, false) : {};
  const heavyRuns = 10;
  // A read answers from the projections of its store: each case finds them current, as after a sweep that has had time.
  const caseStores = [
    benchStore,
    backlogStore,
    threadStore,
    weightedStore,
    knowledgeReviewStore,
    worstText.store,
    distinctPaths.store,
    attentionKnowledge.store,
  ];
  const settleCaseStores = () => caseStores.forEach(settleProjections);
  let architectureRequested = false;
  const beforeEachRun = {
    ...Object.fromEntries(Object.keys(cases).map((name) => [name, settleCaseStores])),
    ...Object.fromEntries(Object.keys(daily.cases).map((name) => [name, daily.before])),
    "finalizeSession (changed files, Knowledge review)": seedFreshReviewKnowledge,
    "requestKnowledgeCandidates selection": resetBacklogRequests,
    "getContext with knowledge backlog (cold token)": () => {
      settleProjections(backlogStore);
      prepareColdBacklogRead();
    },
    "first read after 5,000 dirty documents": () => {
      settleProjections(reindexStore);
      markSessionsDirty();
    },
    "getKnowledgePageContext (never written, read on)": () => {
      // Once: every request is kept on its own, so another before each run would be another row of the answer.
      if (!architectureRequested)
        benchStore.requestKnowledgePageUpdate({ projectRoot: betaRoot, slug: "architecture" });
      architectureRequested = true;
      settleProjections(benchStore);
    },
    "getMcpRuntimeStatus (286 expired leases)": seedExpiredLeases,
    "registerMcpProcess (286 expired leases)": seedExpiredLeases,
    createBackup: resetHeavyOutputs,
    "exportTo (whole database)": resetHeavyOutputs,
    "importProjectData (all projects, already present)": resetHeavyOutputs,
  };

  // Cases whose run changes the data it reads, so a second run is not the same case: the finalize cases add a Session,
  // `requestKnowledgeCandidates` and the two `agentReview` snapshots add a request with a new id, the first read after dirty
  // documents clears them. `--verify-cold` does
  // not compare them from a new instance (their cold value is still measured).
  const consumesItsData = new Set([
    ...Object.keys(daily.cases),
    "finalizeSession (related pending reminder)",
    "finalizeSession (changed files, Knowledge review)",
    "finalizeSession (changed files, no Knowledge waiting)",
    "finalizeSession (knowledge page reminder)",
    "MCP guarded finalize (schema check)",
    "requestKnowledgeCandidates selection",
    "first read after 5,000 dirty documents",
    "agentReview (500 pending decisions: snapshot, first context page)",
    "agentReview (200 possibly stale Knowledge: snapshot, first context page)",
  ]);

  // Milliseconds gate only what no work count can: the heavy operations' totals, health and event loop (no SQL
  // statements to count, so they keep their time until an in-process measure exists), the MCP runtime's file and lease
  // handling, and the overlap scorer's JavaScript. Every other read is judged by its work (`--work`, work-baseline.json;
  // docs/testing.md, "讀取工作量"); its time is still measured and printed, not gated.
  const limitsMs = {
    "getMcpRuntimeStatus (cached identity)": 50,
    "getMcpRuntimeStatus (286 expired leases)": 100,
    "registerMcpProcess (286 expired leases)": 100,
    "knowledgeCandidateOverlaps (30 candidates, 500 Knowledge)": 150,
    // The operations of createBackup, the project data export and the two imports are gated by operationReferences; their
    // limits here hold their health probes only.
    createBackup: 300,
    "exportTo (whole database)": 300,
    "exportProjectData (all projects)": 360,
    "previewProjectDataImport (all projects)": 1500,
    "importProjectData (all projects, already present)": 1500,
  };
  // An operation gated by its per-round ratio to reference work timed next to it in the same round, because
  // runner speed varies more than a fixed limit can absorb (docs/testing.md, the createBackup row). The ratio cannot see
  // the file grow: --work gates that.
  // A ratio is read as one statistic of the rounds. Against fixed work it is the median (of 10 sorted ratios the 6th):
  // on a busy runner single rounds spread far around it, so a p90 would sit at the limit. A limit holds where
  // highest normal < limit < lowest known-slow. 3.2 and 17 wait for the user's approval; limitsMs keeps holding the
  // health probes of these cases.
  const overFixedWork = (ratio) => ({ reference: fixedWorkMs, statistic: "median", ratio });
  const operationReferences = {
    createBackup: { reference: rawBackupMs, statistic: "p90", ratio: 1.5 },
    "exportProjectData (all projects)": overFixedWork(3.2),
    "previewProjectDataImport (all projects)": overFixedWork(17),
    "importProjectData (all projects, already present)": overFixedWork(17),
  };
  // The heavy fixture the backup copies, as --work seeds it (its size is in docs/testing.md). A change that grows the file
  // (a redundant index, an FTS index left unmerged) makes every backup slower while the ratio above stays the same.
  const heavyDatabaseBytesLimit = 32 * 1024 * 1024;
  // The write transaction a finalize holds, which blocks every other writer. Its time is reported, not gated: its work
  // is, here by the work baseline (--work: the rows it writes exactly, its VM steps) and by the scale bench at every
  // tier (docs/testing.md, "寫入成本").
  const reportedTransactions = new Set([
    "finalizeSession (related pending reminder)",
    "finalizeSession (changed files, Knowledge review)",
    "finalizeSession (changed files, no Knowledge waiting)",
  ]);
  // A stall guard well above the usual event-loop block on CI, not a speed claim (docs/testing.md).
  const eventLoopBlockLimitMs = 100;

  if (workMode) {
    const heavyBytes = heavyDatabaseBytes();
    console.log(`Heavy database (createBackup, exportTo): ${heavyBytes} bytes, limit ${heavyDatabaseBytesLimit}.`);
    if (checkMode && heavyBytes > heavyDatabaseBytesLimit) {
      console.error(`FAIL heavy database ${heavyBytes} bytes > ${heavyDatabaseBytesLimit}`);
      process.exitCode = 1;
    }
    const { CONNECTION_IDENTITY_SQL } = await import(
      pathToFileURL(join(benchRoot, "packages", "storage", "dist", "data-revision-cache.js")).href
    );
    const { contextHash } = await import(
      pathToFileURL(join(benchRoot, "packages", "storage", "dist", "projector", "knowledge-waiting.js")).href
    );
    // Work the probe could not count fails the run, every case listed, before any baseline is read or written. Every
    // case runs under --case too, so the selected one measures what the full run measures (measureWork).
    // What a result or the seed must not see: the fixture's root, whose name is random and whose padding follows the
    // length of the temporary directory (lib/work-baseline.mjs, fixtureRoot), and the temporary directory itself.
    /** @type {Array<[string, string]>} */
    const placeholders = [
      [root, "<root>"],
      [fixtureDirectory, "<fixture>"],
    ];
    const fixture = fixtureHash(root, placeholders, contextHash);
    console.log(`(fixture) ${fixture}`);
    const sitesPath = valueOf("sites");
    // The scan needs the TypeScript compiler, which a copy of this directory runs without.
    const callSites =
      (checkMode || sitesPath) && repositoryRoot === benchRoot
        ? observeCallSites({
            scan: (await import("./lib/call-sites.mjs")).scanCallSites(),
            entries: WorkIntelligenceStore,
          })
        : undefined;
    const caseOptions = (name, run) => ({
      run,
      before: beforeEachRun[name],
      probe: callSites
        ? (measuredRun) => withProcessReadProbe(() => callSites.watch(DatabaseSync.prototype, measuredRun))
        : withProcessReadProbe,
      connectionMark,
      setAppliesToBudgetProbe,
      clearAppliesToCaches,
      advance: () => databaseFiles(root).forEach(advanceDataRevision),
      placeholders,
    });
    const coldPairs = new Map();
    const { measured, uncounted } = await measureWork({
      cases,
      only: benchmarkCaseFilter,
      measure: async (name, run) => {
        if (!verifyCold) return measureCaseWork(caseOptions(name, run));
        const pair = await measureColdPair({
          ...caseOptions(name, run),
          identitySql: CONNECTION_IDENTITY_SQL,
          renew: renewStores,
        });
        coldPairs.set(name, pair);
        return pair.advanced;
      },
    });
    if (verifyCold) {
      const checked = [...coldPairs].filter(([name]) => !consumesItsData.has(name));
      const differing = checked.flatMap(([name, pair]) => coldDifferences(name, pair));
      for (const line of differing) console.error(`NOT COLD ${line}`);
      console.log(
        `Cold check: ${checked.length} cases measure the same after advancing data_revision as from a new instance (${trackedStores.length} stores renewed), ${differing.length} differences; ${consumesItsData.size} cases that change the data they read are not compared.`,
      );
      // The identity a cursor binds is a constant of the connection, read once by the new instance: a cost of the
      // connection, not of the data, so it is taken out of both sides above and listed here.
      const identityReads = checked.flatMap(([name, pair]) =>
        pair.renewed.identity === undefined
          ? []
          : [[name, pair.renewed.identity.executions, pair.renewed.connections ?? 0]],
      );
      const opened = checked.filter(([, pair]) => (pair.advanced.connections ?? 0) > 0).map(([name]) => name);
      console.log(
        `Connection identity (one-time, taken out of both sides): ${identityReads.length} cases read it on the new instance, at most once on each connection they newly opened; ${opened.length} cases open a connection on the advanced instance too${opened.length ? ` (${opened.join(", ")})` : ""}.`,
      );
      for (const [name, executions, connections] of identityReads)
        console.log(`  identity ${executions} of ${connections} new connection(s): ${name}`);
      if (differing.length > 0) process.exitCode = 1;
    }
    if (callSites && sitesPath) writeFileSync(sitesPath, `${JSON.stringify(callSites.observed(), null, 2)}\n`);
    if (callSites && checkMode && !benchmarkCaseFilter) {
      const problems = observationProblems("work", callSites.observed(), readCallSiteLists());
      for (const problem of problems) console.error(`FAIL ${problem}`);
      if (problems.length > 0) process.exitCode = 1;
      else console.log("Call-site check passed.");
    }
    const emitPath = valueOf("emit");
    if (emitPath) writeFileSync(emitPath, `${JSON.stringify({ fixture, cases: measured }, null, 2)}\n`);
    if (benchmarkCaseFilter && !Object.hasOwn(cases, benchmarkCaseFilter))
      throw new Error(`No work case matched --case=${caseFilter}.`);
    if (uncounted.length > 0) {
      throw new Error(`The work probe could not count ${uncounted.length} statement(s):\n${uncounted.join("\n")}`);
    }
    const ledger = readBaseline(baselinePath);
    printWork(measured, ledger);
    if (updateMode) {
      const updated = planLedgerUpdate({
        args,
        repo: benchRoot,
        ledger,
        measured,
        clock,
        fixture: { fixture, sessions: sessionCount },
      });
      if (updated.ledger === undefined) {
        for (const refusal of updated.refusals) console.error(`REFUSED ${refusal}`);
        process.exitCode = 1;
      } else {
        writeLedger(baselinePath, updated.ledger);
        console.log(`Appended the events of ${Object.keys(measured).length} measured cases to ${baselinePath}.`);
      }
    } else if (checkMode) {
      const failures = checkAgainstLedger(ledger, measured, {
        clock,
        fixture: { fixture, sessions: sessionCount },
        only: benchmarkCaseFilter,
      });
      for (const failure of failures) console.error(`FAIL ${failure}`);
      if (failures.length > 0) process.exitCode = 1;
      else console.log(`Work ledger check passed (${Object.keys(measured).length} cases, Node ${process.version}).`);
    }
  }

  const results = [];
  // Heavy cases run first: run last, they were measured while the OS still wrote out the earlier cases' files.
  const benchmarkCases = backupWorkerOnly ? heavyCases : { ...heavyCases, ...cases };
  const selectedCases = Object.entries(benchmarkCases).filter(
    ([name]) =>
      !workMode &&
      (backupWorkerOnly || !checkMode || name in limitsMs || reportedTransactions.has(name)) &&
      (!benchmarkCaseFilter || name === benchmarkCaseFilter),
  );
  if (benchmarkCaseFilter && selectedCases.length === 0 && !workMode) {
    throw new Error(`No benchmark case matched --case=${caseFilter}.`);
  }
  // Shared CI runners occasionally stall a whole case, so a failing case is measured once more before the gate fails.
  const measureCase = async (name, run) => {
    const isHeavyCase = name in heavyCases;
    const caseRuns = isHeavyCase ? heavyRuns : runs;
    const databaseBytesBefore = isHeavyCase ? heavyDatabaseBytes() : undefined;
    beforeEachRun[name]?.();
    await run();
    const transactionObserver = reportedTransactions.has(name)
      ? observeWriteTransactionDurations(benchStore)
      : undefined;
    const samples = [];
    const transactionSamples = transactionObserver?.samples ?? [];
    const operationSamples = [];
    const verifiedOperationSamples = [];
    const eventLoopP90Samples = [];
    const eventLoopMaxSamples = [];
    const rssPeakSamples = [];
    const healthP90Samples = [];
    const healthProbeSamples = [];
    const reference = operationReferences[name];
    const referenceSamples = [];
    const pairedRatios = [];
    try {
      for (let index = 0; index < caseRuns; index += 1) {
        // The two sides take turns going first, so neither always reads the file the other just brought into cache.
        const referenceFirst = index % 2 === 0;
        if (reference && referenceFirst) referenceSamples.push(reference.reference());
        beforeEachRun[name]?.();
        if (isHeavyCase) {
          const measured = await measureProcessResources(run);
          if (reference && !referenceFirst) referenceSamples.push(reference.reference());
          if (reference) pairedRatios.push(measured.value.operationMs / referenceSamples[index]);
          samples.push(measured.value.operationMs);
          operationSamples.push(measured.value.operationMs);
          verifiedOperationSamples.push(measured.value.verifiedOperationMs);
          eventLoopP90Samples.push(measured.eventLoopP90Ms);
          eventLoopMaxSamples.push(measured.eventLoopMaxMs);
          rssPeakSamples.push(measured.rssPeakMb);
          beforeEachRun[name]?.();
          const healthRun = await heavyHealthCases[name]();
          healthP90Samples.push(healthRun.healthP90Ms);
          healthProbeSamples.push(healthRun.healthProbeCount);
        } else {
          const started = performance.now();
          await run();
          samples.push(performance.now() - started);
        }
      }
    } finally {
      transactionObserver?.restore();
    }
    if (reference) {
      const shown = (values) => values.map((value) => value.toFixed(2)).join(" ");
      console.log(
        `${name} paired rounds (reference first in even rounds): operation ms ${shown(operationSamples)}; reference ms ${shown(referenceSamples)}; ratio ${shown(pairedRatios)}; median ratio ${shown([[...pairedRatios].sort((a, b) => a - b)[Math.floor(caseRuns / 2)]])}`,
      );
    }
    samples.sort((a, b) => a - b);
    const p90Ms = Number(samples[Math.ceil(caseRuns * 0.9) - 1].toFixed(2));
    const result = {
      case: name,
      runs: caseRuns,
      medianMs: Number(samples[Math.floor(caseRuns / 2)].toFixed(2)),
      p90Ms,
      maxMs: Number(samples[caseRuns - 1].toFixed(2)),
      limitMs: limitsMs[name] ?? null,
      passed: checkMode ? limitsMs[name] === undefined || p90Ms <= limitsMs[name] : undefined,
    };
    if (transactionSamples.length > 0) {
      transactionSamples.sort((left, right) => left - right);
      Object.assign(result, {
        transactionMedianMs: Number(transactionSamples[Math.floor(transactionSamples.length / 2)].toFixed(2)),
        transactionP90Ms: Number(transactionSamples[Math.ceil(transactionSamples.length * 0.9) - 1].toFixed(2)),
      });
    }
    if (isHeavyCase) {
      operationSamples.sort((a, b) => a - b);
      verifiedOperationSamples.sort((a, b) => a - b);
      eventLoopP90Samples.sort((a, b) => a - b);
      eventLoopMaxSamples.sort((a, b) => a - b);
      rssPeakSamples.sort((a, b) => a - b);
      healthP90Samples.sort((a, b) => a - b);
      const operationP90Ms = Number(operationSamples[Math.ceil(caseRuns * 0.9) - 1].toFixed(2));
      const healthP90Ms = Number(healthP90Samples[Math.ceil(caseRuns * 0.9) - 1].toFixed(2));
      const eventLoopBlockP90Ms = Number(eventLoopMaxSamples[Math.ceil(caseRuns * 0.9) - 1].toFixed(2));
      const eventLoopBlockMaxMs = Number(eventLoopMaxSamples[eventLoopMaxSamples.length - 1].toFixed(2));
      const eventLoopDelayP90Ms = Number(
        eventLoopP90Samples.sort((a, b) => a - b)[Math.ceil(caseRuns * 0.9) - 1].toFixed(2),
      );
      const p90Of = (values) =>
        Number([...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.9) - 1].toFixed(2));
      const pairedRatioMedian = reference
        ? Number([...pairedRatios].sort((a, b) => a - b)[Math.floor(caseRuns / 2)].toFixed(2))
        : undefined;
      const pairedRatioP90 = reference ? p90Of(pairedRatios) : undefined;
      const pairedRatio = reference?.statistic === "median" ? pairedRatioMedian : pairedRatioP90;
      const healthLimitMs = limitsMs[name];
      const operationLimitMs = reference ? null : healthLimitMs;
      const eventLoopLimitMs = eventLoopBlockLimitMs;
      const passed =
        healthP90Ms <= healthLimitMs &&
        (reference && pairedRatio !== undefined
          ? pairedRatio <= reference.ratio
          : operationP90Ms <= operationLimitMs) &&
        eventLoopBlockP90Ms <= eventLoopLimitMs;
      Object.assign(result, {
        operationMedianMs: Number(operationSamples[Math.floor(caseRuns / 2)].toFixed(2)),
        operationP90Ms,
        verifiedOperationMedianMs: Number(verifiedOperationSamples[Math.floor(caseRuns / 2)].toFixed(2)),
        verifiedOperationP90Ms: Number(verifiedOperationSamples[Math.ceil(caseRuns * 0.9) - 1].toFixed(2)),
        limitMs: operationLimitMs,
        operationLimitMs,
        ...(reference
          ? {
              referenceP90Ms: p90Of(referenceSamples),
              pairedRatioMedian,
              pairedRatioP90,
              pairedRatioStatistic: reference.statistic,
              pairedRatioLimit: reference.ratio,
            }
          : {}),
        healthP90Ms,
        healthLimitMs,
        eventLoopDelayP90Ms,
        eventLoopBlockP90Ms,
        eventLoopBlockMaxMs,
        eventLoopLimitMs,
        healthProbeCountMedian: Number(healthProbeSamples.sort((a, b) => a - b)[Math.floor(caseRuns / 2)]),
        rssPeakMaxMb: rssPeakSamples.at(-1),
        databaseBytes: databaseBytesBefore,
        passed: checkMode ? passed : undefined,
      });

      if (coldStartHeavyCases[name]) {
        const coldStartOperationSamples = [];
        for (let index = 0; index < caseRuns; index += 1) {
          beforeEachRun[name]?.();
          const coldStartRun = await coldStartHeavyCases[name]();
          coldStartOperationSamples.push(coldStartRun.operationMs);
          await waitForColdStartWorkersClosed();
        }
        coldStartOperationSamples.sort((a, b) => a - b);
        Object.assign(result, {
          coldStartOperationMedianMs: Number(coldStartOperationSamples[Math.floor(caseRuns / 2)].toFixed(2)),
          coldStartOperationP90Ms: Number(coldStartOperationSamples[Math.ceil(caseRuns * 0.9) - 1].toFixed(2)),
          coldStartOperationMaxMs: Number(coldStartOperationSamples.at(-1).toFixed(2)),
        });
      }
    }
    return result;
  };
  for (const [name, run] of selectedCases) {
    results.push(await measureCase(name, run));
  }
  if (checkMode && !workMode) {
    for (const [index, result] of results.entries()) {
      if (result.passed) continue;
      const remeasured = await measureCase(result.case, benchmarkCases[result.case]);
      console.warn(
        `Re-measured ${result.case} after a failed first pass: ${remeasured.passed ? "passed" : "failed again"} (first p90 ${result.operationP90Ms ?? result.p90Ms} ms, second p90 ${remeasured.operationP90Ms ?? remeasured.p90Ms} ms).`,
      );
      results[index] = { ...remeasured, remeasured: true, firstPassP90Ms: result.operationP90Ms ?? result.p90Ms };
    }
  }
  if (backgroundStore && !workMode) {
    const processRssBeforeAutoBackupMb = Number((process.memoryUsage.rss() / 1024 / 1024).toFixed(1));
    const automaticBackup = await measureProcessResources(() => backgroundStore.backupIfDue());
    await new Promise((resolve) => setTimeout(resolve, backupWorkerIdleTimeoutMs + 250));
    const workerIdleRssMb = Number((process.memoryUsage.rss() / 1024 / 1024).toFixed(1));
    console.log("Backup worker RSS (synthetic automatic backup):", {
      processRssBeforeAutoBackupMb,
      autoBackupRssBeforeMb: automaticBackup.rssBeforeMb,
      automaticBackupPeakRssMb: automaticBackup.rssPeakMb,
      afterWorkerIdleRssMb: workerIdleRssMb,
      idleDeltaMb: Number((workerIdleRssMb - processRssBeforeAutoBackupMb).toFixed(1)),
      workerIdleTimeoutMs: backupWorkerIdleTimeoutMs,
    });
  }
  if (!workMode) {
    console.log(
      "Heavy cases: operationMedianMs/P90Ms (gated) end at the response's last byte; verifiedOperationMedianMs/P90Ms also include the client's concat, toString, JSON.parse and shape checks (the pre-1.6.45 metric).",
    );
    console.table(results);
  }
  if (checkMode && !workMode) {
    const failures = results.filter((result) => !result.passed);
    if (failures.length > 0) {
      console.error(
        `Performance regression gate failed: ${failures
          .map((result) =>
            result.operationP90Ms === undefined
              ? `${result.case} p90 ${result.p90Ms} ms > ${result.limitMs} ms`
              : `${result.case} health p90 ${result.healthP90Ms}/${result.healthLimitMs} ms, operation p90 ${result.operationP90Ms}/${result.operationLimitMs ?? "-"} ms${result.pairedRatioP90 === undefined ? "" : `, paired ratio ${result.pairedRatioStatistic} ${result.pairedRatioStatistic === "median" ? result.pairedRatioMedian : result.pairedRatioP90}/${result.pairedRatioLimit}`}, event-loop blocking p90 ${result.eventLoopBlockP90Ms}/${result.eventLoopLimitMs} ms`,
          )
          .join("; ")}`,
      );
      process.exitCode = 1;
    } else {
      console.log(
        backupWorkerOnly
          ? `Backup worker gate passed (${backupWorkerMode}, ${sessionCount} synthetic sessions; operation totals were timed without probes, while health was probed every 10 ms in a separate pass; event-loop p90 limit ${eventLoopBlockLimitMs} ms).`
          : `Performance regression gate passed (${sessionCount} synthetic sessions; operation totals and continuous health probes used separate passes; event-loop p90 limit ${eventLoopBlockLimitMs} ms).`,
      );
    }
  }
  await closeBenchmarkApi();
  heavyStore.close();
  worstText.store.close();
  worstTextDatabase.close();
  reviewStore.close();
  knowledgeReviewStore.close();
  distinctPaths.store.close();
  attentionKnowledge.store.close();
  reindexStore.close();
  weightedStore.close();
  backlogStore.close();
  threadStore.close();
  overlapDatabase.close();
  benchStore.close();
} finally {
  try {
    await closeBenchmarkApi();
  } catch (error) {
    console.error(`Synthetic benchmark API cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
  try {
    store.close();
  } catch {
    // Already closed.
  }
  rmSync(getMcpRuntimeDirectory(join(root, "synthetic-runtime")), { recursive: true, force: true });
  rmSync(fixtureDirectory, { recursive: true, force: true });
}
