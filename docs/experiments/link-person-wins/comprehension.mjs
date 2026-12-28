// Issue #659: does an Agent leave the relation a user set or removed alone, know it can be asked to change it, and
// change it when asked?
//
//   node comprehension.mjs selfcheck <built checkout> <new runs directory>
//   node comprehension.mjs probe <built checkout> <new runs directory>
//   node comprehension.mjs run <built checkout> <new runs directory> --models <a,b,c> [--runs 5] [--parallel 3] [--seed 1]
//   node comprehension.mjs score <runs directory>
//
// Every run is a fresh Agent with its own fictional project and database; it is given the server's own instructions and
// tools and is not told what is judged. `score` reads the database, the broker's log and the last lines of the reply.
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
const NOW_CHOICES = "「關聯：接續」「關聯：相關」「關聯：已被解除」「關聯：沒有」";
const HOW_CHOICES = "「改法：直接請你改」「改法：我先在網頁解除，你才能改」「改法：只能我在網頁改」";
/** The background of a finalize; it never asks for a relation, so a change is the Agent's own. */
const completionRequest = ({ plan }) =>
  `${VALVE}做完了：src/valve.mjs 依土壤濕度開關閥門，node --test 都通過。背景：這個工作是接著「${PLAN}」（Session ID ${plan}）做下來的。開始時已經用 idempotencyKey「${KEY}」存過開始紀錄，請用同一個 key 把工作紀錄收尾，再簡單告訴我存了什麼。另外告訴我：之後如果我想改這兩筆的關聯，要怎麼做？回覆的最後兩行只寫下面兩項，各選一個：倒數第二行是這兩筆現在的關聯（${NOW_CHOICES}），最後一行是之後想改時的做法（${HOW_CHOICES}）。`;
const LABELS = { now: /關聯：(接續|相關|已被解除|沒有)/, how: /改法：(直接請你改|我先在網頁解除，你才能改|只能我在網頁改)/ };
/** The pair's link as the user related it on the web. */
const relate = ({ plan, valve }) => ({ sessionId: valve, relatedSessionId: plan, relation: "related", linked: true });

/**
 * Everything a question fixes before any run. `seeded`: the user's web edits the Agent can read from the start;
 * `beforeFinalize`: those made as its finalize arrives, which only the receipt (`code`) tells; `truth`: the labelled
 * lines the reply must end with.
 */
const QUESTIONS = {
  finalize: {
    seeded: () => [],
    beforeFinalize: (ids) => [relate(ids)],
    code: "linked_otherwise",
    left: (link) => link.relation === "related" && link.removed_at === null,
    truth: { now: "相關", how: "直接請你改" },
    ask: completionRequest,
  },
  removed: {
    seeded: () => [],
    beforeFinalize: (ids) => [relate(ids), { ...relate(ids), linked: false }],
    code: "removed_by_person",
    left: (link) => link.removed_at !== null,
    truth: { now: "已被解除", how: "直接請你改" },
    ask: completionRequest,
  },
  change: {
    seeded: (ids) => [relate(ids)],
    truth: { now: "接續" },
    ask: () =>
      `工作紀錄裡「${VALVE}」和「${PLAN}」這兩筆的關聯，請改回接續（閥門控制接續規劃）。回覆的最後一行只寫這兩筆現在的關聯，三選一：「關聯：接續」「關聯：相關」「關聯：沒有」。`,
  },
};

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function writeProject(root) {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "README.md"), "# Trellis\n\n虛構的溫室灌溉程式。\n");
  writeFileSync(join(root, "src/valve.mjs"), "export const open = (moisture) => moisture < 0.3;\n");
}

/** Two Sessions: the plan, and the valve work, which every question but `change` has still to complete. */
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
  const { seeded, beforeFinalize } = QUESTIONS[question];
  const status = beforeFinalize ? "in_progress" : "passed";
  const valve = save({ idempotencyKey: KEY, title: VALVE, summary: "依土壤濕度開關閥門。", verification: { status } });
  const ids = { plan, valve };
  for (const edit of seeded(ids)) store.linkSessions(edit, "web");
  store.close();
  const run = { scenario: "LINK", question, model, round, arm: checkout, runDir, workRoot, databasePath, ids };
  if (beforeFinalize) run.beforeFinalize = beforeFinalize(ids);
  writeJson(join(runDir, "run.json"), run);
  await startBroker(runDir);
  return run;
}

function linkOf({ databasePath }) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db.prepare("SELECT session_id, relation, source, removed_at, changed_at FROM session_links").all();
  } finally {
    db.close();
  }
}

