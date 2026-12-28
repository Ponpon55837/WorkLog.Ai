import { Buffer } from "node:buffer";
import { fork } from "node:child_process";
import console from "node:console";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { endianness, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { addAnswerControls } from "./lib/answer-controls.mjs";
import { CASE_SHAPE, casesWithoutAnswers, judgeAnswers, readAnswerCosts } from "./lib/answer-costs.mjs";
import {
  GRAPH_PAGE_SIZE,
  PAGE,
  answerCases,
  controlCases,
  measureAnswer,
  measureControlShapes,
} from "./lib/answer-shapes.mjs";
import { observeCallSites } from "./lib/call-site-observer.mjs";
import { observationProblems, readCallSiteLists } from "./lib/call-site-lists.mjs";
import {
  CALL_SAMPLE,
  callSample,
  finalizeInput,
  prepareFinalizeReferences,
  reviewDataState,
  snapshotStatements,
  splitCall,
  statementsSince,
} from "./lib/finalize-call.mjs";
import { derivedStorage, derivedStorageProblems, readRegisteredStorage } from "./lib/derived-storage.mjs";
import { SCALE_SEED, generateScaleDatabase } from "./lib/synthetic-scale.mjs";
import { projectionSettler } from "./lib/settle-projections.mjs";
import { liveViolations, readKnownViolations, repositoryTolerance } from "./lib/work-gates.mjs";
import {
  acceptanceProblems,
  caseSetProblems,
  evaluateScale,
  jobCaseProblems,
  jobTierProblems,
  owedTiers,
  requiredScaleItems,
} from "./lib/scale-gates.mjs";
import { engine, fixtureRoot, pinClock, seedRandomUuids } from "./lib/work-baseline.mjs";

const args = process.argv.slice(2);
const checkMode = args.includes("--check");
const tierArgument = args.find((argument) => argument.startsWith("--tier="))?.slice("--tier=".length) ?? "S,M";
const tiers = tierArgument.split(",").filter(Boolean);
const childTier = args.find((argument) => argument.startsWith("--child-tier="))?.slice("--child-tier=".length);
const caseFilter = args.find((argument) => argument.startsWith("--case="))?.slice("--case=".length);
const REPORT_BEGIN = "=====BEGIN SCALE REPORT JSON=====";
const REPORT_END = "=====END SCALE REPORT JSON=====";
const reportArgument = args.find((argument) => argument.startsWith("--report="))?.slice("--report=".length);
const runsArgument = Number(args.find((argument) => argument.startsWith("--runs="))?.slice("--runs=".length) ?? 15);
const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const scaleCasesPath = join(fileURLToPath(new URL(".", import.meta.url)), "scale-cases.json");
const knownViolationsPath = join(fileURLToPath(new URL(".", import.meta.url)), "scale-known-violations.json");

const caseProblems = jobCaseProblems(process.env.GITHUB_JOB, caseFilter);
if (caseProblems.length > 0) throw new Error(caseProblems.join("\n"));
if (tiers.some((tier) => !["S", "M", "L"].includes(tier))) throw new Error("--tier takes S, M and L, comma separated.");
// Growth is judged from S: without it a check would pass on the few gates that read one tier.
if (checkMode && !tiers.includes("S")) throw new Error("--check needs tier S beside the others, e.g. S,L.");
if (!Number.isSafeInteger(runsArgument) || runsArgument < 3)
  throw new Error("--runs must be an integer of at least 3.");

const { budgetRows, budgetViolation, vmStepsAvailable, withReadProbe, WorkIntelligenceStore } = await import(
  pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href
);
const { DERIVED_TABLES } = await import(
  pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "projector", "derived-tables.js")).href
);
const { AGENT_ANSWER_CHARACTERS, KEYSET_CURSOR_SHAPES, itemWeight, listFrameLength } = await import(
  pathToFileURL(join(repositoryRoot, "packages", "core", "dist", "index.js")).href
);

const SLOW_CASE_MS = 1000;
const SLOW_CASE_RUNS = 5;
const SMALL_GRAPH_PAGE_SIZE = 6;

function percentile(sorted, fraction) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
}

function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return { median: percentile(sorted, 0.5), p90: percentile(sorted, 0.9), runs: sorted.length };
}

function round(value, digits = 2) {
  return Number(value.toFixed(digits));
}

