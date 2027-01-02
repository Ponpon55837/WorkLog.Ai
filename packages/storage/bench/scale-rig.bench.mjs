// The scale rig (docs/testing.md, "大量資料試跑"): one run of one tier, synthetic data only. It measures and judges
// nothing but itself: a question that finds other rows than it has to, a load that does not add up or a write the
// database does not hold exits 1, and a disk or memory about to run out stops it with exit 2, before it has.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { clearInterval, setInterval } from "node:timers";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import { BATCH_BYTES } from "./lib/batched-writes.mjs";
import { runOpenLoad, settleWrites, summarizeLoad } from "./lib/open-load.mjs";
import { peaksOf, sampleResources, shortageOf } from "./lib/resource-samples.mjs";
import { now, sleepUntil } from "./lib/rig-clock.mjs";
import { rigProcesses } from "./lib/rig-processes.mjs";
import { RIG_QUESTIONS } from "./lib/rig-questions.mjs";
import { summaryOf } from "./lib/rig-report.mjs";
import { describeSamples } from "./lib/samples.mjs";
import { specOfTier } from "./lib/synthetic-scale.mjs";

const GIB = 1024 ** 3;
const SAMPLE_MS = 1_000;
const RETRY_MS = 50;
const SEPARATORS = { slash: "/", backslash: "\\" };

const { values } = parseArgs({
  // pnpm hands the "--" before the options on.
  args: process.argv.slice(2).filter((argument) => argument !== "--"),
  options: {
    tier: { type: "string", default: "S" },
    out: { type: "string", default: "" },
    workspace: { type: "string", default: tmpdir() },
    paths: { type: "string", default: "slash,backslash" },
    runs: { type: "string", default: "100,first=20,saves=20" },
    "load-seconds": { type: "string", default: "30" },
    "grace-seconds": { type: "string", default: "10" },
    "write-every": { type: "string", default: "250" },
    "read-every": { type: "string", default: "100" },
    "reserve-disk-gib": { type: "string", default: "5" },
    "reserve-memory-gib": { type: "string", default: "1" },
  },
});
const number = (name) => {
  const value = Number(values[name]);
  if (!(value >= 0)) throw new Error(`--${name} takes a number, not ${values[name]}`);
  return value;
};

/** `--runs=100,walk=20`: how often each question is asked, and those that are asked another number of times. */
function runsOf(text) {
  const names = [...RIG_QUESTIONS, "first", "saves"];
  const [all, ...named] = text.split(",");
  const runs = Object.fromEntries(names.map((name) => [name, all]));
  for (const entry of named) {
    const [name, count] = entry.split("=");
    if (!names.includes(name)) throw new Error(`--runs has no "${name}"; it has ${names.join(", ")}`);
    runs[name] = count;
  }
  for (const [name, count] of Object.entries(runs)) {
    runs[name] = Number(count);
    if (!Number.isSafeInteger(runs[name]) || runs[name] < 1) throw new Error(`--runs: ${name} takes a whole number`);
  }
  return runs;
}

function environmentOf(workspace) {
  const git = (...args) => execFileSync("git", args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();
  const disk = statfsSync(workspace);
  return {
    CPU: `${cpus()[0]?.model.trim()} × ${cpus().length}`,
    memory: `${(totalmem() / GIB).toFixed(1)} GiB`,
    disk: `${((disk.bavail * disk.bsize) / GIB).toFixed(1)} GiB free of ${((disk.blocks * disk.bsize) / GIB).toFixed(1)} GiB`,
    system: `${process.platform} ${process.arch}`,
    "Node.js": process.versions.node,
    SQLite: process.versions.sqlite,
    commit: git("rev-parse", "HEAD") + (git("status", "--porcelain", "--untracked-files=no") ? " with changes" : ""),
  };
}

const runs = runsOf(values.runs);
const parts = values.paths.split(",");
if (!parts.every((part) => part in SEPARATORS)) throw new Error(`--paths takes ${Object.keys(SEPARATORS).join(", ")}`);
const tier = values.tier;
const { sessions } = specOfTier(tier);
const limits = {
  tier,
  reserveDisk: number("reserve-disk-gib") * GIB,
  reserveMemory: number("reserve-memory-gib") * GIB,
};
const out = resolve(values.out || join(tmpdir(), `scale-rig-${tier}`));
mkdirSync(out, { recursive: true });
const raw = { operations: join(out, "operations.ndjson"), resources: join(out, "resources.ndjson") };
for (const path of Object.values(raw)) writeFileSync(path, "");
const keep = (path, lines) => appendFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));

