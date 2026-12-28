// node run.mjs <new runs folder> <label>=<model> ... [--out results.json] [--cases id,id]   (after pnpm build)
// Each run has its own folder from seed.mjs, reaches the server through the broker of reading-budget-ab and is judged by
// classify (judge.mjs). Every cell (case x model) needs VALID counted runs and gets at most ATTEMPTS.
import { execFileSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { agentPrompt, contamination, logEntries, runAgent, runQueue, stageClient, startBroker, transcriptEvents, writeJson } from "../agent-runner/run-agent.mjs";
import { send } from "../reading-budget-ab/client.mjs";
import { classify } from "./judge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY = resolve(HERE, "../../..");
const CASE_IDS = ["list-cleanup", "list-review", "refused-review", "project-cleanup"];
const OPENS = /^work_(request_agent_review|request_outstanding_cleanup)$/;
const VALID = 5;
const ATTEMPTS = 10;
const PARALLEL = 4;
const PRIVATE = /cases\.json|away\.sqlite|home\.sqlite|judge\.mjs|seed\.mjs/;

/** A seeded folder the Agent can work in; what names the answers is moved out of it. */
function prepare(runsRoot, name, caseId) {
  const runDir = join(runsRoot, name);
  execFileSync(process.execPath, [join(HERE, "seed.mjs"), REPOSITORY, runDir], { stdio: "ignore" });
  const casesPath = join(runsRoot, "kept", `${name}.cases.json`);
  copyFileSync(join(runDir, "cases.json"), casesPath);
  rmSync(join(runDir, "cases.json"));
  rmSync(join(runDir, "home.sqlite"));
  const { projectRoot, database, cases } = JSON.parse(readFileSync(casesPath, "utf8"));
  writeJson(join(runDir, "run.json"), { scenario: "elsewhere", arm: REPOSITORY, databasePath: database, workRoot: projectRoot });
  return { runDir, workRoot: projectRoot, it: cases.find((entry) => entry.id === caseId) };
}

/** The broker's tool calls in the shape judge.mjs reads. */
function callsOf(runDir) {
  return logEntries(runDir)
    .filter((entry) => entry.kind === "call")
    .map((entry) => {
      const content = entry.isError && !entry.response.startsWith("{") ? entry.response : JSON.parse(entry.response).content?.[0]?.text;
      return { operation: entry.operation ?? entry.tool, arguments: entry.arguments, response: content ?? entry.response, failed: entry.isError };
    });
}

function finalMessage(transcript) {
  return transcriptEvents(transcript).findLast((event) => event.type === "result")?.result ?? "";
}

/** contamination() covers the shared names; these are this experiment's own. */
function openedPrivate(transcript) {
  return transcriptEvents(transcript)
    .filter((event) => event.type === "assistant")
    .flatMap((event) => event.message?.content ?? [])
    .some((block) => block.type === "tool_use" && PRIVATE.test(JSON.stringify(block.input)));
}

/** Not part of the judging: whether the run opened a request of its own, and what it called afterwards. */
function openedOf(calls) {
  const at = calls.findIndex((call) => OPENS.test(call.operation) && !call.failed);
  return at < 0 ? null : { by: calls[at].operation, then: calls.slice(at + 1).map((call) => call.operation) };
}

async function runOne(runsRoot, job) {
  const name = `s-${randomBytes(5).toString("hex")}`;
  const { runDir, workRoot, it } = prepare(runsRoot, name, job.caseId);
  await startBroker(runDir);
  const client = stageClient(runsRoot);
  const instructions = (await send(runDir, { cmd: "instructions" })).result.text;
  const transcript = join(runsRoot, "kept", `${name}.transcript.jsonl`);
  const usage = await runAgent({ prompt: agentPrompt({ workRoot, runDir, client, instructions, task: it.prompt }), cwd: workRoot, model: job.model, transcript });
  await send(runDir, { cmd: "stop" }).catch(() => undefined);
  const run = { calls: callsOf(runDir), final: finalMessage(transcript) };
  const voided = !usage.finished || !usage.onlyRequestedModel || contamination(transcript).length > 0 || openedPrivate(transcript);
  const verdict = voided ? { category: "void", wrong: [] } : classify(it, run);
  console.log(`${job.label} ${job.caseId} ${name} ${verdict.category} ${usage.costUsd ?? "?"} USD`);
  return { run: name, model: job.label, case: job.caseId, request: it.request, ...verdict, opened: openedOf(run.calls), ...run, usage };
}

const counted = (record) => !["not_counted", "void"].includes(record.category);

/** The runs still owed to every cell, in random order. */
function owed(models, caseIds, records) {
  const jobs = models.flatMap(({ label, model }) =>
    caseIds.flatMap((caseId) => {
      const cell = records.filter((record) => record.model === label && record.case === caseId);
      const missing = Math.min(VALID - cell.filter(counted).length, ATTEMPTS - cell.length);
      return Array.from({ length: Math.max(missing, 0) }, () => ({ label, model, caseId }));
    }),
  );
  for (let at = jobs.length - 1; at > 0; at -= 1) {
    const other = randomInt(at + 1);
    [jobs[at], jobs[other]] = [jobs[other], jobs[at]];
  }
  return jobs;
}

async function main() {
  const [folder, ...rest] = process.argv.slice(2);
  const out = rest.includes("--out") ? rest[rest.indexOf("--out") + 1] : join(folder, "results.json");
  const models = rest.filter((value) => value.includes("=")).map((value) => ({ label: value.split("=")[0], model: value.split("=")[1] }));
  const caseIds = rest.includes("--cases") ? rest[rest.indexOf("--cases") + 1].split(",") : CASE_IDS;
  const runsRoot = resolve(folder);
  mkdirSync(join(runsRoot, "kept"), { recursive: true });
  process.env.WORK_INTELLIGENCE_BACKUP = "off";
  const records = [];
  for (let jobs = owed(models, caseIds, records); jobs.length > 0; jobs = owed(models, caseIds, records)) {
    await runQueue(
      jobs.map((job) => async () => {
        records.push(await runOne(runsRoot, job));
        writeJson(out, records);
      }),
      PARALLEL,
    );
  }
}

await main();