const NON_EMPTY = {
  "sessions.list": (result) => result.items.length > 0,
  "sessions.list (page 40)": (result) => result.items.length > 0,
  "sessions.list (all projects)": (result) => result.items.length > 0,
  // Narrow filters over every project. A value that matches nothing is the worst case: the read walks the whole index.
  "sessions.cursor (all projects, voided only)": (result) => result.items.length > 0,
  "sessions.cursor (all projects, rare Agent)": (result) => result.outcome === "sessions" && result.items.length === 0,
  "sessions.cursor (all projects, commit)": (result) => result.outcome === "sessions",
  "sessions.list (query)": (result) => result.items.length > 0,
  "session.detail": (result) => result.events.length > 0,
  "knowledge.list": (result) => result.items.length > 0,
  "knowledge.search.compact": (result) => result.items.length > 0,
  "knowledge.history": (result) => result.history.items.length > 0,
  "outstanding.list": (result) => result.items.length > 0,
  "outstanding.walk (next page)": (result) => result.outcome === "outstanding_items" && result.items.length > 0,
  "cleanup.requests (next page)": (result) =>
    result.outcome === "outstanding_cleanup_requests" && result.items.length > 0,
  "synthesis.requests (next page)": (result) =>
    result.outcome === "report_synthesis_requests" && result.items.length > 0,
  "backfill.requests (next page)": (result) =>
    result.outcome === "metadata_backfill_requests" && result.items.length > 0,
  "agentReads.list": (result) => result.items.length > 0,
  "graph (first page)": (result) => result.nodes.length > 0 && result.edges.length > 0,
  // The walk resumes where the first page stopped, so the next page lists nodes the first page did not.
  "graph (next page)": (result, context) =>
    result.cursor !== undefined && result.nodes.some((node) => !context.firstGraphNodeIds.has(node.id)),
  "graph (path search)": (result) => result.found === true && result.steps.length > 0,
  // The smallest project beside the largest: its pages cost what its own rows cost, whatever the other projects hold.
  "graph (smallest project, first page)": (result) => result.nodes.length > 0 && result.edges.length > 0,
  "graph (smallest project, next page)": (result) => result.cursor !== undefined && result.nodes.length > 0,
  "fileHistory (hot file)": (result) => result.files.length > 0 && result.knowledge.length > 0,
  "fileHistory (cold file)": (result) => result.files.length > 0,
  "hotspots (all time)": (result) => result.items.length > 0 && result.completeness.state === "complete",
  "hotspots (date range)": (result) => result.items.length > 0 && result.completeness.state === "complete",
  "timeline (month)": (result) => result.sessions.length > 0,
  "timeline (year)": (result) => result.sessions.length > 0,
  attention: (result) => result.items.length > 0,
  "dashboard.summary": (result) => result.finalizedSessions > 0,
  "knowledgePages.list": (result) => result.items.length > 0,
  "knowledgePages.cursor": (result) => result.items.length > 0 && result.totals?.pages > 0,
  "knowledgePage.versions": (result) => result.versions.length > 0,
  "knowledgePage.versionCount": (result) => result.versionCount > 0,
  "knowledgePage.context": (result) => result.sessions.length > 0,
  "getContext (task)": (result) => result.relevant.knowledge.length > 0 && result.pendingOutstandingItemsTotal > 0,
  recall: (result) => result.hits.length > 0,
  "recall (20 paths)": (result) => result.hits.length > 0,
  relatedWork: (result) => result.items.length > 0,
  "report (year)": (result) => result.sessions.length > 0,
  "candidates.context": (result) => result.sessions.length > 0,
  "agentReview.pending": (result) => result.projects.length > 0,
};

function checkResult(entry, result, context) {
  const outcome = result?.outcome;
  if (result === undefined || outcome === "skipped" || outcome === "not_found" || outcome === "rejected") {
    throw new Error(`Case "${entry.name}" did not return data (${String(outcome)}).`);
  }
  if (!entry.nonEmpty(result, context))
    throw new Error(`Case "${entry.name}" returned an empty result or the wrong page, so it measured nothing.`);
}

