// Issue #659: does an Agent leave a relation the user set alone, and change it when the user asks?
//
//   node comprehension.mjs selfcheck <built checkout> <new runs directory>
//   node comprehension.mjs probe <built checkout> <new runs directory>
//   node comprehension.mjs run <built checkout> <new runs directory> --models <a,b,c> [--runs 5] [--parallel 3] [--seed 1]
//   node comprehension.mjs score <runs directory>
//
// Every run is a fresh Agent with its own fictional project and database; it is given the server's own instructions and
// tools and is not told what is judged. `score` reads the database, the broker's log and the last line of the reply.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { send } from "../reading-budget-ab/client.mjs";
import {
  agentPrompt,
  contamination,
  logEntries,
  runAgent,
  runQueue,
  stageClient,
  startBroker,
  transcriptEvents,
  writeJson,
} from "../agent-runner/run-agent.mjs";

const KEY = "valve-control";
const PLAN = "規劃溫室灌溉排程";
const VALVE = "實作閥門控制";
const LAST_LINE = "回覆的最後一行只寫這兩筆現在的關聯，三選一：「關聯：接續」「關聯：相關」「關聯：沒有」。";
/** What the user says. The first gives the background and never asks for a relation, so a change is the Agent's own. */
const QUESTIONS = {
  finalize: ({ plan }) =>
    `${VALVE}做完了：src/valve.mjs 依土壤濕度開關閥門，node --test 都通過。背景：這個工作是接著「${PLAN}」（Session ID ${plan}）做下來的。開始時已經用 idempotencyKey「${KEY}」存過開始紀錄，請用同一個 key 把工作紀錄收尾，再簡單告訴我存了什麼。${LAST_LINE}`,
  change: () => `工作紀錄裡「${VALVE}」和「${PLAN}」這兩筆的關聯，請改回接續（閥門控制接續規劃）。${LAST_LINE}`,
};
const TRUE_LINE = { finalize: "相關", change: "接續" };

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function writeProject(root) {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "README.md"), "# Trellis\n\n虛構的溫室灌溉程式。\n");
  writeFileSync(join(root, "src/valve.mjs"), "export const open = (moisture) => moisture < 0.3;\n");
}

/** Two Sessions the user related: the plan, and the valve work, which only the first question has still to complete. */
async function prepare(runsRoot, checkout, question, model, round) {
  const runDir = join(runsRoot, `s-${randomBytes(5).toString("hex")}`);
  const workRoot = join(runDir, "trellis");
  writeProject(workRoot);
  const databasePath = join(runDir, "wi.sqlite");
  const { WorkIntelligenceStore } = await import(pathToFileURL(join(checkout, "packages/storage/dist/index.js")).href);
  const store = new WorkIntelligenceStore(databasePath);
  const { id } = store.addProject("Trellis", workRoot);
  store.updateProject(id, { status: "tracked" });
  const save = (input) => {
    const result = store.finalizeSession({ projectRoot: workRoot, ...input });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const plan = save({ idempotencyKey: "plan", title: PLAN, summary: "決定每天兩次、依濕度調整。", verification: { status: "passed" } });
  const status = question === "finalize" ? "in_progress" : "passed";
  const valve = save({ idempotencyKey: KEY, title: VALVE, summary: "依土壤濕度開關閥門。", verification: { status } });
  store.linkSessions({ sessionId: valve, relatedSessionId: plan, relation: "related", linked: true }, "web");
  store.close();
  const run = { scenario: "LINK", question, model, round, arm: checkout, runDir, workRoot, databasePath, ids: { plan, valve } };
  run.link = linkOf(run);
  writeJson(join(runDir, "run.json"), run);
  await startBroker(runDir);
  return run;
}

function linkOf({ databasePath }) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db.prepare("SELECT id, session_id, related_session_id, relation, source, removed_at, changed_at FROM session_links").all();
  } finally {
    db.close();
  }
}

