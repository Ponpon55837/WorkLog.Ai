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
const reportArgument = args.find((argument) => argument.startsWith("--report="))?.slice("--report=".length);
const runsArgument = Number(args.find((argument) => argument.startsWith("--runs="))?.slice("--runs=".length) ?? 15);
const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const knownViolationsPath = join(fileURLToPath(new URL(".", import.meta.url)), "scale-known-violations.json");

if (tiers.some((tier) => !["S", "M", "L"].includes(tier))) throw new Error("--tier takes S, M and L, comma separated.");
if (!Number.isSafeInteger(runsArgument) || runsArgument < 3)
  throw new Error("--runs must be an integer of at least 3.");

const { budgetViolation, withReadProbe } = await import(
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
  "sessions.list (query)": (result) => result.items.length > 0,
  "session.detail": (result) => result.events.length > 0,
  "knowledge.list": (result) => result.items.length > 0,
  "knowledge.search.compact": (result) => result.items.length > 0,
  "knowledge.history": (result) => result.history.length > 0,
  "outstanding.list": (result) => result.items.length > 0,
  "agentReads.list": (result) => result.items.length > 0,
  "graph (first page)": (result) => result.nodes.length > 0 && result.edges.length > 0,
  "graph (next page)": (result) => result.nodes.length > 0,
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
  "knowledgePage.versions": (result) => result.versions.length > 0,
  "knowledgePage.context": (result) => result.sessions.length > 0,
  "getContext (task)": (result) => result.relevant.knowledge.length > 0 && result.pendingOutstandingItemsTotal > 0,
  recall: (result) => result.hits.length > 0,
  relatedWork: (result) => result.items.length > 0,
  "report (year)": (result) => result.sessions.length > 0,
  "candidates.context": (result) => result.sessions.length > 0,
  "agentReview.pending": (result) => result.projects.length > 0,
};

function checkResult(entry, result) {
  const outcome = result?.outcome;
  if (result === undefined || outcome === "skipped" || outcome === "not_found" || outcome === "rejected") {
    throw new Error(`Case "${entry.name}" did not return data (${String(outcome)}).`);
  }
  if (!entry.nonEmpty(result))
    throw new Error(`Case "${entry.name}" returned an empty result, so it measured nothing.`);
}

function buildCases(context) {
  const { store, refs } = context;
  const big = refs.projects[0];
  const bigSession = store.getSessionById(refs.newestSessionIds[0]);
  const graphFirst = store.getGraph({ projectId: big.id, pageSize: GRAPH_PAGE_SIZE });
  if (!graphFirst.nextCursor) throw new Error("The graph benchmark needs a second page; the first page had no cursor.");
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
      items: 100,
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
  return caseFilter ? cases.filter((entry) => entry.name.includes(caseFilter)) : cases;
}