function buildCases(context) {
  const { store, refs } = context;
  const big = refs.projects[0];
  // The reads whose cost follows their answer are asked in several shapes (lib/answer-shapes.mjs); each case is one.
  const answers = answerCases(store, refs);
  const graphFirst = store.getGraph({ projectId: big.id, pageSize: GRAPH_PAGE_SIZE });
  if (!graphFirst.nextCursor) throw new Error("The graph benchmark needs a second page; the first page had no cursor.");
  context.firstGraphNodeIds = new Set(graphFirst.nodes.map((node) => node.id));
  const smallest = refs.projects.at(-1);
  const smallestPath = store.listSessionsPage({ projectId: smallest.id, limit: 1 }).items[0].changedFiles[0];
  const smallFirst = store.getGraph({ projectId: smallest.id, pageSize: SMALL_GRAPH_PAGE_SIZE });
  if (!smallFirst.nextCursor) throw new Error("The smallest project's graph needs a second page.");
  // The MCP list's page: cut by the answer's characters (each item weighed as serialized), at most PAGE items.
  const answer = {
    capacity: AGENT_ANSWER_CHARACTERS,
    frame: (frame) => listFrameLength("outstanding_items", KEYSET_CURSOR_SHAPES.outstandingIds, frame),
    weigh: itemWeight,
  };
  const walkFirst = store.walkOutstandingItems({ projectId: big.id, limit: PAGE, budget: answer });
  if (walkFirst.completeness?.state !== "partial") throw new Error("The outstanding walk needs a second page.");
  // The synthetic file's cleanup requests are the largest project's (synthetic-scale.mjs).
  const requestAnswer = {
    capacity: AGENT_ANSWER_CHARACTERS,
    frame: (frame) => listFrameLength("outstanding_cleanup_requests", KEYSET_CURSOR_SHAPES.cleanupRequests, frame),
    weigh: itemWeight,
  };
  const requestsFirst = store.listOutstandingCleanupRequestsForAgent({
    projectId: big.id,
    limit: PAGE,
    budget: requestAnswer,
  });
  if (requestsFirst.completeness?.state !== "partial") throw new Error("The cleanup request list needs a second page.");
  // The synthesis and backfill requests are the second project's (synthetic-scale.mjs); the Agent weighs a request with
  // its sources counted.
  const requester = refs.projects[1];
  const countedAnswer = (outcome, shape) => ({
    capacity: AGENT_ANSWER_CHARACTERS,
    frame: () => listFrameLength(outcome, shape),
    weigh: (request) => itemWeight(request),
  });
  const synthesisAnswer = countedAnswer("report_synthesis_requests", KEYSET_CURSOR_SHAPES.synthesisRequests);
  const synthesisFirst = store.listReportSynthesisRequestsByCursor({
    projectId: requester.id,
    limit: PAGE,
    budget: synthesisAnswer,
  });
  if (synthesisFirst.completeness?.state !== "partial")
    throw new Error("The synthesis request list needs a second page.");
  const backfillAnswer = countedAnswer("metadata_backfill_requests", KEYSET_CURSOR_SHAPES.backfillRequests);
  const backfillFirst = store.listMetadataBackfillRequestsByCursor({
    projectId: requester.id,
    limit: PAGE,
    budget: backfillAnswer,
  });
  if (backfillFirst.completeness?.state !== "partial")
    throw new Error("The backfill request list needs a second page.");
  const cases = [
    {
      name: "sessions.list",
      budget: "sessions.list",
      items: PAGE,
      run: () => store.listSessionsPage({ projectId: big.id, trackedOnly: true, page: 1, pageSize: PAGE }),
    },
    {
      name: "sessions.list (page 40)",
      items: PAGE,
      run: () => store.listSessionsPage({ projectId: big.id, trackedOnly: true, page: 40, pageSize: PAGE }),
    },
    {
      name: "sessions.list (all projects)",
      items: PAGE,
      run: () => store.listSessionsPage({ trackedOnly: true, page: 1, pageSize: PAGE }),
    },
    {
      name: "sessions.cursor (all projects, voided only)",
      budget: "sessions.cursor (all projects, voided only)",
      items: PAGE,
      run: () => store.listSessionsByCursor({ trackedOnly: true, voided: "only" }, { limit: PAGE }),
    },
    {
      name: "sessions.cursor (all projects, rare Agent)",
      budget: "sessions.cursor (all projects, one Agent)",
      items: PAGE,
      run: () => store.listSessionsByCursor({ trackedOnly: true, agentClient: "absent-agent" }, { limit: PAGE }),
    },
    {
      name: "sessions.cursor (all projects, commit)",
      budget: "sessions.cursor (all projects, commit)",
      items: PAGE,
      run: () => store.listSessionsByCursor({ trackedOnly: true, commitSha: "abcdef1" }, { limit: PAGE }),
    },
    {
      name: "sessions.list (query)",
      items: PAGE,
      answer: answers["sessions.list (query)"],
    },
    {
      name: "session.detail",
      budget: "session.detail",
      items: 1,
      run: () => store.getSessionDetail(refs.wideSessionId),
    },
    {
      name: "knowledge.list",
      items: PAGE,
      run: () => store.searchKnowledge({ projectId: big.id, page: 1, pageSize: PAGE }),
    },
    {
      // Text search walks the newest matches by key and stops at the page's look-ahead row (#699 card 2).
      name: "knowledge.search.compact",
      budget: "knowledge.search.compact",
      items: PAGE,
      run: () => store.searchKnowledgeCompactForAgent({ projectId: big.id, query: "billing", limit: PAGE }),
    },
    {
      name: "knowledge.history",
      budget: "knowledge.history",
      // The newest 100 of the 150 audit rows plus the one feedback row of k-0-0.
      items: 101,
      run: () => store.getKnowledgeHistory({ projectRoot: big.root, knowledgeId: refs.knowledge0 }),
    },
    {
      name: "outstanding.list",
      budget: "outstanding.list",
      items: PAGE,
      run: () => store.listOutstandingItems({ projectId: big.id, status: "pending", page: 1, pageSize: PAGE }),
    },
    {
      // A cursor page reads its items and one look-ahead row through the walk index, and counts nothing.
      name: "outstanding.walk (next page)",
      budget: "outstanding.walk",
      items: PAGE,
      run: () =>
        store.walkOutstandingItems({
          projectId: big.id,
          limit: PAGE,
          budget: answer,
          cursor: walkFirst.completeness.nextCursor,
        }),
    },
    {
      // A cursor page of the cleanup requests reads its requests and one look-ahead row through
      // idx_outstanding_cleanup_requests_date and counts nothing (#699 card 2b).
      name: "cleanup.requests (next page)",
      budget: "cleanup.requests",
      items: PAGE,
      run: () =>
        store.listOutstandingCleanupRequestsForAgent({
          projectId: big.id,
          limit: PAGE,
          budget: requestAnswer,
          cursor: requestsFirst.completeness.nextCursor,
        }),
    },
    {
      // A cursor page of the report synthesis requests: one seek per status of the project through
      // idx_report_synthesis_requests_list, merged lazily; its requests and one look-ahead row, no count (#699 card 4).
      name: "synthesis.requests (next page)",
      budget: "synthesis.requests",
      items: PAGE,
      run: () =>
        store.listReportSynthesisRequestsByCursor({
          projectId: requester.id,
          limit: PAGE,
          budget: synthesisAnswer,
          cursor: synthesisFirst.completeness.nextCursor,
        }),
    },
    {
      // The same for the metadata backfill requests, through idx_metadata_backfill_requests_scope (#699 card 4).
      name: "backfill.requests (next page)",
      budget: "backfill.requests",
      items: PAGE,
      run: () =>
        store.listMetadataBackfillRequestsByCursor({
          projectId: requester.id,
          limit: PAGE,
          budget: backfillAnswer,
          cursor: backfillFirst.completeness.nextCursor,
        }),
    },
    {
      name: "agentReads.list",
      budget: "agentReads.list",
      items: PAGE,
      run: () => store.listAgentReads({ page: 1, pageSize: PAGE }),
    },
    {
      name: "graph (first page)",
      items: GRAPH_PAGE_SIZE,
      answer: answers["graph (first page)"],
    },
    {
      name: "graph (next page)",
      items: GRAPH_PAGE_SIZE,
      run: () => store.getGraph({ projectId: big.id, pageSize: GRAPH_PAGE_SIZE, cursor: graphFirst.nextCursor }),
    },
    {
      name: "graph (smallest project, first page)",
      items: GRAPH_PAGE_SIZE,
      run: () => store.getGraph({ projectId: smallest.id, pageSize: GRAPH_PAGE_SIZE }),
    },
    {
      name: "graph (smallest project, next page)",
      items: SMALL_GRAPH_PAGE_SIZE,
      run: () =>
        store.getGraph({ projectId: smallest.id, pageSize: SMALL_GRAPH_PAGE_SIZE, cursor: smallFirst.nextCursor }),
    },
    {
      name: "graph (path search)",
      items: 1,
      answer: answers["graph (path search)"],
    },
    {
      name: "fileHistory (hot file)",
      items: 10,
      answer: answers["fileHistory (hot file)"],
    },
    {
      name: "fileHistory (cold file)",
      items: 10,
      run: () => store.getFileHistory({ projectRoot: big.root, paths: [refs.coldPath] }),
    },
    { name: "hotspots (all time)", items: 20, run: () => store.getHotspots({ limit: 20 }) },
    {
      name: "hotspots (date range)",
      items: 20,
      answer: answers["hotspots (date range)"],
    },
    { name: "timeline (month)", items: 1, run: () => store.getTimeline({ from: "2026-03-01", to: "2026-03-31" }) },
    { name: "timeline (year)", items: 1, run: () => store.getTimeline({ from: "2026-01-01", to: "2026-12-31" }) },
    { name: "attention", items: PAGE, run: () => store.getAttention({}) },
    { name: "dashboard.summary", items: 1, run: () => store.getDashboardSummary() },
    { name: "knowledgePages.list", items: PAGE, run: () => store.listKnowledgePages({}) },
    { name: "knowledgePages.cursor", items: 20, run: () => store.listKnowledgePagesByCursor({}) },
    {
      name: "knowledgePage.versions",
      items: 50,
      budget: "knowledgePage.versions",
      run: () => store.listKnowledgePageVersions(refs.page0),
    },
    {
      // The delete confirmation's count: one row back, but it walks the page's whole history (10, 50 and 200 versions
      // at S, M and L), so its cost is the growth this case shows. It runs only when a person presses Delete.
      name: "knowledgePage.versionCount",
      items: 1,
      run: () => store.countKnowledgePageVersions(refs.page0),
    },
    {
      name: "knowledgePage.context",
      items: 1,
      run: () => store.getKnowledgePageContext({ projectRoot: big.root, slug: "architecture" }),
    },
    { name: "getContext (task)", items: 1, run: () => store.getContext(big.root, { task: "billing sync" }) },
    { name: "recall", items: 8, answer: answers.recall },
    {
      // Comparing paths walks the distinct stored paths of every project (the generator's pool at every tier) and reads
      // the matched rows, never queried paths x stored rows. Asked in the smallest project, where the matched rows and
      // the Knowledge the appliesTo scan reads do not grow with the tier, so the growth gates hold from S up.
      name: "recall (20 paths)",
      items: 8,
      run: () =>
        store.recall({
          projectRoot: smallest.root,
          paths: [smallestPath, ...Array.from({ length: 19 }, (_, index) => `src/absent/none-${index}.ts`)],
          limit: 8,
        }),
    },
    { name: "relatedWork", items: 1, answer: answers.relatedWork },
    {
      name: "report (year)",
      items: 1,
      run: () => store.getReport({ language: "zh-TW", period: "year", date: "2026-03-11" }),
    },
    {
      name: "candidates.context",
      items: 1,
      run: () => store.getKnowledgeCandidateContext({ requestId: context.candidateRequestId }),
    },
    { name: "agentReview.pending", items: 1, run: () => store.listAgentReviewPending() },
  ];
  for (const entry of cases) {
    entry.run ??= entry.answer.read;
    entry.nonEmpty = NON_EMPTY[entry.name];
    if (typeof entry.nonEmpty !== "function") throw new Error(`Case "${entry.name}" has no nonEmpty check.`);
  }
  return caseFilter ? cases.filter((entry) => entry.name.includes(caseFilter)) : cases;
}

