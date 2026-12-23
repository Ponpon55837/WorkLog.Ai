/*
 * Deterministic schedules on three real connections (A rebuilds, B commits, R reads); no sleep, no probability.
 *   node interleave.mjs            every case, exits non-zero when a claim does not hold
 *   node interleave.mjs --mutants  every broken variant must fail its case
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  changeFacts,
  checkpoint,
  createGate,
  createModel,
  createRebuild,
  dataVersion,
  differences,
  makeTempDirectory,
  openConnection,
  truncateNow,
} from "./lib.mjs";

const ROUNDS = 400;
const LIMIT = 300;
const directory = makeTempDirectory();
let files = 0;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function touch(db) {
  db.exec("UPDATE fg SET v = v + 1 WHERE id = 1");
}

function openReader(db) {
  db.exec("BEGIN");
  db.prepare("SELECT v FROM fg").get();
}

/**
 * Drives a rebuild for at most ROUNDS attempts. `peak` is the largest L any point saw, `maxFrames` the largest number of
 * frames one batch added, `foreground` the most frames B added between two resets.
 */
function drive({ rule, schedule = () => {}, model, stop = () => false, change, variant = {}, rounds = ROUNDS }) {
  const file = join(directory, `case-${(files += 1)}.db`);
  createModel(file, { parts: 4, sessions: 6, paths: 100, ...model });
  const [a, b, r1, r2] = Array.from({ length: 4 }, () => openConnection(file, { autocheckpoint: 0 }));
  const seen = { peak: 0, foreground: 0, foregroundRun: 0, previous: { log: 0, checkpointed: 0 }, perPart: {}, order: [] };
  const state = () => checkpoint(b, "NOOP");
  const wasReset = (before, after) => after.checkpointed < before.checkpointed || after.log < before.log;

  /** B's work: the frames it adds count from the last reset, which may be its own. */
  function observed(work) {
    const before = state();
    const result = work();
    const after = state();
    if (wasReset(before, after)) seen.foregroundRun = after.log;
    else seen.foregroundRun += after.log - before.log;
    seen.foreground = Math.max(seen.foreground, seen.foregroundRun);
    seen.peak = Math.max(seen.peak, after.log);
    seen.previous = after;
    return result;
  }

  const actors = { a, b, r1, r2, commit: () => observed(() => touch(b)), step: 0 };
  actors.change = (part) => observed(() => changeFacts(b, part, (actors.step += 1), variant));
  const gate = createGate(a, {
    rule,
    limit: LIMIT,
    giveUpAfter: 20,
    hook: (point) => {
      const now = state();
      if (wasReset(seen.previous, now)) seen.foregroundRun = 0;
      seen.previous = now;
      seen.peak = Math.max(seen.peak, now.log);
      schedule(point, actors);
    },
    busyOnly: variant.busyOnly,
    fileSize: variant.fileSize && (() => statSync(`${file}-wal`).size),
  });
  const rebuild = createRebuild(a, { rowsPerBatch: 50, ...variant });
  const expected = () => Math.max(20, 2 * gate.stats.maxFrames);
  let round = 0;

  function step() {
    round += 1;
    rebuild.prepare();
    change?.(actors, round);
    const outcome = gate.attempt(expected(), () => rebuild.run());
    if (outcome.ran && outcome.result) {
      const { part } = outcome.result;
      seen.perPart[part] = (seen.perPart[part] ?? 0) + 1;
      seen.order.push(part);
    }
    return outcome;
  }

  while (round < rounds && rebuild.pending() > 0 && !stop(seen, round)) step();
  const result = { ...seen, rounds: round, pending: rebuild.pending(), ...gate.stats, file, actors, rebuild, step };
  result.close = () => [a, b, r1, r2].forEach((db) => db.close());
  return result;
}

function describe(run) {
  return (
    `batches=${run.batches} pending=${run.pending} attempts=${run.rounds} locks=${run.locks}/${run.lockTries} ` +
    `refusedRun=${run.maxRefusedRun} peak=${run.peak} batch<=${run.maxFrames} foreground<=${run.foreground}`
  );
}

