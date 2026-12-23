/*
 * The long reader, with the rebuild (A) in its own process and the reader (R) and the writer (B) in this one.
 *   node processes.mjs            every case, exits non-zero when a claim does not hold
 *   node processes.mjs --mutants  every broken variant must fail its case
 * Processes meet by messages; every wait has a limit and names the step it was in.
 */
import { fork } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { clearTimeout, setImmediate, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import {
  checkpoint,
  createGate,
  createModel,
  createRebuild,
  differences,
  makeTempDirectory,
  openConnection,
  truncateNow,
} from "./lib.mjs";

const LIMIT = 300;
const RETRY_MS = 20;
const STEP_LIMIT_MS = process.argv.includes("--mutants") ? 2500 : 10_000;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// ---- process A ----

/** The rebuild on its own timer: a refused attempt is retried after RETRY_MS, without any request or commit. */
function runRebuild(options) {
  const db = openConnection(options.file, { autocheckpoint: 0 });
  const gate = createGate(db, { rule: options.rule, limit: LIMIT, busyOnly: options.busyOnly });
  const rebuild = createRebuild(db, { rowsPerBatch: 50 });
  let peak = 0;
  let added = 0;
  const report = (type) => {
    const { log, checkpointed } = checkpoint(db, "NOOP");
    const { batches, last, maxRefusedRun, maxFrames } = gate.stats;
    process.send({ type, batches, last, maxRefusedRun, log, checkpointed, peak, added, largest: maxFrames });
  };

  function step() {
    if (rebuild.pending() === 0) {
      report("done");
      db.close();
      process.disconnect();
      return;
    }
    const { ran } = gate.attempt(Math.max(20, 2 * gate.stats.maxFrames), () => rebuild.run());
    if (!ran) {
      report("refused");
      if (options.noTimer) process.channel.ref();
      else setTimeout(step, RETRY_MS);
      return;
    }
    added += gate.stats.frames;
    peak = Math.max(peak, checkpoint(db, "NOOP").log);
    setImmediate(step);
  }

  process.once("message", step);
  process.send({ type: "ready" });
}

function runTruncate({ file, waitMs }) {
  const db = openConnection(file, { autocheckpoint: 0 });
  process.once("message", () => {
    const start = performance.now();
    const last = truncateNow(db, waitMs);
    process.send({ type: "done", last, ms: performance.now() - start });
    db.close();
    process.disconnect();
  });
  process.send({ type: "ready" });
}

// ---- process of R and B ----

const directory = process.argv[2] === "child" ? undefined : makeTempDirectory();
let files = 0;

function startChild(options) {
  const child = fork(fileURLToPath(import.meta.url), ["child", JSON.stringify(options)]);
  const inbox = [];
  let latest = "nothing";
  let wake = () => {};
  child.on("message", (message) => {
    inbox.push(message);
    latest = `${message.type}, batches=${message.batches}, L=${message.log}, W=${LIMIT}`;
    wake();
  });
  child.on("exit", () => wake());
  return {
    inbox,
    go: () => child.send("go"),
    async waitFor(step, matches) {
      const deadline = performance.now() + STEP_LIMIT_MS;
      for (;;) {
        const index = inbox.findIndex(matches);
        if (index >= 0) return inbox.splice(0, index + 1).at(-1);
        const left = deadline - performance.now();
        check(left > 0, `timed out after ${STEP_LIMIT_MS} ms at step: ${step}; A said last: ${latest}`);
        check(child.exitCode === null, `process A ended at step: ${step}; it said last: ${latest}`);
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, left);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    },
    async stop() {
      if (child.exitCode !== null) return;
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    },
  };
}

function newDatabase() {
  const file = join(directory, `process-${(files += 1)}.db`);
  createModel(file, { parts: 4, sessions: 6, paths: 100 });
  return { file, b: openConnection(file, { autocheckpoint: 0 }), r: openConnection(file) };
}

function openReader(r) {
  r.exec("BEGIN");
  r.prepare("SELECT v FROM fg").get();
}

const triple = ({ busy, log, checkpointed }) => `(${busy},${log},${checkpointed})`;

/**
 * R holds a snapshot (`slot` 0: opened on an empty WAL; 1: one that reads the WAL), B commits, A rebuilds and stops at
 * W. Then R lets go, B stays silent, and A finishes by its own timer.
 */
async function longReader({ slot, variant = {} }) {
  const { file, b, r } = newDatabase();
  const commit = () => b.exec("UPDATE fg SET v = v + 1 WHERE id = 1");
  if (slot === 1) commit();
  openReader(r);
  for (let i = 0; i < 5; i += 1) commit();
  const before = checkpoint(b, "NOOP");
  const passive = checkpoint(b, "PASSIVE");
  const a = startChild({ file, rule: "sizeTruncate", ...variant });
  try {
    await a.waitFor("A opens the database", ({ type }) => type === "ready");
    a.go();
    const first = await a.waitFor("A is refused while R reads", ({ type }) => type === "refused");
    let held = first;
    if (!variant.noTimer) {
      for (let i = 0; i < 9; i += 1) held = await a.waitFor("A retries", ({ type }) => type === "refused");
    }
    check(held.batches === first.batches, `A went on while R was reading: ${first.batches} -> ${held.batches}`);
    const bound = Math.max(LIMIT, held.largest) + before.log;
    check(held.log <= bound, `WAL of ${held.log} frames is over max(W, b) + F = ${bound}`);
    const walBytes = statSync(`${file}-wal`).size;
    r.exec("COMMIT");
    const released = performance.now();
    const done = await a.waitFor("A finishes after R let go, B silent", ({ type }) => type === "done");
    check(differences(b) === 0, "projection differs from the facts");
    return (
      `with R reading: B's PASSIVE ${triple(passive)}, A stopped after ${held.batches} batches at L=${held.log} <= ` +
      `${bound}, ` +
      `last TRUNCATE ${triple(held.last)}, file ${walBytes} bytes; ` +
      `after R: ${done.batches} batches, done in ${Math.round(performance.now() - released)} ms, peak L=${done.peak}`
    );
  } finally {
    await a.stop();
    b.close();
    r.close();
  }
}

/** The other choice: A keeps writing while R reads. The bound is the whole remaining rebuild, L = L0 + Σ b. */
async function goOnWhileReading() {
  const { file, b, r } = newDatabase();
  b.exec("UPDATE fg SET v = v + 1 WHERE id = 1");
  openReader(r);
  const before = checkpoint(b, "NOOP").log;
  const a = startChild({ file, rule: "always" });
  try {
    await a.waitFor("A opens the database", ({ type }) => type === "ready");
    a.go();
    const done = await a.waitFor("A finishes while R reads", ({ type }) => type === "done");
    check(done.log === before + done.added, `L ${done.log} is not L0 + sum of batches ${before} + ${done.added}`);
    return `finished with R reading: L=${done.log} = L0 ${before} + sum of ${done.batches} batches ${done.added} (W is ${LIMIT})`;
  } finally {
    await a.stop();
    b.close();
    r.close();
  }
}

/** While A's TRUNCATE is out, B commits without pause; its longest wait is what A's wait for R costs the foreground. */
async function foregroundWait(waitMs) {
  const { file, b, r } = newDatabase();
  b.exec("UPDATE fg SET v = v + 1 WHERE id = 1");
  openReader(r);
  b.exec("UPDATE fg SET v = v + 1 WHERE id = 1");
  const a = startChild({ file, truncate: true, waitMs });
  try {
    await a.waitFor("A opens the database", ({ type }) => type === "ready");
    a.go();
    let longest = 0;
    let commits = 0;
    const deadline = performance.now() + STEP_LIMIT_MS;
    while (!a.inbox.some(({ type }) => type === "done")) {
      check(performance.now() < deadline, "timed out at step: A's TRUNCATE returns");
      const start = performance.now();
      b.exec("UPDATE fg SET v = v + 1 WHERE id = 1");
      longest = Math.max(longest, performance.now() - start);
      commits += 1;
      await new Promise((resolve) => setImmediate(resolve));
    }
    const done = a.inbox.find(({ type }) => type === "done");
    check(done.last.busy === 1, "TRUNCATE was expected to fail while R reads");
    check(longest < 500, `B waited ${Math.round(longest)} ms for its write lock while A waited for R`);
    return `B's longest wait ${longest.toFixed(1)} ms over ${commits} commits; TRUNCATE ${triple(done.last)} in ${done.ms.toFixed(1)} ms`;
  } finally {
    await a.stop();
    b.close();
    r.close();
  }
}

const CASES = [
  ["long reader on a snapshot in the WAL", () => longReader({ slot: 1 })],
  ["long reader opened on an empty WAL", () => longReader({ slot: 0 })],
  ["going on while the reader stays", goOnWhileReading],
  ["TRUNCATE without waiting", () => foregroundWait(0)],
];

const MUTANTS = [
  ["busy = 0 taken for caught up", () => longReader({ slot: 0, variant: { busyOnly: true } })],
  ["no gate while R reads", () => longReader({ slot: 1, variant: { rule: "always" } })],
  ["A without its own timer", () => longReader({ slot: 1, variant: { noTimer: true } })],
  ["TRUNCATE that waits for the reader", () => foregroundWait(1500)],
];

async function main() {
  const mutants = process.argv.includes("--mutants");
  let failed = 0;
  for (const [name, run] of mutants ? MUTANTS : CASES) {
    const start = performance.now();
    let outcome;
    let threw = false;
    try {
      outcome = await run();
    } catch (error) {
      threw = true;
      outcome = error.message;
    }
    if (threw !== mutants) failed += 1;
    const mark = mutants ? (threw ? "RED (expected)" : "SURVIVED") : threw ? "FAILED" : "ok";
    console.log(`${mark}: ${name} [${Math.round(performance.now() - start)} ms]\n    ${outcome}`);
  }
  console.log(failed ? `${failed} not as claimed` : "all as claimed");
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[2] === "child") {
  const options = JSON.parse(process.argv[3]);
  if (options.truncate) runTruncate(options);
  else runRebuild(options);
} else await main();
