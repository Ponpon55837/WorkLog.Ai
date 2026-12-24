/*
 * Path search on the Scale bench's synthetic data (#659): the fixed questions, judged against an unbudgeted search.
 *
 *   node packages/storage/bench/path-search.bench.mjs --tier=L [--runs=5] [--out=FILE] [--write-lists]
 *
 * The committed lists (path-search-fixed.json, path-search-holdout.json) must equal what the generator makes from the
 * data; `--write-lists` rewrites the tier's lists. The holdout questions are generated and given a truth, and never
 * put to the product: only their count and hash are reported. Exits 1 when a complete answer is wrong or a returned
 * path is not a path of the data. The product's budgets are read, never set.
 *
 * Answers are the public `getGraphPath`. Candidate and scanned-Session counts are not part of a complete answer, so
 * they are counted around the search's candidate stream and scan cost, and checked against the `examined` values a
 * partial answer states.
 */
import console from "node:console";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { identityReport } from "./lib/path-identity.mjs";
import { judgeAnswer, summarizeGroup, violationsOf } from "./lib/path-judge.mjs";
import {
  FIXED_SEED,
  HOLDOUT_SEED,
  generateQuestions,
  questionKey,
  resolveQuestion,
  serializeQuestions,
} from "./lib/path-questions.mjs";
import { readPathModel, truthDistance } from "./lib/path-truth.mjs";
import { SCALE_SEED, generateScaleDatabase } from "./lib/synthetic-scale.mjs";
import { fixtureRoot, pinClock, seedRandomUuids } from "./lib/work-baseline.mjs";

/** A search is synchronous and cannot be stopped from here; a slower answer is counted as timed out after the fact. */
const TIMEOUT_MS = 10_000;

const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const tier = option("tier", "S");
const runs = Number(option("runs", "5"));
const out = option("out", undefined);
const writeLists = args.includes("--write-lists");
if (!["S", "M", "L"].includes(tier)) throw new Error("--tier takes S, M or L.");
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer.");

const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const dist = (file) => import(pathToFileURL(resolve(repositoryRoot, "packages/storage/dist", file)).href);
const { WorkIntelligenceStore, withReadProbe } = await dist("index.js");
const { GraphPathSearch } = await dist("graph-path-search.js");
const { WINDOW_REGISTRY } = await dist("query/window-registry.js");

const limitOf = (id) => {
  const window = WINDOW_REGISTRY.find((entry) => entry.id === id);
  if (!window) throw new Error(`No window ${id}`);
  return window.limit;
};
const budget = {
  maxEdges: limitOf("graph.pathSearch"),
  maxScannedSessions: limitOf("graph.pathSearch.scan"),
  timeoutMs: TIMEOUT_MS,
};

/** Counts what the search charged: candidates up to the meter, and the scan costs it accepted. */
function countSearchWork() {
  const work = { yielded: 0, scanned: 0 };
  const prototype = GraphPathSearch.prototype;
  const { candidates, scanCost } = prototype;
  prototype.candidates = function* (id) {
    for (const candidate of candidates.call(this, id)) {
      work.yielded += 1;
      yield candidate;
    }
  };
  prototype.scanCost = function (id) {
    const cost = scanCost.call(this, id);
    if (work.scanned + cost <= budget.maxScannedSessions) work.scanned += cost;
    return cost;
  };
  return {
    work,
    restore: () => Object.assign(prototype, { candidates, scanCost }),
  };
}

function measure(store, model, question) {
  const query = resolveQuestion(model, question);
  const counter = countSearchWork();
  let probed;
  try {
    probed = withReadProbe(store.databaseHandle, () => store.getGraphPath(query));
  } finally {
    counter.restore();
  }
  const answer = probed.value;
  // The bounded read looks one row past a spent meter without charging it.
  const candidates = query.includeDerived ? null : Math.min(counter.work.yielded, budget.maxEdges);
  const scanned = query.includeDerived ? null : counter.work.scanned;
  if (!query.includeDerived && answer.completeness.state === "partial") {
    for (const window of [answer.completeness.unresumable, ...(answer.completeness.alsoUnresumable ?? [])]) {
      const counted = window.window === "graph.pathSearch" ? candidates : scanned;
      if (window.examined !== counted)
        throw new Error(`${window.window}: the answer states ${window.examined}, the bench counted ${counted}.`);
    }
  }
  const samples = [];
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    store.getGraphPath(query);
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return {
    ...question,
    ...judgeAnswer(model, query, answer),
    candidates,
    scanned,
    rows: probed.totals.rows,
    ms: Number(samples[Math.floor((samples.length - 1) / 2)].toFixed(2)),
  };
}

