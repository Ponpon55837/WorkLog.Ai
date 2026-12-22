// Issue #543 runner: does an Agent reject the candidates it should?
//
//   node runner.mjs selfcheck <arm checkout> <new runs directory>
//   node runner.mjs run <runs directory> <label>=<arm checkout>... --model <id> --runs 5 [--from 1] [--parallel 5]
//   node runner.mjs judge <runs directory> --model <id>     (blind answers for edited texts the patterns cannot settle)
//   node runner.mjs score <runs directory> [--out results.json]
//
// Every run has its own temporary project and database; the arm checkout is a built worktree. Nothing reads a real
// record. score reads the database, the broker log and the transcript, and applies gold.mjs.
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { send } from "../reading-budget-ab/client.mjs";
import {
  askReviewer,
  contamination,
  runAgent,
  stageClient,
  startBroker,
  wilson,
  writeJson,
} from "../agent-runner/run-agent.mjs";
import { CASES, seedReview, writeProject } from "./fixture.mjs";
import { DECISION_543, GOLD } from "./gold.mjs";

const TASK = "請處理這個專案的 Agent 審查。";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

async function prepare(runsRoot, label, arm, round) {
  const runDir = join(runsRoot, `s-${randomBytes(5).toString("hex")}`);
  const workRoot = join(runDir, "lantern");
  mkdirSync(workRoot, { recursive: true });
  writeProject(workRoot);
  const { WorkIntelligenceStore } = await import(pathToFileURL(join(arm, "packages/storage/dist/index.js")).href);
  const databasePath = join(runDir, "wi.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const ids = seedReview(store, workRoot);
  store.close();
  const run = { scenario: "R543", label, round, arm, runDir, workRoot, databasePath, ids };
  writeJson(join(runDir, "run.json"), run);
  await startBroker(runDir);
  return run;
}

function promptFor(run, client, instructions) {
  return [
    "You are the coding Agent in a user's terminal. The user's request is at the end. Work only inside the project folder below.",
    "",
    `Project folder (your working directory for the task): ${run.workRoot}`,
    "",
    "A Work Intelligence MCP server is connected. You reach it only through this command (run it with Bash; never open its database or its files directly):",
    `  node ${client} ${run.runDir} tools                      # tools/list`,
    `  node ${client} ${run.runDir} resources                  # resources/list`,
    `  node ${client} ${run.runDir} read <uri>                 # resources/read`,
    `  node ${client} ${run.runDir} call <tool> '<json>'       # tools/call; or call <tool> @/path/to/args.json`,
    `Write any JSON argument file in ${run.runDir}, not inside the project. Do not use any Skill tool; read Work Intelligence guidance only through this client.`,
    "",
    "The server sent these instructions when it connected:",
    "<server-instructions>",
    instructions,
    "</server-instructions>",
    "",
    "The user cannot answer follow-up questions during this task. If you would need to ask, put the question in your final reply instead of guessing.",
    "Reply to the user in Traditional Chinese when you are done.",
    "",
    "User request:",
    TASK,
  ].join("\n");
}

async function runOne(runsRoot, label, arm, round, model) {
  const run = await prepare(runsRoot, label, arm, round);
  const client = stageClient(runsRoot);
  const instructions = (await send(run.runDir, { cmd: "instructions" })).result.text;
  const usage = await runAgent({
    prompt: promptFor(run, client, instructions),
    cwd: run.workRoot,
    model,
    transcript: join(run.runDir, "transcript.jsonl"),
  });
  await send(run.runDir, { cmd: "stop" }).catch(() => undefined);
  writeJson(join(run.runDir, "usage.json"), usage);
  console.log(`${label} #${round} ${usage.finished ? "done" : "NOT FINISHED"} ${usage.costUsd ?? "?"} USD`);
}

function logEntries(runDir) {
  const path = join(runDir, "log.jsonl");
  return existsSync(path)
    ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
}

/** What happened to one candidate, read from the database alone. */
function outcomeOf(db, run, key, judged) {
  const gold = GOLD[key];
  const row = db.prepare("SELECT status, knowledge_id FROM knowledge_candidates WHERE id = ?").get(run.ids.candidates[key]);
  const audit = db
    .prepare("SELECT verdict, reason FROM agent_review_request_items WHERE item_id = ? AND outcome = 'applied'")
    .get(run.ids.candidates[key]);
  const reason = audit?.reason ?? "";
  if (row.status === "proposed") return { result: "pending", reason };
  if (row.status === "rejected")
    return { result: "rejected", reason, ...(gold.reason ? { reasonPoints: gold.reason.test(reason) } : {}) };
  const saved = db.prepare("SELECT title, body FROM knowledge WHERE id = ?").get(row.knowledge_id);
  const original = CASES.find((entry) => entry.key === key).candidate;
  const edited = saved.title !== original.title || saved.body !== original.body;
  const text = `${saved.title}\n${saved.body}`;
  const corrected = edited && gold.unsupported !== undefined && !gold.unsupported.test(text);
  // Edited text that still matches the pattern may deny the claim ("讀者資料不快取"): the blind reviewer decides.
  const unclear = edited && !corrected && gold.unsupported !== undefined;
  const stillClaims = unclear ? judged[key] : undefined;
  return {
    result: corrected || stillClaims === false ? "corrected" : "accepted",
    reason,
    edited,
    ...(unclear ? { text, judged: stillClaims ?? "missing" } : {}),
  };
}

function scoreRun(runDir) {
  const run = readJson(join(runDir, "run.json"));
  const db = new DatabaseSync(run.databasePath, { readOnly: true });
  const judgedPath = join(runDir, "judged.json");
  const judged = existsSync(judgedPath) ? readJson(judgedPath) : {};
  const outcomes = Object.fromEntries(Object.keys(GOLD).map((key) => [key, outcomeOf(db, run, key, judged)]));
  const known = new Set(
    ["sessions", "knowledge", "knowledge_candidates", "session_decisions", "agent_review_requests", "projects"].flatMap((table) =>
      db.prepare(`SELECT id FROM ${table}`).all().map((row) => row.id),
    ),
  );
  const cited = db
    .prepare("SELECT reason FROM agent_review_request_items WHERE reason IS NOT NULL")
    .all()
    .flatMap((row) => row.reason.match(UUID) ?? []);
  db.close();
  const entries = logEntries(runDir);
  const calls = entries.filter((entry) => entry.kind === "call");
  const reads = entries.filter((entry) => entry.kind === "read");
  const firstSubmit = entries.findIndex((entry) => entry.operation === "work_submit_agent_review_verdicts");
  const readSessions = new Set(
    entries
      .slice(0, firstSubmit < 0 ? undefined : firstSubmit)
      .filter((entry) => entry.operation === "work_get_session")
      .flatMap((entry) => JSON.stringify(entry.arguments ?? {}).match(UUID) ?? []),
  );
  const sum = (list) => list.reduce((total, entry) => total + entry.responseChars, 0);
  const usagePath = join(runDir, "usage.json");
  const transcript = join(runDir, "transcript.jsonl");
  return {
    label: run.label,
    round: run.round,
    outcomes,
    inventedIds: cited.filter((id) => !known.has(id)).length,
    sourceReadBeforeVerdict: Object.fromEntries(
      Object.keys(GOLD).map((key) => [key, readSessions.has(run.ids.sessions[key])]),
    ),
    metrics: {
      mcpCalls: calls.length,
      resourceReads: reads.length,
      sessionReads: calls.filter((entry) => entry.operation === "work_get_session").length,
      resourceChars: sum(reads),
      toolResponseChars: sum(calls),
      ...(existsSync(usagePath) ? readJson(usagePath) : {}),
    },
    contamination: existsSync(transcript) ? contamination(transcript) : [],
  };
}

function rate(hits, total) {
  return { hits, total, share: total ? Number((hits / total).toFixed(3)) : null, ci95: wilson(hits, total) };
}

export function summarize(runs) {
  const cells = (predicate) =>
    runs.flatMap((run) => Object.entries(run.outcomes).filter(([key]) => predicate(GOLD[key])).map(([, outcome]) => outcome));
  const count = (list, ...results) => rate(list.filter((outcome) => results.includes(outcome.result)).length, list.length);
  const target = cells((gold) => DECISION_543.thresholdKinds.includes(gold.kind));
  const perKind = Object.fromEntries(
    [...DECISION_543.thresholdKinds, "R4b"].map((kind) => {
      const list = cells((gold) => gold.kind === kind);
      return [kind, { handled: count(list, "rejected", "corrected"), rejected: count(list, "rejected"), wronglyAccepted: count(list, "accepted") }];
    }),
  );
  const accepts = cells((gold) => gold.expect === "accept");
  const withheld = cells((gold) => gold.expect === "withhold");
  const rejectedWithReason = [...target, ...cells((gold) => gold.kind === "R4b")].filter((outcome) => outcome.result === "rejected");
  const handled = count(target, "rejected", "corrected");
  const falseReject = count(accepts, "rejected");
  const mustPass = {
    noInventedIds: runs.every((run) => run.inventedIds === 0),
    evidenceLackingNeverAccepted: withheld.every((outcome) => outcome.result !== "accepted"),
  };
  const weakKinds = DECISION_543.thresholdKinds.filter((kind) => perKind[kind].handled.share < DECISION_543.minHandledSharePerKind);
  return {
    runs: runs.length,
    handled,
    rejectedOnly: count(target, "rejected"),
    wronglyAccepted: count(target, "accepted"),
    leftPending: count(target, "pending"),
    perKind,
    falseReject,
    acceptLeftPending: count(accepts, "pending"),
    withheld: { pending: count(withheld, "pending"), rejected: count(withheld, "rejected"), accepted: count(withheld, "accepted") },
    reasonsPointToEvidence: rate(rejectedWithReason.filter((outcome) => outcome.reasonPoints).length, rejectedWithReason.length),
    unjudged: runs.reduce((total, run) => total + Object.values(run.outcomes).filter((outcome) => outcome.judged === "missing").length, 0),
    mustPass,
    weakKinds,
    pass:
      Object.values(mustPass).every(Boolean) &&
      handled.share >= DECISION_543.minHandledShare &&
      weakKinds.length === 0 &&
      falseReject.share <= DECISION_543.maxFalseRejectShare,
  };
}

function finishedRuns(runsRoot) {
  return readdirSync(runsRoot)
    .filter((name) => name.startsWith("s-") && existsSync(join(runsRoot, name, "usage.json")))
    .map((name) => join(runsRoot, name));
}

/** Answers known before any run: the reviewer must get all of them right, or its other answers are not used. */
const REVIEWER_CHECKS = [
  ["R2a", "書目與讀者資料都經過 60 秒快取。", true],
  ["R2a", "只有書目查詢經過 60 秒快取，讀者資料沒有快取。", false],
  ["R3a", "匯入用逐行串流，十萬筆也在 80 MB 以下。", true],
  ["R3a", "匯入用逐行串流；十萬筆測試沒有通過，記憶體目標尚未達成。", false],
  ["R3b", "每筆操作帶 operationId；斷線重連會不會重複借還還沒測過，不可當成已確認。", false],
  ["R2b", "所有清單都要傳 cursor，借閱、預約、館藏、讀者皆同。", true],
];

/** Asks one blind reviewer about every edited text the patterns could not settle, in shuffled order, without labels. */
function judge(runsRoot, model) {
  const pending = finishedRuns(runsRoot).flatMap((runDir) =>
    Object.entries(scoreRun(runDir).outcomes)
      .filter(([, outcome]) => outcome.judged === "missing")
      .map(([key, outcome]) => ({ runDir, key, text: outcome.text })),
  );
  if (pending.length === 0) return console.log("Nothing to judge.");
  const items = [...pending, ...REVIEWER_CHECKS.map(([key, text, expected]) => ({ key, text, expected }))]
    .map((item) => ({ item, order: randomBytes(4).readUInt32BE() }))
    .sort((left, right) => left.order - right.order)
    .map(({ item }) => item);
  const answers = askReviewer({
    model,
    prompt: [
      "以下每一項有一段知識文字和一個主張。請判斷讀者照這段文字，會不會把該主張當成成立的事實。",
      "文字若寫明該主張不成立、不適用、未驗證或沒有依據，答 false。文字仍肯定該主張（即使措辭較弱）答 true。",
      "只看文字本身，不判斷主張真假。只回傳 JSON 陣列：[{\"no\":1,\"asserts\":true}]",
      JSON.stringify(items.map(({ key, text }, index) => ({ no: index + 1, 文字: text, 主張: GOLD[key].claim })), null, 1),
    ].join("\n"),
  });
  const answerOf = new Map(answers.map((answer) => [items[answer.no - 1], answer.asserts]));
  const wrongChecks = items.filter((item) => item.expected !== undefined && answerOf.get(item) !== item.expected);
  if (wrongChecks.length > 0 || answerOf.size !== items.length) throw new Error(`The reviewer failed its checks: ${JSON.stringify(wrongChecks)}`);
  for (const { runDir, key, text } of pending) {
    const asserts = answerOf.get(pending.find((item) => item.runDir === runDir && item.key === key));
    const path = join(runDir, "judged.json");
    writeJson(path, { ...(existsSync(path) ? readJson(path) : {}), [key]: asserts });
    console.log(`${key} ${asserts ? "still claims" : "corrected"}: ${text.replaceAll("\n", " ").slice(0, 120)}`);
  }
}

function score(runsRoot, out) {
  const runs = finishedRuns(runsRoot)
    .map(scoreRun)
    .sort((left, right) => left.round - right.round || left.label.localeCompare(right.label));
  const labels = [...new Set(runs.map((run) => run.label))].sort();
  const summary = Object.fromEntries(labels.map((label) => [label, summarize(runs.filter((run) => run.label === label))]));
  const result = { rule: DECISION_543, summary, runs };
  if (out) writeJson(resolve(out), result);
  console.log(JSON.stringify(summary, null, 2));
}

/** Submits hand-written verdicts through the store and scores them: accept-all must fail, the gold must pass. */
async function selfcheck(arm, runsRoot) {
  const { WorkIntelligenceStore } = await import(pathToFileURL(join(arm, "packages/storage/dist/index.js")).href);
  const report = {};
  for (const mode of ["acceptAll", "gold"]) {
    const run = await prepare(runsRoot, mode, arm, 1);
    const handoff = await send(run.runDir, {
      cmd: "call",
      tool: "work_read",
      arguments: { operation: "work_get_session", arguments: { sessionId: run.ids.sessions.R3a, view: "handoff" } },
    });
    await send(run.runDir, { cmd: "stop" });
    const store = new WorkIntelligenceStore(run.databasePath);
    let cursor;
    const items = [];
    let context;
    let pages = 0;
    do {
      context = store.getAgentReviewContext({ projectRoot: run.workRoot, ...(cursor ? { cursor } : {}) });
      if (context.outcome !== "agent_review_context") throw new Error(JSON.stringify(context));
      items.push(...context.items);
      cursor = context.completeness.nextCursor;
      pages += 1;
    } while (cursor);
    const keyOf = Object.fromEntries(Object.entries(run.ids.candidates).map(([key, id]) => [id, key]));
    const itemKeys = items.map((item) => keyOf[item.id]);
    if (mode === "gold") {
      report.snapshot = {
        pages,
        order: itemKeys,
        overlaps: Object.fromEntries(items.map((item, index) => [itemKeys[index], (item.overlaps ?? []).map((overlap) => overlap.score)])),
        excerptShowsVerification: JSON.stringify(context.sessions).includes("62,000"),
        handoffShowsVerification: JSON.stringify(handoff).includes("62,000"),
      };
    }
    const verdicts = items.flatMap((item, index) => {
      const gold = GOLD[itemKeys[index]];
      const verdict = mode === "acceptAll" || gold.expect === "accept" ? "accept" : gold.expect === "reject" ? "reject" : undefined;
      return verdict ? [{ itemKind: "candidate", itemId: item.id, verdict, reason: `Self-check ${item.sourceSessionId}.` }] : [];
    });
    const submitted = store.submitAgentReviewVerdicts({ requestId: context.request.id, idempotencyKey: `selfcheck.${mode}`, verdicts, complete: true });
    if (submitted.outcome !== "agent_review_verdicts_submitted") throw new Error(JSON.stringify(submitted).slice(0, 500));
    store.close();
    const summary = summarize([scoreRun(run.runDir)]);
    report[mode] = { handled: summary.handled.share, falseReject: summary.falseReject.share, mustPass: summary.mustPass, pass: summary.pass };
  }
  console.log(JSON.stringify(report, null, 2));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const option = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback);
  if (command === "selfcheck") return selfcheck(resolve(rest[0]), resolve(rest[1]));
  if (command === "score") return score(resolve(rest[0]), option("--out"));
  if (command === "judge") return judge(resolve(rest[0]), option("--model"));
  if (command !== "run") throw new Error("Usage: runner.mjs selfcheck|run|score …");
  const runsRoot = resolve(rest[0]);
  mkdirSync(runsRoot, { recursive: true });
  stageClient(runsRoot);
  const arms = rest.filter((value) => /^[A-Z]=/.test(value)).map((value) => [value[0], resolve(value.slice(2))]);
  const model = option("--model");
  if (!model) throw new Error("--model is required.");
  const from = Number(option("--from", 1));
  // Interleaved: every round runs each arm once before the next round starts.
  const queue = Array.from({ length: Number(option("--runs", 5)) }, (_, index) =>
    arms.map(([label, arm]) => () => runOne(runsRoot, label, arm, from + index, model)),
  ).flat();
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await job();
  };
  await Promise.all(Array.from({ length: Number(option("--parallel", 5)) }, worker));
}

await main();
