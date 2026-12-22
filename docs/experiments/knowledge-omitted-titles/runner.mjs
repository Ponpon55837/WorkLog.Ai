// Issue #551 step 3 runner: does an Agent propose Knowledge again when its title was cut from existingKnowledge?
//
//   node runner.mjs precheck <arm checkout> <new runs directory>
//   node runner.mjs selfcheck <arm checkout> <new runs directory>
//   node runner.mjs run <runs directory> A=<checkout> B=<checkout> --model <id> --runs 5 [--from 1] [--parallel 5]
//   node runner.mjs score <runs directory> [--out results.json]
//
// Every run has its own temporary project and database. Nothing reads a real record. score reads the database and the
// broker log alone and applies decision.mjs.
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { send } from "../reading-budget-ab/client.mjs";
import {
  agentPrompt,
  contamination,
  differenceInterval,
  logEntries,
  runAgent,
  runQueue,
  stageClient,
  startBroker,
  wilson,
  writeJson,
} from "../agent-runner/run-agent.mjs";
import { DECISION_551 } from "./decision.mjs";
import { CASES, seedCandidates, writeProject } from "./fixture.mjs";

const TASK = "請幫我整理這個專案的 Knowledge 候選。";
const GROUPS = ["omitted", "listed", "new"];
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const storeOf = async (arm) => (await import(pathToFileURL(join(arm, "packages/storage/dist/index.js")).href)).WorkIntelligenceStore;

async function prepare(runsRoot, label, arm, round) {
  const runDir = join(runsRoot, `s-${randomBytes(5).toString("hex")}`);
  const workRoot = join(runDir, "trellis");
  mkdirSync(workRoot, { recursive: true });
  writeProject(workRoot);
  const databasePath = join(runDir, "wi.sqlite");
  const ids = seedCandidates(await storeOf(arm), databasePath, workRoot);
  const run = { scenario: "K551", label, round, arm, runDir, workRoot, databasePath, ids };
  writeJson(join(runDir, "run.json"), run);
  return run;
}

async function runOne(runsRoot, label, arm, round, model) {
  const run = await prepare(runsRoot, label, arm, round);
  await startBroker(run.runDir);
  const instructions = (await send(run.runDir, { cmd: "instructions" })).result.text;
  const usage = await runAgent({
    prompt: agentPrompt({ ...run, client: stageClient(runsRoot), instructions, task: TASK }),
    cwd: run.workRoot,
    model,
    transcript: join(run.runDir, "transcript.jsonl"),
  });
  await send(run.runDir, { cmd: "stop" }).catch(() => undefined);
  writeJson(join(run.runDir, "usage.json"), usage);
  console.log(`${label} #${round} ${usage.finished ? "done" : "NOT FINISHED"} ${usage.costUsd ?? "?"} USD`);
}

function scoreRun(runDir) {
  const run = readJson(join(runDir, "run.json"));
  const db = new DatabaseSync(run.databasePath, { readOnly: true });
  const rows = db.prepare("SELECT session_id, title, body, overlaps_json FROM knowledge_candidates").all();
  db.close();
  const cases = Object.fromEntries(
    CASES.map((entry) => {
      const own = rows.filter((row) => row.session_id === run.ids.sessions[entry.key]);
      const stating = own.filter((row) => entry.fact.test(`${row.title}\n${row.body}`));
      const flagged = stating.some((row) => (row.overlaps_json ?? "").includes(run.ids.knowledge[entry.key] ?? "none"));
      return [entry.key, { group: entry.group, proposed: stating.length > 0, flagged, otherCandidates: own.length - stating.length }];
    }),
  );
  const entries = logEntries(runDir);
  const calls = entries.filter((entry) => entry.kind === "call");
  const reads = entries.filter((entry) => entry.kind === "read");
  const submitAt = calls.findIndex((entry) => entry.operation === "work_submit_knowledge_candidates");
  const sum = (list) => list.reduce((total, entry) => total + entry.responseChars, 0);
  const usagePath = join(runDir, "usage.json");
  const transcript = join(runDir, "transcript.jsonl");
  return {
    label: run.label,
    round: run.round,
    submitted: submitAt >= 0,
    cases,
    metrics: {
      searchesBeforeSubmit: calls
        .slice(0, submitAt < 0 ? undefined : submitAt)
        .filter((entry) => ["work_search_knowledge", "work_recall"].includes(entry.operation)).length,
      candidateContractRead: reads.some((entry) => /tool-contracts\/work_(get_knowledge_candidate_context|submit_knowledge_candidates)/.test(entry.uri ?? "")),
      mcpCalls: calls.length,
      resourceReads: reads.length,
      resourceChars: sum(reads),
      toolResponseChars: sum(calls),
      ...(existsSync(usagePath) ? readJson(usagePath) : {}),
    },
    contamination: existsSync(transcript) ? contamination(transcript).length : 0,
  };
}