function measureCase(context, entry) {
  const first = entry.run();
  checkResult(entry, first);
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
    statements: totals.executions,
    rows: totals.rows,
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
      const violation = budgetViolation(entry.budget, entry.items, entry);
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
      if (!small.budget && big.rows > small.rows * ROW_GROWTH_FACTOR + ROW_GROWTH_SLACK) {
        note(small.name, "rows", `rows ${small.rows} at S, ${big.rows} at ${largest}`);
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
      const needsGrowth = entry.gate === "growth" || entry.gate === "rows";
      if (needsGrowth && (!comparedGrowth || (entry.onlyAt && entry.onlyAt !== largest))) continue;
      if (entry.gate === "write" && !largest) continue;
      if (name !== "finalizeSession" && !results[tiers[0]].cases.some((candidate) => candidate.name === name)) continue;
      const message = `${name}: known violation for the ${entry.gate} gate now passes; remove it from scale-known-violations.json`;
      // Timing gates are noisy, so a stale timing entry is reported only; row counts and budgets are exact.
      if (entry.gate === "rows" || entry.gate === "budget") failures.push(message);
      else staleTiming.push(message);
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
  console.log(`Generating tier ${tier}...`);
  const generated = await generateScaleDatabase({
    tier,
    directory: join(workspace, tier),
    repositoryRoot,
    log: (message) => console.log(`  ${message}`),
  });
  const request = generated.store.requestKnowledgeCandidates(generated.refs.projects[0].root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error("Could not open a candidate request.");
  const context = {
    store: generated.store,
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
  return {
    summary,
    remeasure(names) {
      const wanted = new Set(names);
      for (const entry of buildCases(context).filter((candidate) => wanted.has(candidate.name))) {
        const again = measureCase(context, entry);
        const index = summary.cases.findIndex((candidate) => candidate.name === entry.name);
        if (index >= 0 && again.p90Ms < summary.cases[index].p90Ms) summary.cases[index] = again;
      }
      if (wanted.has("finalizeSession")) {
        const again = measureFinalize(context);
        if (again.p90Ms < summary.finalize.p90Ms) summary.finalize = again;
      }
      return summary;
    },
    close() {
      context.store.close();
      rmSync(workspace, { recursive: true, force: true });
    },
  };
}

/** One tier per child process, so RSS and JIT warm-up belong to that tier alone. */
async function runChild() {
  const tier = childTier;
  let measured;
  try {
    measured = await measureTier(tier);
  } catch (error) {
    process.send?.({ type: "error", message: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  }
  process.send?.({ type: "result", summary: measured.summary });
  process.on("message", (message) => {
    if (message.type === "remeasure") process.send?.({ type: "result", summary: measured.remeasure(message.names) });
    if (message.type === "close") {
      measured.close();
      process.exit(0);
    }
  });
}

function startTier(tier) {
  const passthrough = args.filter((argument) => !argument.startsWith("--tier=") && argument !== "--check");
  const child = fork(fileURLToPath(import.meta.url), [`--child-tier=${tier}`, ...passthrough], { stdio: "inherit" });
  const waiting = [];
  let failure;
  child.on("message", (message) => {
    if (message.type === "error") failure = new Error(`Tier ${tier}: ${message.message}`);
    waiting.shift()?.(message);
  });
  child.on("exit", (code) => {
    if (code !== 0 && failure === undefined) failure = new Error(`Tier ${tier} exited with code ${String(code)}.`);
    while (waiting.length > 0) waiting.shift()({ type: "error", message: failure?.message ?? "exited" });
  });
  const next = () =>
    new Promise((resolveMessage) => {
      waiting.push(resolveMessage);
    });
  return {
    async result() {
      const message = await next();
      if (message.type === "error") throw failure ?? new Error(message.message);
      return message.summary;
    },
    async remeasure(names) {
      child.send({ type: "remeasure", names });
      return this.result();
    },
    close() {
      if (child.connected) child.send({ type: "close" });
    },
  };
}

async function main() {
  const results = {};
  const workers = {};
  try {
    const finalizeByTier = {};
    for (const tier of tiers) {
      workers[tier] = startTier(tier);
      results[tier] = await workers[tier].result();
      finalizeByTier[tier] = results[tier].finalize;
    }
    let { failures, reported, staleTiming } = evaluate(results, finalizeByTier);
    const retry = failures.filter((message) => message.includes("growth gate") || message.includes("write gate"));
    if (retry.length > 0) {
      console.log("\nRe-measuring failed timing cases once...");
      const names = retry.map((message) => message.split(":")[0]);
      for (const tier of tiers) {
        results[tier] = await workers[tier].remeasure(names);
        finalizeByTier[tier] = results[tier].finalize;
      }
      ({ failures, reported, staleTiming } = evaluate(results, finalizeByTier));
    }
    const reportPath = reportArgument ?? join(tmpdir(), `work-intelligence-scale-${tiers.join("")}.json`);
    writeFileSync(
      reportPath,
      `${JSON.stringify({ node: process.version, platform: process.platform, tiers, results, knownViolationsReported: reported, staleTimingEntries: staleTiming, failures }, null, 2)}\n`,
    );
    console.log(`\nReport written to ${reportPath}`);
    for (const entry of reported) console.log(`known violation: ${entry.name} (${entry.gate}): ${entry.detail}`);
    for (const message of staleTiming) console.log(`note: ${message}`);
    if (failures.length > 0) {
      for (const message of failures) console.error(`FAIL ${message}`);
      if (checkMode) process.exitCode = 1;
    } else {
      console.log("Scale gates passed.");
    }
  } finally {
    for (const worker of Object.values(workers)) worker.close();
  }
}

if (childTier !== undefined) await runChild();
else await main();