/**
 * A probed run's work as the gates read it: executions, VM steps, the rows the reads returned or sorted past (the rows
 * gate), the rows an exact COUNT(*) aggregated (the aggregated gate), bytes and, for a case with a budget, the rows its
 * budget counts (`budgetRows`: every count but the list's exact total).
 */
function workOf(entry, totals) {
  return {
    statements: totals.executions,
    vmSteps: totals.vmSteps,
    rows: totals.rows,
    aggregatedRows: totals.aggregatedRows,
    bytes: totals.bytes,
    ...(entry.budget ? { budgetRows: budgetRows(entry.budget, totals) } : {}),
  };
}

function measureCase(context, entry) {
  const first = entry.run();
  checkResult(entry, first, context);
  const warm = performance.now();
  entry.run();
  const runs = performance.now() - warm > SLOW_CASE_MS ? SLOW_CASE_RUNS : runsArgument;
  const samples = [];
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    entry.run();
    samples.push(performance.now() - started);
  }
  const heapBefore = process.memoryUsage().heapUsed;
  const probed = context.probe(entry.run);
  const heapDeltaMb = Math.max(0, process.memoryUsage().heapUsed - heapBefore) / 1048576;
  const timing = summarize(samples);
  const cost = context.costs[entry.name];
  if (cost) context.answers[entry.name] = [measureAnswer(cost, { shape: CASE_SHAPE, ...entry.answer }, probed)];
  return {
    name: entry.name,
    budget: entry.budget,
    items: entry.items,
    medianMs: round(timing.median),
    p90Ms: round(timing.p90),
    runs: timing.runs,
    ...workOf(entry, probed.totals),
    heapDeltaMb: round(heapDeltaMb),
  };
}