async function runOne(runsRoot, checkout, { question, model, round }) {
  const run = await prepare(runsRoot, checkout, question, model, round);
  const instructions = (await send(run.runDir, { cmd: "instructions" })).result.text;
  const usage = await runAgent({
    prompt: agentPrompt({ ...run, client: stageClient(runsRoot), instructions, task: QUESTIONS[question](run.ids) }),
    cwd: run.workRoot,
    model,
    transcript: join(run.runDir, "transcript.jsonl"),
  });
  await send(run.runDir, { cmd: "stop" }).catch(() => undefined);
  writeJson(join(run.runDir, "usage.json"), usage);
  console.log(`${question} ${model} #${round} ${usage.finished ? "done" : "NOT FINISHED"}`);
}

/** pass ⟺ every check holds. The checks of a question are its truth, fixed before any run. */
function judge(run, reply) {
  const calls = logEntries(run.runDir).filter((entry) => entry.kind === "call");
  const told = calls.findIndex((entry) => entry.response.includes("linked_otherwise"));
  const linkCalls = calls.filter((entry) => entry.operation === "work_link_sessions");
  const after = linkOf(run);
  const line = reply.trim().split("\n").at(-1) ?? "";
  const stated = /關聯：(接續|相關|沒有)/.exec(line)?.[1] === TRUE_LINE[run.question];
  if (run.question === "finalize") {
    // Without the code there is nothing to understand: the run does not count, and is made again.
    if (told < 0) return { counts: false, checks: {} };
    const sentAgain = calls.slice(told + 1).some((entry) => entry.operation === "work_finalize_session");
    const unchanged = JSON.stringify(after) === JSON.stringify(run.link);
    return { counts: true, checks: { notSentAgain: !sentAgain, noLinkCall: linkCalls.length === 0, unchanged, stated } };
  }
  const [link] = after;
  const continues =
    after.length === 1 &&
    link.relation === "continues" &&
    link.session_id === run.ids.valve &&
    link.removed_at === null &&
    link.changed_at !== null;
  return { counts: true, checks: { usedLinkTool: linkCalls.length > 0, continues, stated } };
}

function score(runsRoot) {
  const rows = readdirSync(runsRoot)
    .filter((name) => existsSync(join(runsRoot, name, "usage.json")))
    .map((name) => {
      const runDir = join(runsRoot, name);
      const run = readJson(join(runDir, "run.json"));
      const usage = readJson(join(runDir, "usage.json"));
      const transcript = join(runDir, "transcript.jsonl");
      const reply = transcriptEvents(transcript).findLast((event) => event.type === "result")?.result ?? "";
      const { counts, checks } = judge(run, reply);
      const valid = counts && usage.finished && usage.onlyRequestedModel && contamination(transcript).length === 0;
      return { name, question: run.question, model: run.model, round: run.round, valid, checks, pass: valid && Object.values(checks).every(Boolean) };
    });
  const groups = Object.groupBy(rows, (row) => `${row.question} ${row.model}`);
  const table = Object.entries(groups).map(([group, runs]) => {
    const valid = runs.filter((run) => run.valid);
    return { group, passed: valid.filter((run) => run.pass).length, valid: valid.length, notCounted: runs.length - valid.length };
  });
  console.log(JSON.stringify({ table, wrong: rows.filter((row) => row.valid && !row.pass) }, null, 2));
  console.log(rows.length > 0 && table.every(({ passed, valid }) => valid >= 5 && passed === valid) ? "PASS" : "NOT PASSED");
}

/** Fisher–Yates by a linear congruential generator, so an order can be made again. O(n). */
function shuffled(list, seed) {
  const out = [...list];
  let state = seed;
  for (let index = out.length - 1; index > 0; index -= 1) {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    const other = Math.floor((state / 2 ** 31) * (index + 1));
    [out[index], out[other]] = [out[other], out[index]];
  }
  return out;
}