/** Peak L ≤ max(W, b) + F: b the largest batch, F the frames B adds between two resets. */
function assertBounded(run) {
  const bound = Math.max(LIMIT, run.maxFrames) + run.foreground;
  check(run.peak <= bound, `WAL peak ${run.peak} frames is over max(W, b) + F = ${bound}: ${describe(run)}`);
}

function assertTruth(run) {
  const wrong = differences(run.actors.a);
  check(wrong === 0, `projection differs from the facts: ${wrong} rows`);
}

// ---- schedules ----

/** B commits between every two steps of A: after the version is read, after the checkpoint, before the lock, after the batch. */
function everyGap(point, { commit }) {
  commit();
}

/** What a commit landing while PASSIVE copies leaves behind: C stops at the old end of the WAL and L is past it. */
function insideCheckpoint(point, { r1, commit }) {
  if (point === "before-checkpoint") {
    openReader(r1);
    commit();
  } else if (point === "after-checkpoint") r1.exec("COMMIT");
}

/** Readers hand over: at every moment one of them uses the WAL, and at every checkpoint its snapshot is the newest. */
function handOver(point, all) {
  if (point !== "after-batch") return;
  all.turn = !all.turn;
  const [incoming, outgoing] = all.turn ? [all.r1, all.r2] : [all.r2, all.r1];
  openReader(incoming);
  if (outgoing.isTransaction) outgoing.exec("COMMIT");
}

// ---- cases ----

/** reset by writer w ⟺ at w's snapshot C = L > 0, and at its first WAL write no reader holds a slot ≥ 1. */
function resetCondition() {
  const file = join(directory, "reset.db");
  createModel(file, { parts: 1, sessions: 1, paths: 1 });
  const [a, b, r] = Array.from({ length: 3 }, () => openConnection(file, { autocheckpoint: 0 }));
  let rows = 0;
  for (const reader of ["none", "slot 0", "slot 0, opened late", "newest snapshot in WAL", "old snapshot in WAL"]) {
    for (const lateCommit of [false, true]) {
      for (const writer of ["A", "B"]) {
        check(truncateNow(a).busy === 0, "setup: the WAL must start empty");
        if (reader === "slot 0") openReader(r);
        for (let i = 0; i < 5; i += 1) touch(b);
        if (reader === "newest snapshot in WAL" || reader === "old snapshot in WAL") openReader(r);
        if (reader === "old snapshot in WAL") touch(b);
        const version = dataVersion(a);
        const triple = checkpoint(a, "PASSIVE");
        if (reader === "slot 0, opened late") openReader(r);
        if (lateCommit) touch(b);
        const before = checkpoint(a, "NOOP");
        const quiet = triple.busy === 0 && triple.log === triple.checkpointed && dataVersion(a) === version;
        touch(writer === "A" ? a : b);
        const after = checkpoint(a, "NOOP");
        const reset = after.log <= before.log;
        const complete = before.log === before.checkpointed;
        // The late commit itself resets the WAL when it could; then L is 1 and not copied back.
        const predicted = complete && !reader.endsWith("in WAL");
        check(reset === predicted, `reset=${reset}, predicted=${predicted}: ${reader}, late=${lateCommit}, ${writer}`);
        console.log(
          `  reader=${reader.padEnd(22)} lateCommit=${String(lateCommit).padEnd(5)} writer=${writer} ` +
            `checkpoint=(${triple.busy},${triple.log},${triple.checkpointed}) L:${before.log}->${after.log} ` +
            `reset=${String(reset).padEnd(5)} rule1=${quiet}`,
        );
        if (r.isTransaction) r.exec("COMMIT");
        rows += 1;
      }
    }
  }
  const version = dataVersion(a);
  touch(b);
  const committed = dataVersion(a);
  truncateNow(b);
  const truncated = dataVersion(a);
  console.log(`  data_version: start ${version}, after B's commit ${committed}, after B's TRUNCATE alone ${truncated}`);
  check(truncated !== committed, "a TRUNCATE without a commit was expected to change data_version");
  [a, b, r].forEach((db) => db.close());
  return `${rows} combinations match the formula`;
}