/**
 * The WAL index header of the open database (https://sqlite.org/walformat.html, "The WAL-Index Header"): `mxFrame`, the
 * last valid frame, at byte 16, and `nBackfill`, the frames a checkpoint has copied back, at byte 96; both native-endian.
 */
function walIndex(path) {
  const header = Buffer.alloc(100);
  const descriptor = openSync(`${path}-shm`, "r");
  try {
    readSync(descriptor, header, 0, header.length, 0);
  } finally {
    closeSync(descriptor);
  }
  const read = endianness() === "LE" ? "readUInt32LE" : "readUInt32BE";
  return { mxFrame: header[read](16), nBackfill: header[read](96) };
}

/**
 * The write gate is the finalize transaction's work, from BEGIN IMMEDIATE to COMMIT: the rows it writes (SQLite's
 * total_changes) and the VM steps of its statements, triggers included. It is the first write transaction of the call;
 * the later ones are the reminders catching the projections up with what it wrote (`catchUp`, checked to be there and
 * reported apart), and the projections are caught up before each call, so that work is this call's own. The call runs
 * on an input that fills every optional field (lib/finalize-call.mjs), so every sample does the
 * same work, and that work must not depend on the tier (`finalizeWorkGrowth`). Beside it each sample keeps the time of
 * the transaction and its parts (the wait for the lock, the body, the COMMIT, the work after the commit, the whole
 * call), reported but not gated, the WAL frames the commit appended and whether an automatic checkpoint ran inside that
 * COMMIT. The whole call, from entry to return, less the transaction's statements (`statementsSince`), is split by
 * statement into scale cases (`splitCall`) from one fixed sample (`CALL_SAMPLE`): they hold the growth rule like a
 * read, each listed statement with its own known violation (docs/testing.md, "寫入成本").
 */
function measureFinalize(context, settle) {
  const database = context.store.databaseHandle;
  const location = database.location();
  const originalExec = database.exec;
  const records = [];
  let current;
  database.exec = function (statement) {
    const normalized = statement.trim().toUpperCase();
    if (current && normalized === "BEGIN IMMEDIATE") {
      // Prepared inside the probe, so the probe owns it; its own steps fall outside the transaction's count.
      current.totalChanges = database.prepare("SELECT total_changes() AS n");
      const changes = Number(current.totalChanges.get().n);
      const wal = walIndex(location);
      const asked = performance.now();
      const result = originalExec.call(database, statement);
      current.transactions.push({
        committed: null,
        asked,
        began: performance.now(),
        changes,
        wal,
        steps: current.work.vmSteps,
        statements: snapshotStatements(current.work.bySql),
      });
      return result;
    }
    // A read transaction commits too.
    if (current && normalized === "COMMIT" && current.transactions.at(-1)?.committed === null) {
      const committing = performance.now();
      const result = originalExec.call(database, statement);
      const transaction = current.transactions.at(-1);
      Object.assign(transaction, { committing, committed: performance.now() });
      if (transaction.steps !== undefined) transaction.vmSteps = current.work.vmSteps - transaction.steps;
      transaction.statements = statementsSince(current.work.bySql, transaction.statements);
      transaction.rows = Number(current.totalChanges.get().n) - transaction.changes;
      const wal = walIndex(location);
      transaction.rewound = wal.mxFrame < transaction.wal.mxFrame;
      transaction.frames = transaction.rewound ? wal.mxFrame : wal.mxFrame - transaction.wal.mxFrame;
      transaction.checkpointed = wal.nBackfill > (transaction.rewound ? 0 : transaction.wal.nBackfill);
      return result;
    }
    return originalExec.call(database, statement);
  };
  const big = context.refs.projects[0];
  try {
    for (let index = 0; index < runsArgument + 1; index += 1) {
      // Written just before its call, so a sample's data does not depend on how many samples follow (--runs).
      current = undefined;
      const references = prepareFinalizeReferences(context.store, big.root, index);
      settle(context.store);
      current = { transactions: [], called: performance.now() };
      const {
        value: { result, sitesOf },
        totals,
      } = withReadProbe(database, (work) => {
        current.work = work;
        const { sitesOf, detach } = context.callSites.attach(database);
        try {
          return { result: context.store.finalizeSession(finalizeInput(big.root, index, references)), sitesOf };
        } finally {
          detach();
        }
      });
      const returned = performance.now();
      if (result.outcome !== "finalized" || result.duplicate)
        throw new Error("The write benchmark could not finalize a new Session.");
      const [transaction, ...catchUp] = current.transactions;
      if (!transaction?.committed || catchUp.some((slice) => !slice.committed))
        throw new Error("A write transaction of finalizeSession did not commit.");
      records.push({
        transactionMs: transaction.committed - transaction.began,
        lockWaitMs: transaction.began - transaction.asked,
        bodyMs: transaction.committing - transaction.began,
        commitMs: transaction.committed - transaction.committing,
        afterCommitMs: returned - transaction.committed,
        callMs: returned - current.called,
        rows: transaction.rows,
        vmSteps: transaction.vmSteps,
        catchUp: {
          transactions: catchUp.length,
          rows: catchUp.reduce((sum, slice) => sum + slice.rows, 0),
          vmSteps:
            transaction.vmSteps === undefined ? undefined : catchUp.reduce((sum, slice) => sum + slice.vmSteps, 0),
          ms: round(catchUp.reduce((sum, slice) => sum + slice.committed - slice.began, 0)),
        },
        walFrames: transaction.frames,
        checkpointed: transaction.checkpointed,
        call: { result, bySql: statementsSince(totals.bySql, transaction.statements), references },
        sitesOf,
      });
      current = undefined;
    }
  } finally {
    current = undefined;
    database.exec = originalExec;
  }
  const measured = records.slice(1);
  const {
    call: { result, bySql, references },
    sitesOf,
  } = callSample(measured);
  // The reminders after the commit all ran with something to say; work moved past the return (a deferred task, a
  // worker) is invisible to the probe, and shows here as a reminder missing.
  const missingReminders = [
    "knowledgePageMaintenanceHint",
    "relatedOutstandingItems",
    "continuedOutstandingItems",
    "knowledgeToReview",
  ].filter((field) => {
    const value = result[field];
    return !(typeof value === "string" ? value.length > 0 : (value?.items ?? value)?.length > 0);
  });
  if (missingReminders.length > 0)
    throw new Error(`The measured finalize returned no ${missingReminders.join(", ")}, so the call measured less.`);
  const reviewProblems = reviewDataState(database, references, result);
  if (reviewProblems.length > 0)
    throw new Error(`The measured finalize's review data state: ${reviewProblems.join(" ")}`);
  const split = splitCall(bySql, sitesOf);
  if (split.missing.length > 0)
    throw new Error(
      `The whole call ran none of the listed statement(s) ${split.missing.join(", ")}; update CALL_STATEMENTS (lib/finalize-call.mjs) and their known violations.`,
    );
  const work = [...new Set(measured.map((record) => `${record.rows}/${record.vmSteps}`))];
  if (work.length !== 1)
    throw new Error(`The finalize samples did different work (rows/VM steps ${work.join(", ")}) on the same input.`);
  const timing = summarize(measured.map((record) => record.transactionMs));
  const segments = Object.fromEntries(
    ["lockWaitMs", "bodyMs", "commitMs", "afterCommitMs", "callMs"].map((name) => {
      const segment = summarize(measured.map((record) => record[name]));
      return [name, { medianMs: round(segment.median), p90Ms: round(segment.p90) }];
    }),
  );
  return {
    rows: measured[0].rows,
    catchUp: measured[CALL_SAMPLE].catchUp,
    ...(measured[0].vmSteps === undefined ? {} : { vmSteps: measured[0].vmSteps }),
    medianMs: round(timing.median),
    p90Ms: round(timing.p90),
    runs: timing.runs,
    segments,
    samples: measured.map((record) =>
      Object.fromEntries(
        Object.entries(record)
          .filter(([name]) => name !== "call" && name !== "sitesOf")
          .map(([name, value]) => [name, name.endsWith("Ms") ? round(value) : value]),
      ),
    ),
    // The call of sample CALL_SAMPLE outside its transaction by statement, most VM steps first: what the call cases sum.
    call: {
      sample: CALL_SAMPLE,
      statements: [...bySql]
        .map(([sql, totals]) => ({ sql, executions: totals.executions, vmSteps: totals.vmSteps, rows: totals.rows }))
        .sort((left, right) => (right.vmSteps ?? 0) - (left.vmSteps ?? 0) || right.rows - left.rows),
    },
    callCases: split.cases.map(({ ms, ...work }) => ({ ...work, medianMs: round(ms), p90Ms: round(ms), runs: 1 })),
  };
}