const lists = [
  { kind: "fixed", seed: FIXED_SEED, path: fileURLToPath(new URL("path-search-fixed.json", import.meta.url)) },
  { kind: "holdout", seed: HOLDOUT_SEED, path: fileURLToPath(new URL("path-search-holdout.json", import.meta.url)) },
];
const readList = ({ kind, seed, path }) =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { kind, seed, dataSeed: SCALE_SEED, budget, tiers: {} };

function checkOrWrite(list, groups) {
  const stored = readList(list);
  if (writeLists) {
    Object.assign(stored, { seed: list.seed, dataSeed: SCALE_SEED, budget });
    stored.tiers[tier] = groups;
    writeFileSync(list.path, `${JSON.stringify(stored, null, 2)}\n`);
    return;
  }
  if (JSON.stringify(stored.budget) !== JSON.stringify(budget))
    throw new Error(`The ${list.kind} list was made for another budget: ${JSON.stringify(stored.budget)}`);
  if (!stored.tiers[tier] || serializeQuestions(stored.tiers[tier]) !== serializeQuestions(groups))
    throw new Error(`The ${list.kind} list of tier ${tier} is not what the generator makes from this data.`);
}

// Seeded ids and a fixed clock, so a tier is the same data in every run.
seedRandomUuids();
pinClock();
const { directory: workspace, root } = fixtureRoot("work-intelligence-path-");
let store;
try {
  console.log(`Generating tier ${tier}...`);
  const generated = await generateScaleDatabase({
    tier,
    directory: resolve(root, tier),
    repositoryRoot,
    log: (message) => console.log(`  ${message}`),
  });
  store = generated.store;
  const model = readPathModel(store.databaseHandle);

  const fixed = generateQuestions(model, { seed: FIXED_SEED });
  const holdout = generateQuestions(model, {
    seed: HOLDOUT_SEED,
    exclude: new Set(Object.values(fixed).flat().map(questionKey)),
  });
  checkOrWrite(lists[0], fixed);
  checkOrWrite(lists[1], holdout);
  for (const question of Object.values(holdout).flat()) {
    const query = resolveQuestion(model, question);
    truthDistance(model, query.from, query.to, query);
  }

  const questions = {};
  /** @type {Record<string, ReturnType<typeof summarizeGroup>>} */
  const groups = {};
  for (const [name, list] of Object.entries(fixed)) {
    questions[name] = list.map((question) => measure(store, model, question));
    groups[name] = summarizeGroup(questions[name], { timeoutMs: TIMEOUT_MS });
    console.log(name, JSON.stringify(groups[name]));
  }
  const violations = violationsOf(groups);
  const identity = identityReport(WorkIntelligenceStore);
  if (identity.questions.some((question) => question.wrongComplete))
    violations.push("identity: a complete answer differs from the truth");
  const report = {
    tier,
    node: process.version,
    runs,
    budget,
    fixed: {
      count: Object.values(fixed).flat().length,
      sha256: createHash("sha256").update(serializeQuestions(fixed)).digest("hex"),
    },
    holdout: {
      count: Object.values(holdout).flat().length,
      sha256: createHash("sha256").update(serializeQuestions(holdout)).digest("hex"),
    },
    groups,
    identity,
    violations,
    questions,
  };
  console.log(`holdout: ${JSON.stringify(report.holdout)}`);
  console.log(`identity: ${JSON.stringify(identity, null, 1)}`);
  if (out) writeFileSync(resolve(out), `${JSON.stringify(report, null, 2)}\n`);
  for (const violation of violations) console.error(`RED ${violation}`);
  process.exitCode = violations.length > 0 ? 1 : 0;
} finally {
  store?.close();
  rmSync(workspace, { recursive: true, force: true });
}