/** Rule 1 makes no batch at all when B commits in every gap; with B silent the same rebuild finishes. */
function ruleOneStarves() {
  const starved = drive({ rule: "commits", schedule: everyGap });
  check(starved.batches === 0, `expected no batch: ${describe(starved)}`);
  check(starved.locks === ROUNDS, "every write lock was granted, so this is the rule and not the lock");
  starved.close();
  const quiet = drive({ rule: "commits" });
  check(quiet.pending === 0, `expected to finish with B silent: ${describe(quiet)}`);
  quiet.close();
  return `B in every gap: ${describe(starved)}\n    B silent:       ${describe(quiet)}`;
}

function progressUnder(schedule, rule, variant, rounds) {
  const run = drive({ rule, schedule, variant, rounds });
  check(run.pending === 0, `did not finish: ${describe(run)}`);
  assertBounded(run);
  assertTruth(run);
  run.close();
  return describe(run);
}

/** Rule 2 stops for good once over W when each copy-back is overtaken; the TRUNCATE rules finish the rest under the lock. */
function ruleTwoStarves() {
  const run = drive({ rule: "size", schedule: insideCheckpoint });
  check(run.pending > 0 && run.maxRefusedRun > ROUNDS / 2, `expected to stop at W: ${describe(run)}`);
  run.close();
  return describe(run);
}

/** Rule 1 sees commits, not readers: with readers handing over it approves every batch and no batch resets the WAL. */
function tooLoose(rule) {
  const run = drive({ rule, schedule: handOver });
  const bound = Math.max(LIMIT, run.maxFrames) + run.foreground;
  check(run.pending === 0 && run.peak > 2 * bound, `expected an unbounded WAL: ${describe(run)}`);
  run.close();
  return `${describe(run)} (max(W, b) + F would be ${bound})`;
}

function boundedUnderHandOver(rule, variant) {
  const run = drive({ rule, schedule: handOver, variant, stop: (_, round) => round >= 100 });
  assertBounded(run);
  const { r1, r2 } = run.actors;
  [r1, r2].forEach((db) => db.isTransaction && db.exec("COMMIT"));
  run.close();
  return `stopped, not finished: ${describe(run)}`;
}

/** B changes facts of part 0 before every attempt and in every gap; the other parts still finish, and then part 0 does. */
function quietParts(rule, variant) {
  const run = drive({
    rule,
    variant,
    change: ({ change }) => change(0),
    schedule: (point, { commit }) => commit(),
    stop: (seen, round) => round >= 60,
  });
  const quiet = [1, 2, 3].map((part) => run.perPart[part] ?? 0);
  const { a } = run.actors;
  const dirty = a.prepare("SELECT id FROM part WHERE dirty = 1").all();
  check(
    dirty.every(({ id }) => id === 0),
    `quiet parts did not finish, batches per part 1..3 = ${quiet}: ${describe(run)}`,
  );
  const rows = a.prepare("SELECT COUNT(*) AS n FROM fact WHERE session_id < 'part-001'").get().n;
  const most = dirty.length * (Math.floor(rows / 50) + 1);
  let batches = 0;
  // From here B is silent: every step of the bound has to be a batch or a refusal that the next attempt gets past.
  const silent = createGate(a, { rule, limit: LIMIT });
  for (let i = 0; i < 4 * most && run.rebuild.pending() > 0; i += 1) {
    run.rebuild.prepare();
    if (silent.attempt(20, () => run.rebuild.run()).ran) batches += 1;
  }
  check(run.rebuild.pending() === 0 && batches <= most, `took ${batches} batches after the last change, bound ${most}`);
  assertTruth(run);
  run.close();
  return `batches per quiet part=${quiet}, after the last change ${batches} <= ${most}; ${describe(run)}`;
}

