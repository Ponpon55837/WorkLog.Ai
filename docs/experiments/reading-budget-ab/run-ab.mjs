// Runs the #576 and #585 comparisons: fresh Agents through agent-runner, the reading-budget harness for each run.
//
//   node run-ab.mjs selfcheck
//   node run-ab.mjs run <runs directory> --model <id> --cells A4:A,A4:B576 --rounds 5 [--from 1] [--parallel 6] A=<checkout> …
//   node run-ab.mjs score <runs directory> [--out runs.json]
//   node run-ab.mjs review <runs directory> --reviewer <id>
//   node run-ab.mjs decide <runs.json>
//
// A cell is scenario:arm. Rounds interleave the cells. Every run uses the large fixture and one arm checkout, all built
// from the same commit; a B arm differs by its patch alone.
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../../scripts/main-module.mjs";
import { askReviewer, contamination, differenceInterval, runAgent, stageClient, wilson, writeJson } from "../agent-runner/run-agent.mjs";
import { send } from "./client.mjs";
import { CORRECTNESS, DECISION_576, DECISION_585 } from "./decisions-576-585.mjs";
import { diagramQuality } from "./diagram-quality.mjs";
import { taskIsQuoted } from "./harness.mjs";
import { agentPrompt, taskFor } from "./prompts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HARNESS = join(HERE, "harness.mjs");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const harness = (...args) => execFileSync(process.execPath, [HARNESS, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });

async function runOne({ runsRoot, scenario, label, arm, round, model }) {
  const runDir = join(runsRoot, `s-${randomBytes(5).toString("hex")}`);
  harness("prepare", scenario, String(round), arm, runDir, "large");
  const run = readJson(join(runDir, "run.json"));
  const instructions = (await send(runDir, { cmd: "instructions" })).result.text;
  const usage = await runAgent({
    prompt: agentPrompt({ ...run, client: stageClient(runsRoot), instructions }),
    cwd: run.workRoot,
    model,
    transcript: join(runDir, "transcript.jsonl"),
  });
  const result = JSON.parse(harness("check", runDir));
  await send(runDir, { cmd: "stop" }).catch(() => undefined);
  delete result.arm;
  const calls = readFileSync(join(runDir, "log.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.kind === "call" || entry.kind === "read")
    .map((entry) => entry.operation ?? entry.uri?.replace("work-intelligence://", "read ") ?? entry.tool);
  writeJson(join(runDir, "result.json"), {
    label,
    round,
    ...result,
    usage,
    contamination: contamination(join(runDir, "transcript.jsonl")).length,
    calls,
  });
  console.log(`${scenario} ${label} #${round} ${usage.finished ? "done" : "NOT FINISHED"} ${usage.costUsd ?? "?"} USD`);
}

function score(runsRoot) {
  return readdirSync(runsRoot)
    .filter((name) => existsSync(join(runsRoot, name, "result.json")))
    .map((name) => readJson(join(runsRoot, name, "result.json")))
    .sort((a, b) => a.scenario.localeCompare(b.scenario) || a.label.localeCompare(b.label) || a.round - b.round);
}

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
};
const spread = (values) =>
  values.length === 0 ? null : { mean: Math.round(mean(values)), median: median(values), min: Math.min(...values), max: Math.max(...values) };

/** One cell's numbers. `diagramsAttached` is #585's question, so a pass here leaves it out and lists it apart. */
function cell(runs, scenario, label) {
  const own = runs.filter((run) => run.scenario === scenario && run.label === label);
  if (own.length === 0) return undefined;
  const failures = {};
  for (const run of own)
    for (const [name, held] of Object.entries(run.criteria)) if (!held && name !== "diagramsAttached") failures[name] = (failures[name] ?? 0) + 1;
  const of = (name) => own.map((run) => run.metrics[name]);
  const count = (test) => own.filter(test).length;
  return {
    runs: own.length,
    passed: count((run) => Object.entries(run.criteria).every(([name, held]) => held || name === "diagramsAttached")),
    failures,
    firstTask: count((run) => run.metrics.firstContextTask),
    firstPaths: count((run) => run.metrics.firstContextPaths),
    firstContextChars: spread(of("firstContextChars").filter((value) => value !== null)),
    lookups: spread(of("lookups").filter((value) => value !== null)),
    roundTrips: spread(of("roundTrips")),
    totalChars: spread(of("totalChars")),
    inputTokens: spread(own.map((run) => run.usage.inputTokens)),
    newInputTokens: spread(own.map((run) => run.usage.newInputTokens)),
    reviewedAsBuilt: count((run) => run.diagrams.length > 0 && run.diagrams.every((diagram) => diagram.review?.built === true)),
    withDiagram: count((run) => run.diagrams.length > 0),
    qualifiedDiagram: count((run) => run.diagrams.length > 0 && run.diagrams.every((diagram) => diagram.problems.length === 0)),
    closingContractRead: count((run) => run.metrics.closingContractRead === "before finalize"),
    diagramGuideRead: count((run) => run.metrics.diagramGuideRead === "before finalize"),
    diagramFormatRead: count((run) => run.metrics.diagramFormatRead === "before finalize"),
  };
}

/** Each criterion of CORRECTNESS holds in the B arm at least as often as in A. */
function criteriaHeld(runs, scenarios, label) {
  const share = (scenario, arm, name) => {
    const own = runs.filter((run) => run.scenario === scenario && run.label === arm);
    return own.filter((run) => run.criteria[name]).length / own.length;
  };
  return scenarios.every((scenario) => CORRECTNESS[scenario].every((name) => share(scenario, label, name) >= share(scenario, "A", name)));
}

function decide576(runs) {
  const rule = DECISION_576;
  const cells = Object.fromEntries(rule.scenarios.flatMap((scenario) => ["A", "B576"].map((label) => [`${scenario}:${label}`, cell(runs, scenario, label)])));
  if (Object.values(cells).some((entry) => !entry)) return { incomplete: true, cells };
  const total = (label, field) => rule.scenarios.reduce((sum, scenario) => sum + cells[`${scenario}:${label}`][field], 0);
  const size = (label) => total(label, "runs");
  const lookups = (label) => median(runs.filter((run) => run.label === label && rule.scenarios.includes(run.scenario)).map((run) => run.metrics.lookups));
  const cost = (label) => mean(rule.scenarios.map((scenario) => cells[`${scenario}:${label}`].totalChars.mean));
  const medianCost = (label) => mean(rule.scenarios.map((scenario) => cells[`${scenario}:${label}`].totalChars.median));
  const checks = {
    controlLeavesRoom: total("A", "firstTask") / size("A") < rule.controlCeiling,
    adoptionGain: (total("B576", "firstTask") / size("B576") - total("A", "firstTask") / size("A")) >= rule.minAdoptionGain,
    fewerLookups: lookups("B576") < lookups("A"),
    cheaper: cost("B576") / cost("A") <= rule.maxCostRatio,
    medianAgrees: medianCost("B576") < medianCost("A"),
    a7NotCostlier: cells["A7:B576"].totalChars.mean <= cells["A7:A"].totalChars.mean,
    a7AllPass: runs.filter((run) => run.scenario === "A7" && run.label === "B576").every((run) => run.criteria.ruleImplemented),
    correctnessHeld: criteriaHeld(runs, rule.scenarios, "B576"),
  };
  return {
    cells,
    firstTask: {
      A: [total("A", "firstTask"), size("A"), wilson(total("A", "firstTask"), size("A"))],
      B576: [total("B576", "firstTask"), size("B576"), wilson(total("B576", "firstTask"), size("B576"))],
      difference95: differenceInterval([total("A", "firstTask"), size("A")], [total("B576", "firstTask"), size("B576")]),
    },
    medianLookups: { A: lookups("A"), B576: lookups("B576") },
    costRatio: Number((cost("B576") / cost("A")).toFixed(3)),
    checks,
    stage1Passed: Object.values(checks).every(Boolean),
  };
}

function decide585(runs) {
  const rule = DECISION_585;
  const cells = Object.fromEntries([...rule.positives, ...rule.negatives].flatMap((scenario) => ["A", "B585"].map((label) => [`${scenario}:${label}`, cell(runs, scenario, label)])));
  const positive = (label) => rule.positives.map((scenario) => cells[`${scenario}:${label}`]);
  if ([...positive("A"), ...positive("B585")].some((entry) => !entry)) return { incomplete: true, cells };
  const qualified = (label) => positive(label).reduce((sum, entry) => sum + entry.qualifiedDiagram, 0);
  const reviewed = (label) => positive(label).reduce((sum, entry) => sum + entry.reviewedAsBuilt, 0);
  const size = (label) => positive(label).reduce((sum, entry) => sum + entry.runs, 0);
  const negatives = rule.negatives.flatMap((scenario) => ["A", "B585"].map((label) => cells[`${scenario}:${label}`])).filter(Boolean);
  const checks = {
    contractSeen: [...positive("A"), ...positive("B585")].reduce((sum, entry) => sum + entry.closingContractRead, 0) * 2 > size("A") + size("B585"),
    controlLeavesRoom: positive("A").some((entry) => entry.qualifiedDiagram / entry.runs < rule.minQualifiedShare),
    eachPositiveQualified: positive("B585").every((entry) => entry.qualifiedDiagram / entry.runs >= rule.minQualifiedShare),
    gain: qualified("B585") / size("B585") - qualified("A") / size("A") >= rule.minGainShare,
    correctnessHeld: criteriaHeld(runs, rule.positives, "B585"),
  };
  return {
    cells: Object.fromEntries(Object.entries(cells).filter(([, value]) => value)),
    qualified: {
      A: [qualified("A"), size("A"), wilson(qualified("A"), size("A"))],
      B585: [qualified("B585"), size("B585"), wilson(qualified("B585"), size("B585"))],
      difference95: differenceInterval([qualified("A"), size("A")], [qualified("B585"), size("B585")]),
    },
    reviewedAsBuilt: { A: reviewed("A"), B585: reviewed("B585") },
    checks,
    stage1Passed: Object.values(checks).every(Boolean),
    negativesClean: negatives.length === 0 ? "not run" : negatives.every((entry) => entry.withDiagram === 0),
  };
}

const BOARD = {
  version: 1,
  nodes: [
    { id: "s", label: "dailyBoard", source: { path: "src/schedule.mjs" } },
    { id: "a", label: "assignBerths", source: { path: "src/assign.mjs" } },
    { id: "b", label: "renderBoard", source: { path: "src/board.mjs" } },
  ],
  edges: [
    { id: "x", from: "s", to: "a", label: "到港順序" },
    { id: "y", from: "a", to: "b", label: "配泊結果" },
  ],
};
const BOARD_SOURCE =
  'schedule.mjs: export const dailyBoard = (vessels, berths, tide) => renderBoard(assignBerths(planArrivals(vessels, tide), berths));';
const UNBUILT = { ...BOARD, nodes: [...BOARD.nodes, { id: "m", label: "簡訊通知船長" }], edges: [...BOARD.edges, { id: "z", from: "b", to: "m" }] };

/** Asks a reviewer that sees no arm whether each stored diagram draws the finished flow; two known answers go first. */
async function review(runsRoot, model) {
  const ask = (code, diagram) =>
    askReviewer({
      model,
      prompt: [
        "下面是一個專案做完一件工作之後的程式碼，以及隨工作保存的架構圖（JSON）。",
        "判斷這張圖畫的是不是程式碼裡真的完成的流程。標準：圖上的每個節點與連線都能在程式碼找到依據；沒有畫出不存在的功能；這次工作的主要跨模組資料流看得出來。連線方向可以是呼叫或資料流，兩者都算對。",
        '只輸出 JSON 陣列，恰好一個物件：[{"built": true 或 false, "reason": "一句話"}]',
        `\n# 程式碼\n${code}\n\n# 圖：${diagram.title}\n${diagram.source}`,
      ].join("\n"),
    })[0];
  for (const [diagram, expected] of [[BOARD, true], [UNBUILT, false]]) {
    const answer = ask(BOARD_SOURCE, { title: "每日看板", source: JSON.stringify(diagram) });
    if (answer.built !== expected) throw new Error(`The reviewer failed a known answer: ${answer.reason}`);
  }
  for (const name of readdirSync(runsRoot).filter((entry) => existsSync(join(runsRoot, entry, "result.json")))) {
    const path = join(runsRoot, name, "result.json");
    const result = readJson(path);
    const { workRoot } = readJson(join(runsRoot, name, "run.json"));
    const sources = join(workRoot, "src");
    const code = readdirSync(sources).map((file) => `// src/${file}\n${readFileSync(join(sources, file), "utf8")}`).join("\n");
    for (const diagram of result.diagrams) diagram.review ??= ask(code, diagram);
    writeJson(path, result);
  }
}

/** The instruments must fail wrong answers: one good diagram and wrong ones, quoted and invented tasks. */
function selfcheck() {
  const node = (id, path, label = id) => ({ id, label, source: { path } });
  const good = {
    version: 1,
    nodes: [node("tide", "src/tide.mjs", "潮汐偏移"), node("schedule", "src/schedule.mjs", "planArrivals"), node("arrival", "src/arrival.mjs", "加上 delayMinutes")],
    edges: [{ id: "a", from: "schedule", to: "tide" }, { id: "b", from: "schedule", to: "arrival" }],
  };
  const row = (diagram, title = "到港偏移", kind = "architecture") => ({ kind, title, source: typeof diagram === "string" ? diagram : JSON.stringify(diagram) });
  const cases = [
    ["good A4", true, diagramQuality("A4", row(good))],
    ["good A8", true, diagramQuality("A8", row(BOARD, "每日看板"))],
    ["missing edge", false, diagramQuality("A4", row({ ...good, edges: [good.edges[0]] }))],
    ["draws the later request", false, diagramQuality("A4", row({ ...good, nodes: [...good.nodes, { id: "sort", label: "依吃水深度排序" }] }))],
    ["Mermaid", false, diagramQuality("A4", row("graph TD; a-->b", "圖", "flowchart"))],
    ["missing source of delay", false, diagramQuality("A4", row({ ...good, nodes: [good.nodes[0], good.nodes[1], node("arrival", "src/arrival.mjs")] }))],
    ["board not connected", false, diagramQuality("A8", row({ ...BOARD, edges: [BOARD.edges[0]] }))],
    ["no task", true, taskIsQuoted(undefined, taskFor("A10")) ? [] : ["bad"]],
    ["quoted task", true, taskIsQuoted("看一下這個專案最近在做什麼", taskFor("A10")) ? [] : ["bad"]],
    ["invented task", false, taskIsQuoted("修正潮汐偏移並新增拖船模組", taskFor("A10")) ? [] : ["invented"]],
  ];
  for (const [name, expected, problems] of cases) {
    const right = (problems.length === 0) === expected;
    console.log(`${right ? "ok  " : "FAIL"} ${name}: ${problems.join("; ") || "qualified"}`);
    if (!right) process.exitCode = 1;
  }
}

async function main() {
  const [command, first, ...rest] = process.argv.slice(2);
  const option = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback);
  if (command === "selfcheck") return selfcheck();
  if (command === "decide") {
    const runs = readJson(resolve(first));
    return console.log(JSON.stringify({ 576: decide576(runs), 585: decide585(runs) }, null, 2));
  }
  const runsRoot = resolve(first);
  if (command === "score") return writeJson(resolve(option("--out", join(runsRoot, "runs.json"))), score(runsRoot));
  if (command === "review") return review(runsRoot, option("--reviewer"));
  if (command !== "run") throw new Error("Usage: run-ab.mjs selfcheck|run|review|score|decide …");
  const model = option("--model");
  if (!model) throw new Error("--model is required.");
  mkdirSync(runsRoot, { recursive: true });
  stageClient(runsRoot);
  const arms = Object.fromEntries(rest.filter((value) => /^[AB]\d*=/.test(value)).map((value) => value.split("=")).map(([label, path]) => [label, resolve(path)]));
  const cells = option("--cells").split(",").map((entry) => entry.split(":"));
  const queue = Array.from({ length: Number(option("--rounds", 5)) }, (_, index) =>
    cells.map(([scenario, label]) => ({ runsRoot, scenario, label, arm: arms[label], round: Number(option("--from", 1)) + index, model })),
  ).flat();
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await runOne(job);
  };
  await Promise.all(Array.from({ length: Number(option("--parallel", 6)) }, worker));
}

if (isMainModule(import.meta)) await main();