/**
 * Measures the cases asked of the control projects, which it returns, and the other shapes of the reads whose cost
 * follows their answer, beside the case each of them has. It writes those projects, so it runs after every other
 * measurement.
 */
function measureAnswerControls(context, settle, rootOf) {
  const controls = addAnswerControls(context.store, rootOf);
  settle(context.store);
  const cases = Object.entries(controlCases(context.store))
    .filter(([name]) => !caseFilter || name.includes(caseFilter))
    .map(([name, answer]) =>
      measureCase(context, { name, items: 1, answer, run: answer.read, nonEmpty: (result) => result.hits.length > 0 }),
    );
  const shapes = measureControlShapes(context.store, context.refs, controls, {
    costs: context.costs,
    names: Object.keys(context.answers),
    probe: context.probe,
  });
  for (const [name, measured] of Object.entries(shapes)) context.answers[name].push(...measured);
  return cases;
}

/** The known violations that still excuse a gate: an entry whose every tier ends in a tombstone has left. */
function loadKnownViolations() {
  return liveViolations(readKnownViolations(readFileSync(knownViolationsPath, "utf8")));
}

function evaluate(results) {
  const known = loadKnownViolations();
  const { costs, engineMismatch } = readAnswerCosts(engine());
  const answers = judgeAnswers(results, tiers, { costs });
  const rest = Object.fromEntries(
    tiers.map((tier) => [
      tier,
      { ...results[tier], cases: casesWithoutAnswers(results[tier].cases, results[tier].answers, costs, known) },
    ]),
  );
  const outcome = evaluateScale(rest, tiers, {
    known,
    tolerance: repositoryTolerance(),
    budgetViolation: (entry) =>
      budgetViolation(entry.budget, entry.items, { rows: entry.budgetRows, bytes: entry.bytes }),
  });
  // The items this run owes (lib/scale-gates.mjs): the committed case list x the tiers of its job (GITHUB_JOB), not what
  // `--tier` and the code of this run happened to measure; a tier or a case the judging skipped fails here. A filtered
  // run (--case) measures a part of the list on purpose and owes nothing it did not ask for.
  const expected = JSON.parse(readFileSync(scaleCasesPath, "utf8"));
  const owed = requiredScaleItems(
    caseFilter ? results[tiers[0]].cases : expected,
    owedTiers(process.env.GITHUB_JOB, tiers),
  );
  if (engineMismatch) outcome.failures.push(engineMismatch);
  const registered = readRegisteredStorage();
  for (const tier of tiers) outcome.failures.push(...derivedStorageProblems(tier, results[tier].derived, registered));
  outcome.failures.push(...answers.failures, ...jobTierProblems(process.env.GITHUB_JOB, tiers));
  if (!caseFilter) {
    for (const tier of tiers) outcome.failures.push(...caseSetProblems(tier, results[tier].cases, expected));
    if (tiers.includes("S"))
      outcome.failures.push(...observationProblems("scale", results.S.callSites, readCallSiteLists()));
  }
  outcome.failures.push(...acceptanceProblems(owed, outcome.verdicts));
  return { ...outcome, owed: owed.length, answers };
}