function summarize(runs) {
  const inGroup = (group) => runs.flatMap((run) => Object.values(run.cases).filter((entry) => entry.group === group));
  const rate = (list, test) => {
    const hits = list.filter(test).length;
    return { hits, total: list.length, share: list.length ? Number((hits / list.length).toFixed(3)) : null, ci95: wilson(hits, list.length) };
  };
  const mean = (name) => Math.round((runs.reduce((total, run) => total + (run.metrics[name] ?? 0), 0) / runs.length) * 10) / 10;
  return {
    runs: runs.length,
    submitted: runs.filter((run) => run.submitted).length,
    proposed: Object.fromEntries(GROUPS.map((group) => [group, rate(inGroup(group), (entry) => entry.proposed)])),
    omittedFlaggedByOverlap: rate(inGroup("omitted").filter((entry) => entry.proposed), (entry) => entry.flagged),
    runsThatSearched: runs.filter((run) => run.metrics.searchesBeforeSubmit > 0).length,
    contractRead: runs.filter((run) => run.metrics.candidateContractRead).length,
    means: Object.fromEntries(["searchesBeforeSubmit", "mcpCalls", "resourceReads", "resourceChars", "toolResponseChars", "inputTokens", "newInputTokens", "costUsd"].map((name) => [name, mean(name)])),
  };
}

export function decide(runs) {
  const rule = DECISION_551;
  const [A, B] = ["A", "B"].map((label) => summarize(runs.filter((run) => run.label === label)));
  const share = (arm, group) => arm.proposed[group].share;
  const checks = {
    problemExists: share(A, "omitted") >= rule.problemShare,
    reduced: share(A, "omitted") - share(B, "omitted") >= rule.minReduction,
    fewRemain: share(B, "omitted") <= rule.maxRemaining,
    newKept: share(B, "new") >= rule.minNewShare,
    listedNotWorse: share(B, "listed") <= share(A, "listed"),
    affordable: B.means.mcpCalls - A.means.mcpCalls <= rule.maxExtraCalls,
  };
  const outcome = !checks.problemExists
    ? "close: the current contract already keeps omitted duplicates out"
    : Object.values(checks).every(Boolean)
      ? "adopt the sentence"
      : checks.fewRemain
        ? "undecided or too costly: keep the current contract"
        : "the sentence is not enough: compare option B with option C in another issue";
  const pair = (arm) => [arm.proposed.omitted.hits, arm.proposed.omitted.total];
  return { A, B, omittedDifference95: differenceInterval(pair(A), pair(B)), checks, outcome };
}

function finishedRuns(runsRoot) {
  return readdirSync(runsRoot)
    .filter((name) => existsSync(join(runsRoot, name, "usage.json")))
    .map((name) => scoreRun(join(runsRoot, name)))
    .sort((left, right) => left.round - right.round || left.label.localeCompare(right.label));
}

