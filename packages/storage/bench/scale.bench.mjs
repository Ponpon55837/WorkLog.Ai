import { fork } from "node:child_process";
import console from "node:console";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { generateScaleDatabase } from "./lib/synthetic-scale.mjs";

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

const { budgetViolation, exactTotalRows, withReadProbe } = await import(
  pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href
);

const FLOOR_MS = 2;
const GROWTH_RATIO_L = 3;
const GROWTH_RATIO_M = 2;
const ROW_GROWTH_FACTOR = 1.2;
const ROW_GROWTH_SLACK = 10;
const FINALIZE_LIMIT_MS = 50;
const SLOW_CASE_MS = 1000;
const SLOW_CASE_RUNS = 5;
const PAGE = 20;
const GRAPH_PAGE_SIZE = 180;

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
  "graph (next page)": (result, context) =>
    result.nodes.some((node) => node.kind === "session" && !context.firstGraphSessionIds.has(node.id)) &&
    result.pageInfo?.offset > 0,
  "graph (path search)": (result) => result.found === true && result.steps.length > 0,
  "fileHistory (hot file)": (result) => result.files.length > 0 && result.knowledge.length > 0,
  "fileHistory (cold file)": (result) => result.files.length > 0,
  "hotspots (all time)": (result) => result.items.length > 0,
  "hotspots (date range)": (result) => result.items.length > 0,
  "timeline (month)": (result) => result.sessions.length > 0,
  "timeline (year)": (result) => result.sessions.length > 0,
  attention: (result) => result.items.length > 0,
  "dashboard.summary": (result) => result.finalizedSessions > 0,
  "knowledgePages.list": (result) => result.items.length > 0,
  "knowledgePage.versions": (result) => result.versions.items.length > 0,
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
  context.firstGraphSessionIds = new Set(
    graphFirst.nodes.filter((node) => node.kind === "session").map((node) => node.id),
  );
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
      run: () => store.getSessionDetail(refs.newestSessionIds[0]),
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
    { name: "knowledgePage.versions", items: 50, run: () => store.listKnowledgePageVersions(refs.page0) },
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
  const { value, totals } = withReadProbe(context.store.databaseHandle, () => entry.run());
  const total = value?.pageInfo?.total;
  const heapDeltaMb = Math.max(0, process.memoryUsage().heapUsed - heapBefore) / 1048576;
  const timing = summarize(samples);
  return {
    name: entry.name,
    budget: entry.budget,
    items: entry.items,
    medianMs: round(timing.median),
    p90Ms: round(timing.p90),
    runs: timing.runs,
    statements: totals.executions,
    rows: totals.rows,
    aggregatedRows: totals.aggregatedRows,
    // Of aggregatedRows: the rows a page-number list's exact total counted. A budget holds the page without them only.
    totalRows: typeof total === "number" ? exactTotalRows(totals, total) : 0,
    bytes: totals.bytes,
    heapDeltaMb: round(heapDeltaMb),
  };
}

function measureFinalize(context) {
  const database = context.store.databaseHandle;
  const originalExec = database.exec;
  const samples = [];
  let startedAt;
  database.exec = function (statement) {
    const normalized = statement.trim().toUpperCase();
    const result = originalExec.call(database, statement);
    if (normalized === "BEGIN IMMEDIATE") startedAt = performance.now();
    if (normalized === "COMMIT" && startedAt !== undefined) {
      samples.push(performance.now() - startedAt);
      startedAt = undefined;
    }
    if (normalized === "ROLLBACK") startedAt = undefined;
    return result;
  };
  try {
    const big = context.refs.projects[0];
    for (let index = 0; index < runsArgument + 1; index += 1) {
      const files = Array.from({ length: 20 }, (_, file) => `src/area-${file % 20}/mod-${index % 20}/file-${file}.ts`);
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
      if (result.outcome !== "finalized") throw new Error("The write benchmark could not finalize a Session.");
    }
  } finally {
    database.exec = originalExec;
  }
  const timing = summarize(samples.slice(1));
  return { medianMs: round(timing.median), p90Ms: round(timing.p90), runs: timing.runs };
}

function loadKnownViolations() {
  return JSON.parse(readFileSync(knownViolationsPath, "utf8"));
}

