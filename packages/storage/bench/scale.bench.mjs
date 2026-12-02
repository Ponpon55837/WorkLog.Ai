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

function checkResult(name, result) {
  const outcome = result?.outcome;
  if (result === undefined || outcome === "skipped" || outcome === "not_found" || outcome === "rejected") {
    throw new Error(`Case "${name}" did not return data (${String(outcome)}).`);
  }
}

function buildCases(context) {
  const { store, refs } = context;
  const big = refs.projects[0];
  const bigSession = store.getSessionById(refs.newestSessionIds[0]);
  const graphFirst = store.getGraph({ projectId: big.id });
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
    { name: "graph (first page)", items: 180, run: () => store.getGraph({ projectId: big.id }) },
    ...(graphFirst.nextCursor
      ? [
          {
            name: "graph (next page)",
            items: 180,
            run: () => store.getGraph({ projectId: big.id, cursor: graphFirst.nextCursor }),
          },
        ]
      : []),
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
  return caseFilter ? cases.filter((entry) => entry.name.includes(caseFilter)) : cases;
}

function measureCase(context, entry) {
  const first = entry.run();
  checkResult(entry.name, first);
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
      failures.push(
        `${name}: known violation for the ${entry.gate} gate now passes; remove it from scale-known-violations.json`,
      );
    }
  }
  return { failures, reported };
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

async function main() {
  const workspace = mkdtempSync(join(tmpdir(), "work-intelligence-scale-"));
  const results = {};
  const contexts = {};
  try {
    for (const tier of tiers) {
      console.log(`Generating tier ${tier}...`);
      const generated = await generateScaleDatabase({
        tier,
        directory: join(workspace, tier),
        repositoryRoot,
        log: (message) => console.log(`  ${message}`),
      });
      const request = generated.store.requestKnowledgeCandidates(generated.refs.projects[0].root);
      if (request.outcome !== "knowledge_candidate_request") throw new Error("Could not open a candidate request.");
      contexts[tier] = {
        store: generated.store,
        refs: generated.refs,
        candidateRequestId: request.request.id,
        stats: generated.stats,
      };
    }
    const finalizeByTier = {};
    for (const tier of tiers) {
      const context = contexts[tier];
      const cases = buildCases(context).map((entry) => measureCase(context, entry));
      const finalize = measureFinalize(context);
      finalizeByTier[tier] = finalize;
      results[tier] = {
        stats: context.stats,
        rssMb: round(process.memoryUsage().rss / 1048576, 0),
        cases,
        finalize,
      };
      printTable(tier, results[tier]);
    }
    let { failures, reported } = evaluate(results, finalizeByTier);
    const retry = failures.filter((message) => message.includes("growth gate") || message.includes("write gate"));
    if (retry.length > 0) {
      console.log("\nRe-measuring failed timing cases once...");
      for (const tier of tiers) {
        const context = contexts[tier];
        const names = new Set(retry.map((message) => message.split(":")[0]));
        for (const entry of buildCases(context).filter((candidate) => names.has(candidate.name))) {
          const again = measureCase(context, entry);
          const index = results[tier].cases.findIndex((candidate) => candidate.name === entry.name);
          if (index >= 0 && again.p90Ms < results[tier].cases[index].p90Ms) results[tier].cases[index] = again;
        }
        if (names.has("finalizeSession")) {
          const again = measureFinalize(context);
          if (again.p90Ms < finalizeByTier[tier].p90Ms) finalizeByTier[tier] = again;
          results[tier].finalize = finalizeByTier[tier];
        }
      }
      ({ failures, reported } = evaluate(results, finalizeByTier));
    }
    const reportPath = reportArgument ?? join(tmpdir(), `work-intelligence-scale-${tiers.join("")}.json`);
    writeFileSync(
      reportPath,
      `${JSON.stringify({ node: process.version, platform: process.platform, tiers, results, knownViolationsReported: reported, failures }, null, 2)}\n`,
    );
    console.log(`\nReport written to ${reportPath}`);
    for (const entry of reported) console.log(`known violation: ${entry.name} (${entry.gate}): ${entry.detail}`);
    if (failures.length > 0) {
      for (const message of failures) console.error(`FAIL ${message}`);
      if (checkMode) process.exitCode = 1;
    } else {
      console.log("Scale gates passed.");
    }
  } finally {
    for (const context of Object.values(contexts)) context.store.close();
    rmSync(workspace, { recursive: true, force: true });
  }
}

await main();