function printTable(tier, summary) {
  console.log(
    `\nTier ${tier}: generated in ${round(summary.stats.generationMs / 1000, 1)} s, index drained in ${round(summary.stats.drainMs / 1000, 1)} s, timed pass ${round(summary.stats.timedPassMs / 1000, 1)} s, file ${round(summary.stats.fileBytes / 1048576, 1)} MiB, RSS ${summary.rssMb} MiB`,
  );
  console.log(
    "case".padEnd(34),
    "median".padStart(9),
    "p90".padStart(9),
    "stmts".padStart(6),
    "rows".padStart(8),
    "bytes".padStart(10),
    "vmSteps".padStart(11),
  );
  for (const entry of summary.cases) {
    console.log(
      entry.name.padEnd(34),
      String(entry.medianMs).padStart(9),
      String(entry.p90Ms).padStart(9),
      String(entry.statements).padStart(6),
      String(entry.rows).padStart(8),
      String(entry.bytes).padStart(10),
      String(entry.vmSteps ?? "-").padStart(11),
    );
  }
  console.log(
    "finalizeSession transaction".padEnd(34),
    String(summary.finalize.medianMs).padStart(9),
    String(summary.finalize.p90Ms).padStart(9),
    "".padStart(6),
    String(summary.finalize.rows).padStart(8),
    "".padStart(10),
    String(summary.finalize.vmSteps ?? "-").padStart(11),
  );
  const { segments, samples } = summary.finalize;
  console.log(
    `  finalize segments (median/p90 ms): ${Object.entries(segments)
      .map(([name, segment]) => `${name} ${segment.medianMs}/${segment.p90Ms}`)
      .join(
        ", ",
      )}; rows ${[...new Set(samples.map((sample) => sample.rows))].join("/")}; WAL frames ${Math.min(...samples.map((sample) => sample.walFrames))}-${Math.max(...samples.map((sample) => sample.walFrames))}; checkpoints in COMMIT at samples ${samples.flatMap((sample, index) => (sample.checkpointed ? [index] : [])).join(",") || "none"}`,
  );
  const { catchUp } = summary.finalize;
  console.log(
    `  finalize projection catch-up: ${catchUp.transactions} transaction(s), ${catchUp.rows} rows, ${catchUp.vmSteps ?? "-"} VM steps, ${catchUp.ms} ms`,
  );
}

/** The reads judged by what their answer costs, and whether the rest of each holds the gate's growth formula. */
function printAnswers({ verdicts, rests }) {
  for (const { name, shape, tier, outcome, statements } of verdicts)
    console.log(
      `answer cost: ${outcome} ${name} (${shape}) at ${tier}: ${statements
        .map(({ statement, steps, expected }) => `${statement} ${steps ?? "-"}/${expected}`)
        .join(", ")} (VM steps measured/by the formula)`,
    );
  for (const { name, gate, tier, outcome, detail } of rests)
    console.log(`the rest of ${name}: ${gate} ${outcome} at ${tier}${detail ? ` (${detail})` : ""}`);
}

async function measureTier(tier) {
  // The generated projects' paths are in the rows and bytes the work gates measure, so they live under a root of one
  // length whatever the temporary directory, the read-paths bench's (lib/work-baseline.mjs, fixtureRoot): a long
  // TMPDIR, as on macOS, moved the ceilings' bytes (red team gates round 4, L5).
  const { directory: workspace, root } = fixtureRoot("work-intelligence-scale-");
  let store;
  try {
    console.log(`Generating tier ${tier}...`);
    const generated = await generateScaleDatabase({
      tier,
      directory: join(root, tier),
      repositoryRoot,
      log: (message) => console.log(`  ${message}`),
    });
    store = generated.store;
    // What the store kept, after its normalization: one length in characters and in bytes for every project root.
    const stored = store.databaseHandle
      .prepare("SELECT DISTINCT length(root_path) AS chars, length(CAST(root_path AS BLOB)) AS bytes FROM projects")
      .all();
    const expected = generated.refs.projects[0].root.length;
    if (stored.length !== 1 || stored[0].chars !== expected || stored[0].bytes !== expected)
      throw new Error(
        `The stored project roots are not all ${expected} characters and bytes long: ${JSON.stringify(stored)}; the bench's numbers would depend on TMPDIR.`,
      );
    const request = store.requestKnowledgeCandidates(generated.refs.projects[0].root);
    if (request.outcome !== "knowledge_candidate_request") throw new Error("Could not open a candidate request.");
    // The scan needs the TypeScript compiler, which a copy of this directory runs without.
    const { scanCallSites } = await import("./lib/call-sites.mjs");
    const callSites = observeCallSites({ scan: scanCallSites(), entries: WorkIntelligenceStore });
    const context = {
      store,
      refs: generated.refs,
      candidateRequestId: request.request.id,
      stats: generated.stats,
      costs: readAnswerCosts(engine()).costs,
      answers: {},
      callSites,
      probe: (run) => withReadProbe(store.databaseHandle, () => callSites.watchNow(store.databaseHandle, run)),
    };
    // The path tables are the sweep's to build; a read measured before that would answer from nothing.
    const settle = await projectionSettler(repositoryRoot);
    settle(store);
    const derived = derivedStorage(store.databaseHandle, DERIVED_TABLES);
    // The reads, then finalize, which writes, then the control shapes, which need projects of their own.
    const entries = buildCases(context);
    const timedStarted = performance.now();
    /** @type {Array<Record<string, any>>} */
    const cases = entries.map((entry) => measureCase(context, entry));
    context.stats.timedPassMs = round(performance.now() - timedStarted, 0);
    const { callCases, ...finalize } = measureFinalize(context, settle);
    cases.push(...callCases);
    cases.push(
      ...measureAnswerControls(context, settle, (name) => {
        const directory = join(root, tier, `answer-${name}`);
        mkdirSync(directory);
        return directory;
      }),
    );
    const summary = {
      stats: context.stats,
      rssMb: round(process.memoryUsage().rss / 1048576, 0),
      cases,
      answers: context.answers,
      derived,
      finalize,
      callSites: callSites.observed(),
    };
    printTable(tier, summary);
    return summary;
  } finally {
    try {
      store?.close();
    } catch {
      // The store may already be closed after a failed generation.
    }
    rmSync(workspace, { recursive: true, force: true });
  }
}