function evaluate(results, finalizeByTier) {
  const failures = [];
  const flat = [];
  const observed = new Map();
  const note = (name, gate, detail) => {
    const key = `${name}|${gate}`;
    observed.set(key, detail);
    flat.push({ name, gate, detail });
  };
  for (const tier of tiers) {
    for (const entry of results[tier].cases) {
      if (!entry.budget) continue;
      const violation = budgetViolation(entry.budget, entry.items, {
        rows: entry.rows - entry.totalRows,
        bytes: entry.bytes,
      });
      if (violation) note(entry.name, "budget", `${tier}: ${JSON.stringify(violation)}`);
    }
  }
  const largest = tiers.includes("L") ? "L" : tiers.includes("M") ? "M" : undefined;
  if (largest && tiers.includes("S")) {
    const ratio = largest === "L" ? GROWTH_RATIO_L : GROWTH_RATIO_M;
    for (const small of results.S.cases) {
      const big = results[largest].cases.find((entry) => entry.name === small.name);
      if (!big) continue;
      if (Math.max(big.p90Ms, FLOOR_MS) > ratio * Math.max(small.p90Ms, FLOOR_MS)) {
        note(small.name, "growth", `p90 ${small.p90Ms} ms at S, ${big.p90Ms} ms at ${largest} (limit ${ratio}x)`);
      }
      // Two kinds of work, two gates: the rows a read returned or scanned (rows), and the rows an exact COUNT(*)
      // aggregated (aggregated). A known count therefore never hides a regression of the page it comes with.
      const smallPage = small.rows - small.aggregatedRows;
      const bigPage = big.rows - big.aggregatedRows;
      if (!small.budget && bigPage > smallPage * ROW_GROWTH_FACTOR + ROW_GROWTH_SLACK) {
        note(small.name, "rows", `rows ${smallPage} at S, ${bigPage} at ${largest}`);
      }
      if (big.aggregatedRows > small.aggregatedRows * ROW_GROWTH_FACTOR + ROW_GROWTH_SLACK) {
        note(
          small.name,
          "aggregated",
          `counted rows ${small.aggregatedRows} at S, ${big.aggregatedRows} at ${largest}`,
        );
      }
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
  const staleTiming = [];
  for (const entry of flat) {
    const key = `${entry.name}|${entry.gate}`;
    if (knownKeys.has(key)) reported.push(entry);
    else failures.push(`${entry.name}: ${entry.gate} gate failed (${entry.detail})`);
  }
  for (const [name, entries] of Object.entries(known)) {
    for (const entry of entries) {
      if (observed.has(`${name}|${entry.gate}`)) continue;
      const needsGrowth = entry.gate === "growth" || entry.gate === "rows" || entry.gate === "aggregated";
      if (needsGrowth && (!comparedGrowth || (entry.onlyAt && entry.onlyAt !== largest))) continue;
      if (entry.gate === "write" && !largest) continue;
      if (name !== "finalizeSession" && !results[tiers[0]].cases.some((candidate) => candidate.name === name)) continue;
      // A growth entry of a case whose rows or counted rows still grow is not stale: that gate measures the cause
      // exactly, and a p90 near the floor can pass by noise. It becomes checkable when that entry goes (which fails
      // exactly).
      if (entry.gate === "growth" && (observed.has(`${name}|rows`) || observed.has(`${name}|aggregated`))) continue;
      const message = `${name}: known violation for the ${entry.gate} gate now passes; remove it from scale-known-violations.json`;
      // Row counts, counted rows and budgets are exact, so one passing run proves the entry stale. Timing gates are noisy: a stale
      // timing entry is measured again, and fails only when it passes under the worse of both runs (see main).
      if (entry.gate === "rows" || entry.gate === "aggregated" || entry.gate === "budget") failures.push(message);
      else staleTiming.push({ name, message });
    }
  }
  return { failures, reported, staleTiming };
}

function printTable(tier, summary) {
  console.log(
    `\nTier ${tier}: generated in ${round(summary.stats.generationMs / 1000, 1)} s, index drained in ${round(summary.stats.drainMs / 1000, 1)} s, file ${round(summary.stats.fileBytes / 1048576, 1)} MiB, RSS ${summary.rssMb} MiB`,
  );
  console.log(
    "case".padEnd(34),
    "median".padStart(9),
    "p90".padStart(9),
    "stmts".padStart(6),
    "rows".padStart(8),
    "bytes".padStart(10),
  );
  for (const entry of summary.cases) {
    console.log(
      entry.name.padEnd(34),
      String(entry.medianMs).padStart(9),
      String(entry.p90Ms).padStart(9),
      String(entry.statements).padStart(6),
      String(entry.rows).padStart(8),
      String(entry.bytes).padStart(10),
    );
  }
  console.log(
    "finalizeSession transaction".padEnd(34),
    String(summary.finalize.medianMs).padStart(9),
    String(summary.finalize.p90Ms).padStart(9),
  );
}

async function measureTier(tier) {
  const workspace = mkdtempSync(join(tmpdir(), "work-intelligence-scale-"));
  let store;
  try {
    console.log(`Generating tier ${tier}...`);
    const generated = await generateScaleDatabase({
      tier,
      directory: join(workspace, tier),
      repositoryRoot,
      log: (message) => console.log(`  ${message}`),
    });
    store = generated.store;
    const request = store.requestKnowledgeCandidates(generated.refs.projects[0].root);
    if (request.outcome !== "knowledge_candidate_request") throw new Error("Could not open a candidate request.");
    const context = {
      store,
      refs: generated.refs,
      candidateRequestId: request.request.id,
      stats: generated.stats,
    };
    const cases = buildCases(context).map((entry) => measureCase(context, entry));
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
 * Runs timing cases again in a fresh child (a new database of the same tier) and keeps, per case, the run `keep`
 * prefers: the lower p90 to confirm a failure ("faster"), or the higher one to confirm a pass ("slower").
 */
async function remeasureTier(tier, summary, names, keep) {
  const prefer = (again, before) => (keep === "faster" ? again < before : again > before);
  const caseNames = names.filter((name) => name !== "finalizeSession");
  const again = await measureInChild(tier, [`--cases=${caseNames.join("|")}`]);
  for (const entry of again.cases) {
    const index = summary.cases.findIndex((candidate) => candidate.name === entry.name);
    if (index >= 0 && prefer(entry.p90Ms, summary.cases[index].p90Ms)) summary.cases[index] = entry;
  }
  if (names.includes("finalizeSession") && prefer(again.finalize.p90Ms, summary.finalize.p90Ms))
    summary.finalize = again.finalize;
  return summary;
}

async function main() {
  const results = {};
  const finalizeByTier = {};
  for (const tier of tiers) {
    results[tier] = await measureInChild(tier);
    finalizeByTier[tier] = results[tier].finalize;
  }
  let { failures, reported, staleTiming } = evaluate(results, finalizeByTier);
  const retry = failures.filter((message) => message.includes("growth gate") || message.includes("write gate"));
  if (retry.length > 0) {
    console.log("\nRe-measuring failed timing cases once...");
    const names = retry.map((message) => message.split(":")[0]);
    for (const tier of tiers) {
      results[tier] = await remeasureTier(tier, results[tier], names, "faster");
      finalizeByTier[tier] = results[tier].finalize;
    }
    ({ failures, reported, staleTiming } = evaluate(results, finalizeByTier));
  }
  // A ratchet for timing entries: a known timing violation that passed is measured again, keeping the slower run at the
  // largest tier and the faster one at S (the worse growth). One that still passes is stale and fails the check, so a
  // fixed case leaves the list in the commit that fixed it.
  if (staleTiming.length > 0) {
    console.log("\nRe-measuring known timing violations that passed...");
    const names = [...new Set(staleTiming.map((entry) => entry.name))];
    const largest = tiers.at(-1);
    for (const tier of tiers) {
      results[tier] = await remeasureTier(tier, results[tier], names, tier === largest ? "slower" : "faster");
      finalizeByTier[tier] = results[tier].finalize;
    }
    ({ failures, reported, staleTiming } = evaluate(results, finalizeByTier));
    failures.push(...staleTiming.map((entry) => entry.message));
  }
  const reportPath = reportArgument ?? join(tmpdir(), `work-intelligence-scale-${tiers.join("")}.json`);
  const reportJson = JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      tiers,
      results,
      knownViolationsReported: reported,
      staleTimingEntries: staleTiming.map((entry) => entry.message),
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
  if (failures.length > 0) {
    for (const message of failures) console.error(`FAIL ${message}`);
    if (checkMode) process.exitCode = 1;
  } else {
    console.log("Scale gates passed.");
  }
}

if (childTier !== undefined) await runChild();
else await main();
