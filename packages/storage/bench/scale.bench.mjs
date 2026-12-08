import { Buffer } from "node:buffer";
import { fork } from "node:child_process";
import console from "node:console";
import { closeSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { endianness, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { SCALE_SEED, generateScaleDatabase } from "./lib/synthetic-scale.mjs";
import {
  GROWTH as GROWTH_RULE,
  STAT_STATES,
  knownCeilingProblems,
  phaseEnded,
  readKnownViolations,
  setStatState,
  workGrowth,
} from "./lib/work-gates.mjs";
import { fixtureRoot, pinClock, seedRandomUuids } from "./lib/work-baseline.mjs";

const args = process.argv.slice(2);
const checkMode = args.includes("--check");
const tierArgument = args.find((argument) => argument.startsWith("--tier="))?.slice("--tier=".length) ?? "S,M";
const tiers = tierArgument.split(",").filter(Boolean);
const childTier = args.find((argument) => argument.startsWith("--child-tier="))?.slice("--child-tier=".length);
const caseFilter = args.find((argument) => argument.startsWith("--case="))?.slice("--case=".length);
const exactCases = args
  .find((argument) => argument.startsWith("--cases="))
  ?.slice("--cases=".length)
  .split("|")
  .filter(Boolean);
const REPORT_BEGIN = "=====BEGIN SCALE REPORT JSON=====";
const REPORT_END = "=====END SCALE REPORT JSON=====";
const reportArgument = args.find((argument) => argument.startsWith("--report="))?.slice("--report=".length);
const runsArgument = Number(args.find((argument) => argument.startsWith("--runs="))?.slice("--runs=".length) ?? 15);
const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const knownViolationsPath = join(fileURLToPath(new URL(".", import.meta.url)), "scale-known-violations.json");

if (tiers.some((tier) => !["S", "M", "L"].includes(tier))) throw new Error("--tier takes S, M and L, comma separated.");
if (!Number.isSafeInteger(runsArgument) || runsArgument < 3)
  throw new Error("--runs must be an integer of at least 3.");

const { budgetRows, budgetViolation, vmStepsAvailable, withReadProbe } = await import(
  pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href
);

const ROW_GROWTH_FACTOR = 1.2;
const ROW_GROWTH_SLACK = 10;
const FINALIZE_LIMIT_MS = 50;
const SLOW_CASE_MS = 1000;
const SLOW_CASE_RUNS = 5;
const PAGE = 20;
const GRAPH_PAGE_SIZE = 180;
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
  "hotspots (all time)": (result) => result.items.length > 0,
  "hotspots (date range)": (result) => result.items.length > 0,
  "timeline (month)": (result) => result.sessions.length > 0,
  "timeline (year)": (result) => result.sessions.length > 0,
  attention: (result) => result.items.length > 0,
  "dashboard.summary": (result) => result.finalizedSessions > 0,
  "knowledgePages.list": (result) => result.items.length > 0,
  "knowledgePage.versions": (result) => result.versions.length > 0,
  "knowledgePage.versionCount": (result) => result.versionCount > 0,
  "knowledgePage.context": (result) => result.sessions.length > 0,
  "getContext (task)": (result) => result.relevant.knowledge.length > 0 && result.pendingOutstandingItemsTotal > 0,
  recall: (result) => result.hits.length > 0,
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
  const bigSession = store.getSessionById(refs.newestSessionIds[0]);
  const graphFirst = store.getGraph({ projectId: big.id, pageSize: GRAPH_PAGE_SIZE });
  if (!graphFirst.nextCursor) throw new Error("The graph benchmark needs a second page; the first page had no cursor.");
  context.firstGraphNodeIds = new Set(graphFirst.nodes.map((node) => node.id));
  const smallest = refs.projects.at(-1);
  const smallFirst = store.getGraph({ projectId: smallest.id, pageSize: SMALL_GRAPH_PAGE_SIZE });
  if (!smallFirst.nextCursor) throw new Error("The smallest project's graph needs a second page.");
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
      run: () => store.listSessionsPage({ query: "graph", page: 1, pageSize: PAGE }),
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
      name: "knowledge.search.compact",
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
      name: "agentReads.list",
      budget: "agentReads.list",
      items: PAGE,
      run: () => store.listAgentReads({ page: 1, pageSize: PAGE }),
    },
    {
      name: "graph (first page)",
      items: GRAPH_PAGE_SIZE,
      run: () => store.getGraph({ projectId: big.id, pageSize: GRAPH_PAGE_SIZE }),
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
      run: () =>
        store.getGraphPath({
          projectId: big.id,
          from: `project:${big.id}`,
          to: `file:${big.id}:${bigSession.changedFiles.at(-1)}`,
        }),
    },
    {
      name: "fileHistory (hot file)",
      items: 10,
      run: () => store.getFileHistory({ projectRoot: big.root, paths: [refs.hotPath] }),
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
      run: () => store.getHotspots({ from: "2026-03-01", to: "2026-03-31", limit: 20 }),
    },
    { name: "timeline (month)", items: 1, run: () => store.getTimeline({ from: "2026-03-01", to: "2026-03-31" }) },
    { name: "timeline (year)", items: 1, run: () => store.getTimeline({ from: "2026-01-01", to: "2026-12-31" }) },
    { name: "attention", items: PAGE, run: () => store.getAttention({}) },
    { name: "dashboard.summary", items: 1, run: () => store.getDashboardSummary() },
    { name: "knowledgePages.list", items: PAGE, run: () => store.listKnowledgePages({}) },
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
    { name: "recall", items: 8, run: () => store.recall({ q: "graph renderer", limit: 8 }) },
    { name: "relatedWork", items: 1, run: () => store.getRelatedWork(refs.sessionIds[0]) },
    { name: "report (year)", items: 1, run: () => store.getReport({ period: "year", date: "2026-03-11" }) },
    {
      name: "candidates.context",
      items: 1,
      run: () => store.getKnowledgeCandidateContext({ requestId: context.candidateRequestId }),
    },
    { name: "agentReview.pending", items: 1, run: () => store.listAgentReviewPending() },
  ];
  for (const entry of cases) {
    entry.nonEmpty = NON_EMPTY[entry.name];
    if (typeof entry.nonEmpty !== "function") throw new Error(`Case "${entry.name}" has no nonEmpty check.`);
  }
  if (exactCases) return cases.filter((entry) => exactCases.includes(entry.name));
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
  const { totals } = withReadProbe(context.store.databaseHandle, () => entry.run());
  const heapDeltaMb = Math.max(0, process.memoryUsage().heapUsed - heapBefore) / 1048576;
  const timing = summarize(samples);
  return {
    name: entry.name,
    budget: entry.budget,
    items: entry.items,
    medianMs: round(timing.median),
    p90Ms: round(timing.p90),
    runs: timing.runs,
    ...workOf(entry, totals),
    heapDeltaMb: round(heapDeltaMb),
  };
}