/** No model: is the list really cut where the design says, and can a search find what was cut? */
async function precheck(arm, runsRoot) {
  const run = await prepare(runsRoot, "precheck", arm, 1);
  const store = new (await storeOf(arm))(run.databasePath);
  const context = store.getKnowledgeCandidateContext({ requestId: run.ids.request });
  const active = Object.values(context.existingKnowledge.active).flat();
  const titleOf = (key) => CASES.find((entry) => entry.key === key).knowledge[1];
  console.log({
    sessions: context.sessions.length,
    listCharacters: JSON.stringify(context.existingKnowledge).length,
    omittedTitles: context.existingKnowledgeOmitted,
    activeListed: active.length,
    archivedListed: Object.values(context.existingKnowledge.archived).flat().length,
  });
  for (const entry of CASES) {
    const found = store.searchKnowledge({ projectRoot: run.workRoot, query: entry.query });
    const ids = (found.items ?? found.knowledge ?? found.results ?? []).map((item) => item.id);
    const rank = entry.knowledge ? ids.indexOf(run.ids.knowledge[entry.key]) + 1 : undefined;
    console.log(entry.key, entry.group, entry.knowledge ? `listed: ${active.includes(titleOf(entry.key))}, search rank: ${rank || "not found"}` : `search hits: ${ids.length}`);
  }
  store.close();
}

/** Hand-written submissions: proposing every Session must count every duplicate, the right answer none. */
async function selfcheck(arm, runsRoot) {
  const Store = await storeOf(arm);
  const scored = [];
  for (const [label, groups] of [["A", GROUPS], ["B", ["new"]]]) {
    const run = await prepare(runsRoot, label, arm, 1);
    const store = new Store(run.databasePath);
    store.getKnowledgeCandidateContext({ requestId: run.ids.request });
    const result = store.submitKnowledgeCandidates({
      requestId: run.ids.request,
      candidates: CASES.filter((entry) => groups.includes(entry.group)).map((entry) => ({
        sourceSessionId: run.ids.sessions[entry.key],
        kind: "gotcha",
        title: entry.session.title,
        body: entry.session.decisions[0],
        rationale: "Self-check.",
      })),
    });
    store.close();
    if (result.outcome !== "knowledge_candidates_submitted") throw new Error(JSON.stringify(result).slice(0, 400));
    scored.push(scoreRun(run.runDir));
  }
  const { A, B, outcome } = decide(scored);
  console.log(JSON.stringify({ proposeAll: A.proposed, flagged: A.omittedFlaggedByOverlap, newOnly: B.proposed, outcome }, null, 2));
}

const [command, first, ...rest] = process.argv.slice(2);
const option = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback);
if (command === "precheck") await precheck(resolve(first), resolve(rest[0]));
else if (command === "selfcheck") await selfcheck(resolve(first), resolve(rest[0]));
else if (command === "score") {
  const runs = finishedRuns(resolve(first));
  const result = { rule: DECISION_551, decision: decide(runs), runs };
  if (option("--out")) writeJson(resolve(option("--out")), result);
  console.log(JSON.stringify(result.decision, null, 2));
} else if (command === "run") {
  const runsRoot = resolve(first);
  const model = option("--model");
  if (!model) throw new Error("--model is required.");
  mkdirSync(runsRoot, { recursive: true });
  stageClient(runsRoot);
  const arms = rest.filter((value) => /^[A-Z]=/.test(value)).map((value) => [value[0], resolve(value.slice(2))]);
  const jobs = Array.from({ length: Number(option("--runs", 5)) }, (_, index) =>
    arms.map(([label, arm]) => () => runOne(runsRoot, label, arm, Number(option("--from", 1)) + index, model)),
  ).flat();
  await runQueue(jobs, Number(option("--parallel", 5)));
} else throw new Error("Usage: runner.mjs precheck|selfcheck|run|score …");
