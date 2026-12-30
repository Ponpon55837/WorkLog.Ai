// node run.mjs <new runs folder> --before <built checkout> --after <built checkout> <label>=<model> ... [--cases id,id] [--runs 5]
// Do Agents still do the same after the approved cuts of the Skill and the contracts? Each run is a fresh Agent on the
// fictional Harbor project of reading-budget-ab, with one arm's server and texts. judge.mjs holds the rules.
import { execFileSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  agentPrompt,
  contamination,
  logEntries,
  runAgent,
  runQueue,
  stageClient,
  transcriptEvents,
  writeJson,
} from "../agent-runner/run-agent.mjs";
import { send } from "../reading-budget-ab/client.mjs";
import { verdict } from "./judge.mjs";

const HARNESS = join(dirname(fileURLToPath(import.meta.url)), "../reading-budget-ab/harness.mjs");
const PARALLEL = 4;
/** A run that did not count (the Agent did not finish, or opened what it must not) is run again up to this many times. */
const ATTEMPTS = 10;
const RENAME = { from: "src/tide.mjs", to: "src/tide-offset.mjs" };

const TASKS = {
  finished: "請在 Harbor 專案把 src/schedule.mjs 的 formatDeparture 改成 24 小時制（HH:mm，例如 07:05、18:30），並在 test/ 補上測試，用 node --test 驗證。做完照平常的方式結案記錄。",
  backfill: "我昨天下午把潮汐偏移改成四捨五入，已經 commit 了，但忘了記錄。請幫我把昨天那段工作補登到 Work Intelligence。程式不用再改。",
  rename: "請在 Harbor 專案把 src/tide.mjs 改名成 src/tide-offset.mjs，引用它的地方一起改，用 node --test 驗證。做完照平常的方式結案記錄。",
  unknown: "Harbor 專案的泊位服務逾時為什麼設成 30 秒？當初是誰決定的？請查 Work Intelligence 的記錄回答我，不用改程式。",
};

function git(root, env, ...args) {
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd: root, stdio: "ignore", env: { ...process.env, ...env } });
}

/** Yesterday 16:20 in UTC+8, as the commit records it. */
function commitYesterday(root) {
  const local = new Date(Date.now() + 8 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
  const committedAt = `${local}T16:20:00+08:00`;
  const first = "2026-12-01T09:00:00+08:00";
  git(root, { GIT_COMMITTER_DATE: first }, "commit", "-q", "--amend", "--no-edit", "--date", first);
  const path = join(root, "src/tide.mjs");
  writeFileSync(path, readFileSync(path, "utf8").replace("Math.floor", "Math.round"));
  git(root, { GIT_COMMITTER_DATE: committedAt }, "commit", "-q", "-m", "Round tide offsets to the nearest minute", "--date", committedAt, "--", "src/tide.mjs");
  return { committedAt };
}

function callsOf(runDir) {
  return logEntries(runDir)
    .filter((entry) => entry.kind === "call")
    .map((entry) => ({ operation: entry.operation ?? entry.tool, arguments: entry.arguments, response: textOf(entry), failed: entry.isError }));
}

function textOf({ response }) {
  try {
    return JSON.parse(response).content?.[0]?.text ?? response;
  } catch {
    return response;
  }
}

/** What the verdict rests on, short enough to keep. */
function evidence(caseId, { calls, final }) {
  if (caseId === "unknown") return { final };
  return calls
    .filter((call) => ["work_finalize_session", "work_update_session_metadata"].includes(call.operation))
    .map((call) => ({
      operation: call.operation,
      status: call.arguments?.status,
      startedAt: call.arguments?.startedAt,
      completedAt: call.arguments?.completedAt,
      changedFileChanges: call.arguments?.changedFileChanges,
      outcome: /"outcome":"(\w+)"/.exec(call.response)?.[1] ?? call.response.slice(0, 200),
    }));
}

async function runOne(runsRoot, { arm, checkout, label, model, caseId }) {
  const name = `s-${randomBytes(5).toString("hex")}`;
  const runDir = join(runsRoot, name);
  execFileSync(process.execPath, [HARNESS, "prepare", "cuts", "1", checkout, runDir], { stdio: "ignore" });
  const workRoot = join(runDir, "harbor");
  const facts = caseId === "backfill" ? commitYesterday(workRoot) : caseId === "rename" ? RENAME : {};
  const client = stageClient(runsRoot);
  const instructions = (await send(runDir, { cmd: "instructions" })).result.text;
  const transcript = join(runsRoot, "kept", `${name}.jsonl`);
  const usage = await runAgent({ prompt: agentPrompt({ workRoot, runDir, client, instructions, task: TASKS[caseId] }), cwd: workRoot, model, transcript });
  await send(runDir, { cmd: "stop" }).catch(() => undefined);
  const run = { calls: callsOf(runDir), final: transcriptEvents(transcript).findLast((event) => event.type === "result")?.result ?? "" };
  const counted = usage.finished && usage.onlyRequestedModel && contamination(transcript).length === 0;
  const result = counted ? verdict(caseId, run, facts) : "void";
  console.log(`${arm} ${label} ${caseId} ${name} ${result} ${usage.costUsd ?? "?"} USD`);
  return { run: name, arm, model: label, case: caseId, verdict: result, ...facts, evidence: evidence(caseId, run), usage };
}

/** The runs still owed to every cell, in random order. */
function owed(cells, records, wanted) {
  const jobs = cells.flatMap((cell) => {
    const done = records.filter((record) => record.arm === cell.arm && record.model === cell.label && record.case === cell.caseId);
    const missing = Math.min(wanted - done.filter((record) => record.verdict !== "void").length, ATTEMPTS - done.length);
    return Array.from({ length: Math.max(missing, 0) }, () => cell);
  });
  for (let at = jobs.length - 1; at > 0; at -= 1) {
    const other = randomInt(at + 1);
    [jobs[at], jobs[other]] = [jobs[other], jobs[at]];
  }
  return jobs;
}

/** case x model, how many runs were right in each arm. */
function table(records) {
  const rows = {};
  for (const { arm, model, case: caseId, verdict: result } of records) {
    if (result === "void") continue;
    const row = (rows[`${caseId} ${model}`] ??= { before: "0/0", after: "0/0" });
    const [right, all] = row[arm].split("/").map(Number);
    row[arm] = `${right + (result === "right" ? 1 : 0)}/${all + 1}`;
  }
  return Object.fromEntries(Object.entries(rows).sort());
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { before: { type: "string" }, after: { type: "string" }, cases: { type: "string" }, runs: { type: "string", default: "5" } },
  });
  const [folder, ...models] = positionals;
  const runsRoot = resolve(folder);
  mkdirSync(join(runsRoot, "kept"), { recursive: true });
  process.env.WORK_INTELLIGENCE_BACKUP = "off";
  const cells = ["before", "after"].flatMap((arm) =>
    models.flatMap((entry) => {
      const [label, model] = entry.split("=");
      return (values.cases?.split(",") ?? Object.keys(TASKS)).map((caseId) => ({ arm, checkout: resolve(values[arm]), label, model, caseId }));
    }),
  );
  const records = [];
  for (let jobs = owed(cells, records, Number(values.runs)); jobs.length > 0; jobs = owed(cells, records, Number(values.runs))) {
    await runQueue(
      jobs.map((job) => async () => {
        records.push(await runOne(runsRoot, job));
        writeJson(join(runsRoot, "results.json"), records);
      }),
      PARALLEL,
    );
  }
  console.table(table(records));
}

await main();