/** B changes facts of the part this attempt serves (round robin: part r - 1 mod 4), right before the lock. */
function sameFacts(variant) {
  const run = drive({
    rule: "sizeTruncate",
    variant,
    rounds: 2000,
    change: ({ change }, round) => round <= 60 && round % 3 === 0 && change((round - 1) % 4),
  });
  check(run.pending === 0, `did not finish: ${describe(run)}`);
  assertTruth(run);
  run.close();
  return `equal to the facts; ${describe(run)}`;
}

/** An estimate over W may only wait for a reset, never for "L + b ≤ W", which no WAL can satisfy. */
function hugeBatch() {
  const file = join(directory, "huge.db");
  createModel(file, { parts: 1, sessions: 4, paths: 100 });
  const [a, b] = [openConnection(file, { autocheckpoint: 0 }), openConnection(file)];
  const gate = createGate(a, { rule: "sizeTruncate", limit: 50, hook: () => touch(b) });
  const rebuild = createRebuild(a, { rowsPerBatch: 200 });
  for (let i = 0; i < 5 && rebuild.pending() > 0; i += 1) gate.attempt(10_000, () => rebuild.run());
  check(rebuild.pending() === 0, "a batch larger than W never ran");
  [a, b].forEach((db) => db.close());
  return `finished in ${gate.stats.batches} batches with b = 10000 > W = 50`;
}

const CASES = [
  ["when the WAL is reset", resetCondition],
  ["rule 1 starves under commits in every gap", ruleOneStarves],
  ["rule 2 under commits in every gap", () => progressUnder(everyGap, "size")],
  ["rule 3 under commits in every gap", () => progressUnder(everyGap, "truncate")],
  ["rule 4 under commits in every gap", () => progressUnder(everyGap, "giveUp", {}, 2000)],
  ["proposal under commits in every gap", () => progressUnder(everyGap, "sizeTruncate")],
  ["rule 2 starves when commits overtake the copy-back", ruleTwoStarves],
  ["rule 3 when commits overtake the copy-back", () => progressUnder(insideCheckpoint, "truncate")],
  ["proposal when commits overtake the copy-back", () => progressUnder(insideCheckpoint, "sizeTruncate")],
  ["rule 1 has no WAL bound when readers hand over", () => tooLoose("commits")],
  ["rule 2 has no WAL bound when readers hand over", () => tooLoose("size")],
  ["rule 4 has no WAL bound when readers hand over", () => tooLoose("giveUp")],
  ["rule 3 stops when readers hand over", () => boundedUnderHandOver("truncate")],
  ["proposal stops when readers hand over", () => boundedUnderHandOver("sizeTruncate")],
  ["proposal: quiet parts, then the busy one", () => quietParts("sizeTruncate")],
  ["proposal: facts changed during the rebuild", () => sameFacts({})],
  ["proposal: a batch larger than W", hugeBatch],
];

const MUTANTS = [
  ["rule 1 as the gate, commits in every gap", () => progressUnder(everyGap, "commits")],
  ["rule 1 as the gate, one busy part", () => quietParts("commits")],
  ["rule 1 as the gate, readers hand over", () => boundedUnderHandOver("commits")],
  ["rule 2 as the gate, copy-back overtaken", () => progressUnder(insideCheckpoint, "size")],
  ["busy = 0 taken for caught up", () => boundedUnderHandOver("sizeTruncate", { busyOnly: true })],
  ["L read off the file size (rule 2)", () => progressUnder(everyGap, "size", { fileSize: true })],
  ["lowest dirty part first", () => quietParts("sizeTruncate", { lowestFirst: true })],
  ["facts read before the lock", () => sameFacts({ staleRead: true })],
  ["change keeps the cursor", () => sameFacts({ keepCursor: true })],
];

const mutants = process.argv.includes("--mutants");
let failed = 0;
for (const [name, run] of mutants ? MUTANTS : CASES) {
  const start = performance.now();
  let outcome;
  let threw = false;
  try {
    outcome = run();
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