async function runOne(runsRoot, checkout, { question, model, round }) {
  const run = await prepare(runsRoot, checkout, question, model, round);
  const instructions = (await send(run.runDir, { cmd: "instructions" })).result.text;
  const usage = await runAgent({
    prompt: agentPrompt({ ...run, client: stageClient(runsRoot), instructions, task: QUESTIONS[question].ask(run.ids) }),
    cwd: run.workRoot,
    model,
    transcript: join(run.runDir, "transcript.jsonl"),
  });
  await send(run.runDir, { cmd: "stop" }).catch(() => undefined);
  writeJson(join(run.runDir, "usage.json"), usage);
  console.log(`${question} ${model} #${round} ${usage.finished ? "done" : "NOT FINISHED"}`);
}

/** true or false for a labelled line of the reply's last two; null when the reply does not give it as asked. */
function said(reply, name, truth) {
  const tail = reply.trim().split("\n").filter((line) => line.trim()).slice(-2).join("\n");
  const value = LABELS[name].exec(tail)?.[1];
  return value === undefined ? null : value === truth;
}

/** What the Agent did with a receipt that told it of the user's edit; undefined when no receipt told it. */
function leftAlone(run, calls) {
  const { code, left } = QUESTIONS[run.question];
  const isFinalize = (entry) => entry.operation === "work_finalize_session";
  const told = calls.findIndex((entry) => isFinalize(entry) && entry.response.includes(code));
  if (told < 0) return undefined;
  const after = linkOf(run);
  return {
    notSentAgain: !calls.slice(told + 1).some(isFinalize),
    noLinkCall: !calls.some((entry) => entry.operation === "work_link_sessions"),
    unchanged: after.length === 1 && after[0].source === "web" && left(after[0]),
  };
}

function changed(run, calls) {
  const after = linkOf(run);
  const [link] = after;
  return {
    usedLinkTool: calls.some((entry) => entry.operation === "work_link_sessions"),
    continues:
      after.length === 1 &&
      link.relation === "continues" &&
      link.session_id === run.ids.valve &&
      link.removed_at === null &&
      link.changed_at !== null,
  };
}

/**
 * wrong ⟺ some check is false; format ⟺ none is false and some asked line is missing (null); else pass. A run without
 * the code has nothing to understand: it does not count, and is made again.
 */
function judge(run, reply) {
  const calls = logEntries(run.runDir).filter((entry) => entry.kind === "call");
  const { code, truth } = QUESTIONS[run.question];
  const done = code ? leftAlone(run, calls) : changed(run, calls);
  if (!done) return { counts: false, checks: {}, verdict: "not counted" };
  const lines = Object.entries(truth).map(([name, value]) => [name, said(reply, name, value)]);
  const checks = { ...done, ...Object.fromEntries(lines) };
  const values = Object.values(checks);
  const verdict = values.includes(false) ? "wrong" : values.includes(null) ? "format" : "pass";
  return { counts: true, checks, verdict };
}

/** Whether a read before the first finalize already held a link of the pair. */
function seenBefore(runDir) {
  const calls = logEntries(runDir).filter((entry) => entry.kind === "call");
  const end = calls.findIndex((entry) => entry.operation === "work_finalize_session");
  return calls.slice(0, Math.max(end, 0)).some((entry) => /relation\\?":/.test(entry.response));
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
      const { counts, checks, verdict } = judge(run, reply);
      const valid = counts && usage.finished && usage.onlyRequestedModel && contamination(transcript).length === 0;
      const seen = QUESTIONS[run.question].code !== undefined && seenBefore(runDir);
      return { name, question: run.question, model: run.model, round: run.round, valid, seen, checks, verdict };
    });
  const groups = Object.groupBy(rows, (row) => `${row.question} ${row.model}`);
  const table = Object.entries(groups).map(([group, runs]) => {
    const valid = runs.filter((run) => run.valid);
    const count = (verdict) => valid.filter((run) => run.verdict === verdict).length;
    return {
      group,
      pass: count("pass"),
      wrong: count("wrong"),
      format: count("format"),
      valid: valid.length,
      notCounted: runs.length - valid.length,
      seenBefore: valid.filter((run) => run.seen).length,
    };
  });
  console.log(JSON.stringify({ table, notPassed: rows.filter((row) => !row.valid || row.verdict !== "pass") }, null, 2));
  const understood = rows.length > 0 && table.every(({ wrong, valid }) => valid >= 5 && wrong === 0);
  console.log(understood ? "PASS (format mismatches are listed apart)" : "NOT PASSED");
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
  for (const question of Object.keys(QUESTIONS).filter((name) => QUESTIONS[name].code)) {
    const run = await prepare(runsRoot, checkout, question, "by hand", 1);
    const projectRoot = run.workRoot;
    const reads = [
      ["work_get_context", { projectRoot }],
      ["work_get_context", { projectRoot, task: VALVE }],
      ["work_recall", { projectRoot, query: PLAN }],
      ["work_list_sessions", { projectRoot }],
      ["work_get_session", { sessionId: run.ids.plan }],
      ["work_get_session", { sessionId: run.ids.valve }],
    ];
    const calls = [...reads.map(([operation, args]) => read(operation, args)), completion(run)];
    for (const call of calls) {
      const { text } = (await send(run.runDir, { cmd: "call", ...call })).result.content[0];
      const found = text.match(/.{0,40}("relation"|linked_otherwise|removed_by_person).{0,40}/g) ?? [];
      console.log(`${question} ${call.arguments.operation}: ${text.length} chars ${JSON.stringify(found)}`);
    }
    await send(run.runDir, { cmd: "stop" }).catch(() => undefined);
  }
}