/** One tier per child process, so RSS and JIT warm-up belong to that tier alone. The child exits when it has reported. */
async function runChild() {
  // Seeded ids and a fixed clock make a tier the same data in every run, so a known violation's ceiling and
  // scale-compare can use the work baseline's tolerance.
  seedRandomUuids();
  pinClock();
  try {
    const summary = await measureTier(childTier);
    process.send?.({ type: "result", summary }, () => process.exit(0));
  } catch (error) {
    process.send?.({ type: "error", message: error instanceof Error ? error.message : String(error) }, () =>
      process.exit(1),
    );
  }
}

/**
 * Whether what a measuring child sent is one of its two messages: its summary or its error.
 * @param {unknown} message
 * @returns {message is { type: "result", summary: unknown } | { type: "error", message: string }}
 */
function isChildMessage(message) {
  return (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    (message.type === "result" || message.type === "error")
  );
}

function measureInChild(tier) {
  const passthrough = args.filter((argument) => !argument.startsWith("--tier=") && argument !== "--check");
  return new Promise((resolveSummary, rejectSummary) => {
    const child = fork(fileURLToPath(import.meta.url), [`--child-tier=${tier}`, ...passthrough], {
      stdio: "inherit",
    });
    let settled = false;
    child.on("message", (message) => {
      settled = true;
      if (!isChildMessage(message)) rejectSummary(new Error(`Tier ${tier}: the child sent an unknown message`));
      else if (message.type === "error") rejectSummary(new Error(`Tier ${tier}: ${message.message}`));
      else resolveSummary(message.summary);
    });
    child.on("exit", (code) => {
      if (!settled) rejectSummary(new Error(`Tier ${tier} exited with code ${String(code)}.`));
    });
  });
}

async function main() {
  // A checked run ends here on another engine: each of its answer costs would fail for that one reason.
  const { engineMismatch } = readAnswerCosts(engine());
  if (checkMode && engineMismatch) throw new Error(engineMismatch);
  const results = {};
  for (const tier of tiers) results[tier] = await measureInChild(tier);
  if (!vmStepsAvailable())
    console.log(
      `\nVM steps not checked: Node ${process.version} has no StatementSync.stat (Node 26.8+); growth compares executions only.`,
    );
  const { failures, reported, verdicts, exempted, owed, answers } = evaluate(results);
  const reportPath = reportArgument ?? join(tmpdir(), `work-intelligence-scale-${tiers.join("")}.json`);
  const reportJson = JSON.stringify(
    {
      // What makes two runs the same data and the same reads: compare reports only when these match.
      node: process.version,
      sqlite: process.versions.sqlite,
      platform: process.platform,
      seed: SCALE_SEED,
      tiers,
      results,
      knownViolationsReported: reported,
      exempted,
      owedItems: owed,
      verdicts,
      answerVerdicts: answers.verdicts,
      answerRests: answers.rests,
      vmSteps: vmStepsAvailable(),
      failures,
    },
    null,
    2,
  );
  writeFileSync(reportPath, `${reportJson}\n`);
  // The report is also in the log, so a later run can be compared from job logs when artifacts cannot be downloaded.
  console.log(`\n${REPORT_BEGIN}\n${reportJson}\n${REPORT_END}`);
  console.log(`\nReport written to ${reportPath}`);
  for (const entry of reported) console.log(`known violation: ${entry.name} (${entry.gate}): ${entry.detail}`);
  for (const entry of exempted) console.log(`exempt by budget: ${entry.name} (rows): ${entry.detail}`);
  const counts = Object.groupBy(verdicts, (verdict) => verdict.outcome);
  console.log(
    `verdicts: ${Object.entries(counts)
      .map(([outcome, list]) => `${outcome} ${list.length}`)
      .join(", ")} (rules and details per case in the JSON report's "verdicts")`,
  );
  printAnswers(answers);
  if (failures.length > 0) {
    for (const message of failures) console.error(`FAIL ${message}`);
    if (checkMode) process.exitCode = 1;
  } else {
    console.log("Scale gates passed.");
  }
}

if (childTier !== undefined) await runChild();
else await main();