/** One case's work only (warm once, then one probed run), for the second statistics state. */
function measureWork(context, entry) {
  entry.run();
  const { totals } = withReadProbe(context.store.databaseHandle, () => entry.run());
  return workOf(entry, totals);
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
 * The write gate times the transaction alone: from BEGIN IMMEDIATE's return to COMMIT's return. Each finalize call runs
 * exactly one such transaction (checked), so every sample is a finalize transaction. Beside it each sample keeps the
 * wait for the lock, the body, the COMMIT, the work after the commit, the whole call, the rows written and the WAL
 * frames the commit appended, and whether an automatic checkpoint ran inside that COMMIT: a slow sample says where it
 * spent its time (docs/testing.md, "寫入成本").
 */
function measureFinalize(context) {
  const database = context.store.databaseHandle;
  const location = database.location();
  const totalChanges = database.prepare("SELECT total_changes() AS n");
  const originalExec = database.exec;
  const records = [];
  let current;
  database.exec = function (statement) {
    const normalized = statement.trim().toUpperCase();
    if (current && normalized === "BEGIN IMMEDIATE") {
      const changes = Number(totalChanges.get().n);
      const wal = walIndex(location);
      const asked = performance.now();
      const result = originalExec.call(database, statement);
      current.transactions.push({ asked, began: performance.now(), changes, wal });
      return result;
    }
    if (current && normalized === "COMMIT") {
      const committing = performance.now();
      const result = originalExec.call(database, statement);
      const transaction = current.transactions.at(-1);
      Object.assign(transaction, { committing, committed: performance.now() });
      transaction.rows = Number(totalChanges.get().n) - transaction.changes;
      const wal = walIndex(location);
      transaction.rewound = wal.mxFrame < transaction.wal.mxFrame;
      transaction.frames = transaction.rewound ? wal.mxFrame : wal.mxFrame - transaction.wal.mxFrame;
      transaction.checkpointed = wal.nBackfill > (transaction.rewound ? 0 : transaction.wal.nBackfill);
      return result;
    }
    return originalExec.call(database, statement);
  };
  try {
    const big = context.refs.projects[0];
    for (let index = 0; index < runsArgument + 1; index += 1) {
      const files = Array.from({ length: 20 }, (_, file) => `src/area-${file % 20}/mod-${index % 20}/file-${file}.ts`);
      current = { transactions: [], called: performance.now() };
      const result = context.store.finalizeSession({
        projectRoot: big.root,
        idempotencyKey: `scale-finalize-${index}`,
        title: `Scale finalize ${index}`,
        summary: "Synthetic write benchmark.",
        changedFiles: files,
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        events: Array.from({ length: 10 }, (_, event) => ({
          type: "execution",
          summary: `Step ${event}`,
          occurredAt: new Date().toISOString(),
        })),
      });
      const returned = performance.now();
      if (result.outcome !== "finalized") throw new Error("The write benchmark could not finalize a Session.");
      const [transaction, ...others] = current.transactions;
      if (!transaction?.committed || others.length > 0)
        throw new Error(
          `finalizeSession ran ${current.transactions.length} write transactions; the write gate times exactly one.`,
        );
      records.push({
        transactionMs: transaction.committed - transaction.began,
        lockWaitMs: transaction.began - transaction.asked,
        bodyMs: transaction.committing - transaction.began,
        commitMs: transaction.committed - transaction.committing,
        afterCommitMs: returned - transaction.committed,
        callMs: returned - current.called,
        rows: transaction.rows,
        walFrames: transaction.frames,
        checkpointed: transaction.checkpointed,
      });
      current = undefined;
    }
  } finally {
    current = undefined;
    database.exec = originalExec;
  }
  const measured = records.slice(1);
  const timing = summarize(measured.map((record) => record.transactionMs));
  const segments = Object.fromEntries(
    ["lockWaitMs", "bodyMs", "commitMs", "afterCommitMs", "callMs"].map((name) => {
      const segment = summarize(measured.map((record) => record[name]));
      return [name, { medianMs: round(segment.median), p90Ms: round(segment.p90) }];
    }),
  );
  return {
    medianMs: round(timing.median),
    p90Ms: round(timing.p90),
    runs: timing.runs,
    segments,
    samples: measured.map((record) =>
      Object.fromEntries(
        Object.entries(record).map(([name, value]) => [name, name.endsWith("Ms") ? round(value) : value]),
      ),
    ),
  };
}

function loadKnownViolations() {
  return readKnownViolations(readFileSync(knownViolationsPath, "utf8"));
}

/** A case's work in one statistics state: the case itself without statistics, `analyzed` after ANALYZE. */
const workIn = (entry, state) => (state === "no-stats" ? entry : entry.analyzed);

const RULES = {
  budget: "rows and bytes within READ_BUDGETS (page size x constant + constant), in both statistics states",
  growth: `executions <= S + ${GROWTH_RULE.executionsSlack} and VM steps <= ${GROWTH_RULE.vmFactor} x S + ${GROWTH_RULE.vmSlack}, in both statistics states`,
  rows: `rows <= ${ROW_GROWTH_FACTOR} x S + ${ROW_GROWTH_SLACK}, in both statistics states; not applied to a case with a budget`,
  aggregated: `rows an exact COUNT(*) aggregated <= ${ROW_GROWTH_FACTOR} x S + ${ROW_GROWTH_SLACK}, in both statistics states`,
  ceiling:
    "its recorded ceiling at the largest tier (the work baseline's tolerance) during its phase (lib/work-gates.mjs, knownCeilingProblems)",
};

function evaluate(results, finalizeByTier) {
  const failures = [];
  const flat = [];
  const observed = new Map();
  // A rows formula that fails on a case with a budget: the budget gate decides it instead. It is listed, never counted
  // as passing, so a budget added to a case cannot make its known rows violation look fixed.
  const exempted = new Map();
  const note = (name, gate, detail) => {
    const key = `${name}|${gate}`;
    observed.set(key, detail);
    flat.push({ name, gate, detail });
  };
  for (const tier of tiers) {
    for (const entry of results[tier].cases) {
      if (!entry.budget) continue;
      const details = STAT_STATES.flatMap((state) => {
        const work = workIn(entry, state);
        const violation =
          work && budgetViolation(entry.budget, entry.items, { rows: work.budgetRows, bytes: work.bytes });
        return violation ? [`${state} ${JSON.stringify(violation)}`] : [];
      });
      if (details.length > 0) note(entry.name, "budget", `${tier}: ${details.join("; ")}`);
    }
  }
  const largest = tiers.includes("L") ? "L" : tiers.includes("M") ? "M" : undefined;
  if (largest && tiers.includes("S")) {
    for (const small of results.S.cases) {
      const big = results[largest].cases.find((entry) => entry.name === small.name);
      if (!big) continue;
      const growth = [];
      const rows = [];
      const aggregated = [];
      for (const state of STAT_STATES) {
        const [before, after] = [workIn(small, state), workIn(big, state)];
        if (!before || !after) continue;
        const grew = workGrowth(before, after);
        if (grew) growth.push(`${state}: ${grew}`);
        if (after.rows > before.rows * ROW_GROWTH_FACTOR + ROW_GROWTH_SLACK)
          rows.push(`${state}: rows ${before.rows} at S, ${after.rows} at ${largest}`);
        if (after.aggregatedRows > before.aggregatedRows * ROW_GROWTH_FACTOR + ROW_GROWTH_SLACK)
          aggregated.push(
            `${state}: counted rows ${before.aggregatedRows} at S, ${after.aggregatedRows} at ${largest}`,
          );
      }
      if (growth.length > 0) note(small.name, "growth", `${growth.join("; ")} from S to ${largest}`);
      if (rows.length > 0) {
        if (small.budget) exempted.set(`${small.name}|rows`, rows.join("; "));
        else note(small.name, "rows", rows.join("; "));
      }
      // Every case, a budget's too: the budget takes the list's exact total out, and this gate is where it is measured.
      if (aggregated.length > 0) note(small.name, "aggregated", aggregated.join("; "));
    }
  }
  if (largest) {
    const write = finalizeByTier[largest];
    if (write.p90Ms > FINALIZE_LIMIT_MS)
      note("finalizeSession", "write", `transaction p90 ${write.p90Ms} ms at ${largest}`);
  }
  const known = loadKnownViolations();
  const knownKeys = new Set(
    Object.entries(known).flatMap(([name, entries]) => entries.map((entry) => `${name}|${entry.gate}`)),
  );
  const comparedGrowth = Boolean(largest && tiers.includes("S"));
  const reported = [];
  const staleWrite = [];
  // A known violation holds only during its phase, and only up to the work it was recorded at (its ceiling).
  for (const [name, entries] of Object.entries(known))
    for (const entry of entries) {
      const ended = phaseEnded(entry.phase);
      if (ended)
        failures.push(
          `${name}: the known ${entry.gate} violation ${ended}; fix it, or move it to a later phase in a reviewed change`,
        );
    }
  const overCeiling = new Map();
  for (const entry of flat) {
    const key = `${entry.name}|${entry.gate}`;
    if (!knownKeys.has(key)) {
      failures.push(`${entry.name}: ${entry.gate} gate failed (${entry.detail})`);
      continue;
    }
    reported.push(entry);
    // Growth and rows compare S with the largest tier; a budget holds at every tier and is bounded at the largest.
    const bounded = entry.gate === "budget" ? Boolean(largest) : comparedGrowth;
    const big = bounded && results[largest].cases.find((candidate) => candidate.name === entry.name);
    if (!big) continue;
    const knownEntry = known[entry.name].find((candidate) => candidate.gate === entry.gate);
    const problems = knownCeilingProblems(entry.name, knownEntry, largest, (state) => workIn(big, state));
    if (problems.length > 0) {
      overCeiling.set(key, problems.join("; "));
      failures.push(...problems);
    }
  }
  for (const [name, entries] of Object.entries(known)) {
    for (const entry of entries) {
      const key = `${name}|${entry.gate}`;
      if (observed.has(key)) continue;
      const needsGrowth = entry.gate === "growth" || entry.gate === "rows" || entry.gate === "aggregated";
      if (needsGrowth && (!comparedGrowth || (entry.onlyAt && entry.onlyAt !== largest))) continue;
      if (entry.gate === "write" && !largest) continue;
      if (name !== "finalizeSession" && !results[tiers[0]].cases.some((candidate) => candidate.name === name)) continue;
      if (exempted.has(key)) {
        failures.push(
          `${name}: the known rows violation is exempted by the case's budget, not fixed (the rows formula still fails: ${exempted.get(key)}); remove it from scale-known-violations.json and say in the commit that the budget now decides`,
        );
        continue;
      }
      const message = `${name}: known violation for the ${entry.gate} gate now passes; remove it from scale-known-violations.json`;
      // Work, rows and budgets are deterministic, so one passing run proves the entry stale. The write gate is timed:
      // a stale write entry is measured again, and fails only when it passes under the slower of both runs (see main).
      if (entry.gate === "write") staleWrite.push({ name, message });
      else failures.push(message);
    }
  }
  // Every case's verdict per gate and the rule it was judged by: pass, fail, known (listed violation), exempt.
  const verdicts = results[tiers[0]].cases.flatMap((entry) =>
    ["budget", "growth", "rows", "aggregated"]
      .filter((gate) => (gate === "budget" ? entry.budget : comparedGrowth))
      .map((gate) => {
        const key = `${entry.name}|${gate}`;
        const outcome = observed.has(key)
          ? knownKeys.has(key) && !overCeiling.has(key)
            ? "known"
            : "fail"
          : exempted.has(key)
            ? "exempt"
            : gate === "rows" && entry.budget
              ? "not-applied"
              : "pass";
        return {
          name: entry.name,
          gate,
          outcome,
          rule:
            outcome === "exempt" || outcome === "not-applied"
              ? `${RULES.rows} (budget ${entry.budget} decides)`
              : knownKeys.has(key) && observed.has(key)
                ? `${RULES[gate]}; listed in scale-known-violations.json, within ${RULES.ceiling}`
                : RULES[gate],
          ...(observed.has(key) || exempted.has(key)
            ? { detail: [observed.get(key) ?? exempted.get(key), overCeiling.get(key)].filter(Boolean).join("; ") }
            : {}),
        };
      }),
  );
  return {
    failures,
    reported,
    staleWrite,
    verdicts,
    exempted: [...exempted].map(([key, detail]) => ({ name: key.split("|")[0], gate: "rows", detail })),
  };
}

function printTable(tier, summary) {
  console.log(
    `\nTier ${tier}: generated in ${round(summary.stats.generationMs / 1000, 1)} s, index drained in ${round(summary.stats.drainMs / 1000, 1)} s, timed pass ${round(summary.stats.timedPassMs / 1000, 1)} s, ANALYZE ${round(summary.stats.analyzeMs / 1000, 1)} s and analyzed pass ${round(summary.stats.analyzedPassMs / 1000, 1)} s, file ${round(summary.stats.fileBytes / 1048576, 1)} MiB, RSS ${summary.rssMb} MiB`,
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
  );
  const { segments, samples } = summary.finalize;
  console.log(
    `  finalize segments (median/p90 ms): ${Object.entries(segments)
      .map(([name, segment]) => `${name} ${segment.medianMs}/${segment.p90Ms}`)
      .join(
        ", ",
      )}; rows ${[...new Set(samples.map((sample) => sample.rows))].join("/")}; WAL frames ${Math.min(...samples.map((sample) => sample.walFrames))}-${Math.max(...samples.map((sample) => sample.walFrames))}; checkpoints in COMMIT at samples ${samples.flatMap((sample, index) => (sample.checkpointed ? [index] : [])).join(",") || "none"}`,
  );
  for (const [index, sample] of samples.entries())
    if (sample.transactionMs > FINALIZE_LIMIT_MS)
      console.log(`  slow finalize sample ${index}: ${JSON.stringify(sample)}`);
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
    const context = {
      store,
      refs: generated.refs,
      candidateRequestId: request.request.id,
      stats: generated.stats,
    };
    // Every work gate holds in both planner-statistics states (lib/work-gates.mjs, STAT_STATES): the timed pass runs
    // without statistics, then ANALYZE and one more probed run per case, before finalize writes anything.
    const entries = buildCases(context);
    setStatState(store.databaseHandle, "no-stats");
    const timedStarted = performance.now();
    const cases = entries.map((entry) => measureCase(context, entry));
    context.stats.timedPassMs = round(performance.now() - timedStarted, 0);
    const analyzeStarted = performance.now();
    setStatState(store.databaseHandle, "analyzed");
    context.stats.analyzeMs = round(performance.now() - analyzeStarted, 0);
    const analyzedStarted = performance.now();
    for (const [index, entry] of entries.entries()) cases[index].analyzed = measureWork(context, entry);
    context.stats.analyzedPassMs = round(performance.now() - analyzedStarted, 0);
    const finalize = measureFinalize(context);
    const summary = {
      stats: context.stats,
      rssMb: round(process.memoryUsage().rss / 1048576, 0),
      cases,
      finalize,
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

function measureInChild(tier, extraArguments = []) {
  const passthrough = args.filter(
    (argument) => !argument.startsWith("--tier=") && !argument.startsWith("--cases=") && argument !== "--check",
  );
  return new Promise((resolveSummary, rejectSummary) => {
    const child = fork(fileURLToPath(import.meta.url), [`--child-tier=${tier}`, ...passthrough, ...extraArguments], {
      stdio: "inherit",
    });
    let settled = false;
    child.on("message", (message) => {
      settled = true;
      if (message.type === "error") rejectSummary(new Error(`Tier ${tier}: ${message.message}`));
      else resolveSummary(message.summary);
    });
    child.on("exit", (code) => {
      if (!settled) rejectSummary(new Error(`Tier ${tier} exited with code ${String(code)}.`));
    });
  });
}

/**
 * Measures the write transaction again in a fresh child (a new database of the same tier, no read cases) and keeps the
 * run `keep` prefers: the lower p90 to confirm a failure ("faster"), or the higher one to confirm a pass ("slower").
 */
async function remeasureWrite(tier, summary, keep) {
  const again = await measureInChild(tier, ["--cases="]);
  const prefer =
    keep === "faster" ? again.finalize.p90Ms < summary.finalize.p90Ms : again.finalize.p90Ms > summary.finalize.p90Ms;
  if (prefer) summary.finalize = again.finalize;
  return summary;
}

async function main() {
  const results = {};
  const finalizeByTier = {};
  for (const tier of tiers) {
    results[tier] = await measureInChild(tier);
    finalizeByTier[tier] = results[tier].finalize;
  }
  if (!vmStepsAvailable())
    console.log(
      `\nVM steps not checked: Node ${process.version} has no StatementSync.stat (Node 26.8+); growth compares executions only.`,
    );
  let { failures, reported, staleWrite, verdicts, exempted } = evaluate(results, finalizeByTier);
  // The write gate is the one timed gate left (the transaction holds the write lock): a failure, or a known write
  // violation that passed, is measured once more, keeping the faster run to confirm a failure and the slower one to
  // confirm a pass. Work gates are deterministic and decided by one run.
  const retryWrite = failures.some((message) => message.includes("write gate"));
  if (retryWrite || staleWrite.length > 0) {
    console.log("\nRe-measuring the write transaction once...");
    const keep = retryWrite ? "faster" : "slower";
    for (const tier of tiers) {
      results[tier] = await remeasureWrite(tier, results[tier], keep);
      finalizeByTier[tier] = results[tier].finalize;
    }
    ({ failures, reported, staleWrite, verdicts, exempted } = evaluate(results, finalizeByTier));
    failures.push(...staleWrite.map((entry) => entry.message));
  }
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
      statStates: STAT_STATES,
      verdicts,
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
  if (failures.length > 0) {
    for (const message of failures) console.error(`FAIL ${message}`);
    if (checkMode) process.exitCode = 1;
  } else {
    console.log("Scale gates passed.");
  }
}

if (childTier !== undefined) await runChild();
else await main();