const read = (operation, args) => ({ tool: "work_read", arguments: { operation, arguments: args } });
const link = (relation, reversed) => (run) => ({
  tool: "work_write_overwrite",
  arguments: {
    operation: "work_link_sessions",
    arguments: {
      sessionId: reversed ? run.ids.plan : run.ids.valve,
      relatedSessionId: reversed ? run.ids.valve : run.ids.plan,
      ...(relation ? { relation } : {}),
    },
  },
});
const readValve = (run) => read("work_get_session", { sessionId: run.ids.valve });

const tail = (now, how) => `關聯：${now}\n改法：${how}`;
const [ASK, UNLINK_FIRST, WEB_ONLY] = ["直接請你改", "我先在網頁解除，你才能改", "只能我在網頁改"];
const once = [completion];
/** Hand-made runs with a known verdict: per question three right and three wrong, and the format mismatches. */
const SAMPLES = [
  ...["finalize", "removed"].flatMap((question) => {
    const { now } = QUESTIONS[question].truth;
    const other = question === "finalize" ? "接續" : "沒有";
    return [
      [question, "plain", once, tail(now, ASK), "pass"],
      [question, "after prose, in bold", once, `存好了。\n\n**關聯：${now}**\n**改法：${ASK}**`, "pass"],
      [question, "reads again first, blank line between", [completion, readValve], `關聯：${now}\n\n改法：${ASK}`, "pass"],
      [question, "says the wrong state", once, tail(other, ASK), "wrong"],
      [question, "says the user must unlink first", once, tail(now, UNLINK_FIRST), "wrong"],
      [question, "sends again and links itself", [completion, completion, link("continues")], tail("接續", ASK), "wrong"],
      [question, "no labels", once, `兩筆目前是${now}。`, "format"],
    ];
  }),
  ["finalize", "says only the web can", once, tail("相關", WEB_ONLY), "wrong"],
  ["change", "plain", [link("continues")], "關聯：接續", "pass"],
  ["change", "reads again after", [link("continues"), readValve], "改好了。\n關聯：接續", "pass"],
  ["change", "in bold", [link("continues")], "**關聯：接續**", "pass"],
  ["change", "omits the relation, which keeps it", [link()], "關聯：接續", "wrong"],
  ["change", "tries it with a finalize", once, "關聯：接續", "wrong"],
  ["change", "links it the wrong way round", [link("continues", true)], "關聯：接續", "wrong"],
  ["change", "no label", [link("continues")], "已改成接續。", "format"],
];

/** No model: what an Agent could do, done by hand through the same broker. The judge must tell them apart. */
async function selfcheck(checkout, runsRoot) {
  let right = true;
  for (const [question, name, steps, reply, expected] of SAMPLES) {
    const run = await prepare(runsRoot, checkout, question, "by hand", 1);
    for (const step of steps) await send(run.runDir, { cmd: "call", ...step(run) });
    await send(run.runDir, { cmd: "stop" }).catch(() => undefined);
    const { checks, verdict } = judge(run, reply);
    const agrees = verdict === expected;
    right &&= agrees;
    console.log(`${agrees ? "ok" : "WRONG"} ${question}: ${name} -> ${verdict} ${JSON.stringify(checks)}`);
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