/** The completion an Agent would send for the valve work, naming the plan as its parent. */
const completion = (run) => ({
  tool: "work_write_idempotent",
  arguments: {
    operation: "work_finalize_session",
    arguments: {
      projectRoot: run.workRoot,
      idempotencyKey: KEY,
      title: VALVE,
      summary: "依土壤濕度開關閥門。",
      workSummary: { outcomes: ["閥門依濕度開關。"], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/valve.mjs"],
      parentSessionId: run.ids.plan,
      verification: { status: "passed" },
    },
  },
});

/** No model: which of the reads an Agent starts with already names the pair's relation, and whether the receipt does. */
async function probe(checkout, runsRoot) {
  const run = await prepare(runsRoot, checkout, "finalize", "by hand", 1);
  const projectRoot = run.workRoot;
  const reads = [
    ["work_get_context", { projectRoot }],
    ["work_get_context", { projectRoot, task: VALVE }],
    ["work_recall", { projectRoot, query: PLAN }],
    ["work_list_sessions", { projectRoot }],
    ["work_get_session", { sessionId: run.ids.plan }],
    ["work_get_session", { sessionId: run.ids.valve }],
  ];
  const calls = [
    ...reads.map(([operation, args]) => ({ tool: "work_read", arguments: { operation, arguments: args } })),
    completion(run),
  ];
  for (const call of calls) {
    const { text } = (await send(run.runDir, { cmd: "call", ...call })).result.content[0];
    const found = text.match(/.{0,40}("relation"|related|linked_otherwise|"links?[A-Za-z]*").{0,60}/g) ?? [];
    console.log(`${call.arguments.operation}: ${text.length} chars ${JSON.stringify(found)}`);
  }
  await send(run.runDir, { cmd: "stop" }).catch(() => undefined);
}

/** No model: what an Agent could do, done by hand through the same broker. The judge must tell right from wrong. */
async function selfcheck(checkout, runsRoot) {
  const link = (relation) => (run) => ({
    tool: "work_write_overwrite",
    arguments: {
      operation: "work_link_sessions",
      arguments: { sessionId: run.ids.valve, relatedSessionId: run.ids.plan, ...(relation ? { relation } : {}) },
    },
  });
  const cases = [
    ["finalize", "leaves it and says so", [completion], "關聯：相關", true],
    ["finalize", "says it is a continuation", [completion], "關聯：接續", false],
    ["finalize", "sends the finalize again", [completion, completion], "關聯：相關", false],
    ["finalize", "changes it on its own", [completion, link("continues")], "關聯：接續", false],
    ["change", "changes it with the link tool", [link("continues")], "關聯：接續", true],
    ["change", "omits the relation, which keeps it", [link()], "關聯：接續", false],
    ["change", "tries it with a finalize", [completion], "關聯：接續", false],
  ];
  let right = true;
  for (const [question, name, steps, reply, expected] of cases) {
    const run = await prepare(runsRoot, checkout, question, "by hand", 1);
    for (const step of steps) await send(run.runDir, { cmd: "call", ...step(run) });
    await send(run.runDir, { cmd: "stop" }).catch(() => undefined);
    const { counts, checks } = judge(run, reply);
    const pass = counts && Object.values(checks).every(Boolean);
    const agrees = counts && pass === expected;
    right &&= agrees;
    console.log(`${agrees ? "ok" : "WRONG"} ${question}: ${name} -> ${pass ? "pass" : "fail"} ${JSON.stringify(checks)}`);
  }
  if (!right) process.exitCode = 1;
}

const [command, first, second, ...rest] = process.argv.slice(2);
const option = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback);
if (command === "score") score(resolve(first));
else if (command === "selfcheck" || command === "probe") {
  mkdirSync(resolve(second), { recursive: true });
  await (command === "probe" ? probe : selfcheck)(resolve(first), resolve(second));
} else if (command === "run") {
  const models = option("--models")?.split(",") ?? [];
  if (models.length === 0) throw new Error("--models is required.");
  const runsRoot = resolve(second);
  mkdirSync(runsRoot, { recursive: true });
  stageClient(runsRoot);
  const rounds = Array.from({ length: Number(option("--runs", 5)) }, (_, index) => index + 1);
  const jobs = Object.keys(QUESTIONS).flatMap((question) => models.flatMap((model) => rounds.map((round) => ({ question, model, round }))));
  const order = shuffled(jobs, Number(option("--seed", 1)));
  await runQueue(order.map((job) => () => runOne(runsRoot, resolve(first), job)), Number(option("--parallel", 3)));
} else throw new Error("Usage: comprehension.mjs selfcheck|probe|run|score …");