const workspace = mkdtempSync(join(resolve(values.workspace), "wi-scale-rig-"));
for (const name of ["data", "temporary"]) mkdirSync(join(workspace, name));
const startedMs = now();
const log = (message) => process.stderr.write(`[${((now() - startedMs) / 1000).toFixed(1)} s] ${message}\n`);
const processes = rigProcesses({ workspace, log });
/** @type {Record<string, any>} */
const report = {
  tier,
  sessions,
  environment: environmentOf(workspace),
  startedMs,
  stages: [],
  answered: [],
  problems: [],
};
const resources = [];
let stage = "start";

function cleanUp() {
  processes.killAll();
  rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** Takes a sample; a shortage ends every process, so nothing writes on, and the run with them. */
function look(needDisk = 0) {
  const sample = sampleResources({ workspace, stage, atMs: now() - startedMs, pids: processes.pids() });
  resources.push(sample);
  keep(raw.resources, [sample]);
  report.stopped ??= shortageOf(sample, { ...limits, needDisk });
  if (report.stopped) processes.killAll();
  return sample;
}

async function inStage(name, work, needDisk) {
  stage = name;
  log(name);
  const began = now();
  look(needDisk);
  if (report.stopped) throw new Error("stopped before the stage");
  const answer = await work();
  look();
  report.stages.push({ name, ms: now() - began });
  return answer;
}

async function opened(role, database, more = {}) {
  const child = processes.start(role);
  await child.request("open", { ...database, ...more });
  return child;
}

async function generate(part) {
  const child = processes.start("generator");
  const options = {
    tier,
    directory: join(workspace, "data"),
    repositoryRoot: fileURLToPath(new URL("../../..", import.meta.url)),
    batchBytes: BATCH_BYTES,
    storedSeparator: SEPARATORS[part],
  };
  const { project, databasePath, stats } = await child.request("generate", { options });
  await child.stop();
  report.generated = { ...report.generated, [part]: stats };
  return { project, databasePath };
}

async function firstOperations(database) {
  const marks = { "process and modules": [], "database opened": [], "first answer": [], "in total": [] };
  for (let run = 0; run < runs.first; run += 1) {
    const forkedMs = now();
    const child = processes.start("first");
    const readyMs = await child.ready;
    const { openedMs } = await child.request("open", database);
    const { answeredMs } = await child.request("ask", { id: "rare-recall" });
    await child.stop();
    marks["process and modules"].push(readyMs - forkedMs);
    marks["database opened"].push(openedMs - readyMs);
    marks["first answer"].push(answeredMs - openedMs);
    marks["in total"].push(answeredMs - forkedMs);
  }
  report.first = Object.fromEntries(Object.entries(marks).map(([name, times]) => [name, describeSamples(times)]));
  keep(raw.operations, [{ stage, marks }]);
}

/** The first time a question is asked compiles its statements and is kept apart (`firstMs`). */
async function askQuestions(database, part) {
  const child = await opened("questions", database);
  const questions = [];
  for (const id of RIG_QUESTIONS) {
    const { ms: firstMs, answeredMs, ...question } = await child.request("ask", { id });
    const times = [];
    for (let run = 0; run < runs[id]; run += 1) {
      const answer = await child.request("ask", { id });
      times.push(answer.ms);
      if (answer.found !== question.found) report.problems.push(`${part}, ${id}: run ${run} found ${answer.found}`);
    }
    if (question.found !== question.expected)
      report.problems.push(`${part}, ${id}: found ${question.found}, expected ${question.expected}`);
    questions.push({ ...question, firstMs, times: describeSamples(times) });
    keep(raw.operations, [{ stage, id, answeredMs, firstMs, times }]);
  }
  await child.stop();
  report.answered.push({ part, questions });
}

async function underLoad(database) {
  const app = await opened("app", database, { sweep: true });
  const writer = await opened("writer", database);
  const reader = await opened("reader", database);
  const sendTo = (child, op) => async (id) => {
    try {
      return (await child.request(op, { id })).outcome;
    } catch (error) {
      if (error.busy) return "busy";
      throw error;
    }
  };
  const streams = [
    { kind: "write", intervalMs: number("write-every"), retryMs: RETRY_MS, send: sendTo(writer, "save") },
    { kind: "read", intervalMs: number("read-every"), retryMs: RETRY_MS, send: sendTo(reader, "page") },
  ];
  const durationMs = number("load-seconds") * 1000;
  const graceMs = number("grace-seconds") * 1000;
  const { operations, cutoffMs } = await runOpenLoad({ clock: { now, sleepUntil }, streams, durationMs, graceMs });
  processes.killAll();
  await Promise.all([app, writer, reader].map((child) => child.stop()));
  const checker = await opened("checker", database);
  const writes = operations.filter(({ kind }) => kind === "write");
  const ids = writes.map(({ id }) => id);
  const rows = await checker.request("rowsOf", { ids });
  await checker.stop();
  report.problems.push(...settleWrites(writes, (id) => rows[ids.indexOf(id)]));
  report.load = {};
  for (const { kind, intervalMs } of streams) {
    const planned = Math.ceil(durationMs / intervalMs);
    const own = operations.filter((operation) => operation.kind === kind);
    report.load[kind] = summarizeLoad(own, { cutoffMs, intervalMs, planned });
    if (!report.load[kind].balanced) report.problems.push(`load: the ${kind} operations do not add up`);
    const lost = own.find(({ error }) => error);
    if (lost) report.problems.push(`load: ${lost.id}: ${lost.error}`);
  }
  keep(raw.operations, operations);
}

/** One Session at a time, with the App's background work in a process of its own, as it is for a person. */
async function savesUntilFound(database) {
  const app = await opened("app", database, { sweep: true });
  const writer = await opened("writer", database);
  const other = await opened("other", database);
  const marks = { committed: [], "receipt received": [], "read by another process": [], "background caught up": [] };
  for (let run = 0; run < runs.saves; run += 1) {
    const id = `saved-${run}`;
    const watched = other.request("watch", { id });
    const sentMs = now();
    const { committedMs } = await writer.request("save", { id });
    const receivedMs = now();
    const { readMs, caughtUpMs, found, recalled } = await watched;
    marks.committed.push(committedMs - sentMs);
    marks["receipt received"].push(receivedMs - committedMs);
    marks["read by another process"].push(readMs - committedMs);
    marks["background caught up"].push(caughtUpMs - committedMs);
    if (found !== 1 || recalled !== 1) report.problems.push(`${id}: the list found ${found}, recall ${recalled}`);
  }
  await Promise.all([app, writer, other].map((child) => child.stop()));
  report.found = Object.fromEntries(Object.entries(marks).map(([name, times]) => [name, describeSamples(times)]));
  keep(raw.operations, [{ stage, marks }]);
}

async function backUp(database) {
  const child = await opened("backup", database);
  report.backup = await child.request("backup");
  await child.stop();
}

async function everyStage() {
  for (const [index, part] of parts.entries()) {
    const database = await inStage(`generate (${part})`, () => generate(part));
    if (index === 0) {
      const reader = await opened("checker", database);
      report.rows = await reader.request("rows");
      await reader.stop();
      await inStage("first operation", () => firstOperations(database));
    }
    await inStage(`questions (${part})`, () => askQuestions(database, part));
    if (index === 0) {
      await inStage("load", () => underLoad(database));
      await inStage("save until found", () => savesUntilFound(database));
      await inStage("backup", () => backUp(database), look().files.database);
    }
    rmSync(join(workspace, "data"), { recursive: true, force: true });
    mkdirSync(join(workspace, "data"));
  }
}

for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    cleanUp();
    process.exit(1);
  });
const sampling = setInterval(look, SAMPLE_MS);
try {
  await everyStage();
} catch (error) {
  // A stop ends the processes, and what waited for them fails with that.
  if (!report.stopped) report.problems.push(`${stage}: ${error.stack}`);
} finally {
  clearInterval(sampling);
  cleanUp();
  report.peaks = peaksOf(resources);
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(out, "summary.md"), summaryOf(report));
  process.stdout.write(summaryOf(report));
  log(`the report, this page and every sample are in ${out}`);
}
process.exitCode = report.stopped ? 2 : Number(report.problems.length > 0);
