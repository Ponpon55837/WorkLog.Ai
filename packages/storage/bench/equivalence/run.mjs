import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import console from "node:console";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { classify, judge } from "./classify.mjs";
import { assertRealCopyAllowed, assertSchemaSupported, liveLocations } from "./guards.mjs";
import { assertKnownCases, CASES, selectCases } from "./cases.mjs";
import { FIXTURE_NOW, pinClock } from "../lib/work-baseline.mjs";
import { checkBaseRefusesBranchExport } from "./format-check.mjs";
import { prepareBase, readBaseRef, repositoryRoot } from "./prepare-base.mjs";
import { formatTable, formatTotals } from "./printer.mjs";
import { isMainModule } from "../../../../scripts/main-module.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const TIERS = ["W", "S", "M"];

/**
 * @typedef {object} RunOptions
 * @property {string[]} tiers the tiers to compare, never empty
 * @property {string[] | undefined} caseFilter
 * @property {string | undefined} revealCase
 * @property {boolean} checkMode
 * @property {boolean} timeMode
 * @property {string | undefined} realCopy the copy of a real database
 * @property {number | undefined} phaseEnd
 */

/**
 * The command line, read as a closed set: every argument is one of the flags below, and a flag that takes a value has one.
 * Whatever is not understood is an error, never a default: `--tier=` would otherwise compare no tier, and `--real-copy`
 * without a path would run on the synthetic data, and both ended with exit 0 as if a comparison had passed (RT7-L6).
 * The set is closed over its dependencies too: `--time` times a copy of a real database, so without `--real-copy` it
 * would be accepted and do nothing (RT8-L2).
 * @param {readonly string[]} args
 * @returns {RunOptions}
 */
export function parseRunArguments(args) {
  /** @type {RunOptions} */
  const options = {
    tiers: ["S", "M"],
    caseFilter: undefined,
    revealCase: undefined,
    checkMode: false,
    timeMode: false,
    realCopy: undefined,
    phaseEnd: undefined,
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const equals = argument.indexOf("=");
    const [flag, value] = equals < 0 ? [argument, undefined] : [argument.slice(0, equals), argument.slice(equals + 1)];
    /** The next argument, for a flag whose value follows it. */
    const next = () => {
      const following = args[index + 1];
      if (following === undefined || following === "" || following.startsWith("--"))
        throw new Error(`${flag} needs a value after it.`);
      index += 1;
      return following;
    };
    if (value !== undefined && ["--tier", "--cases", "--phase-end"].includes(flag) && value === "")
      throw new Error(`${flag}= is empty: it needs a value.`);
    if (flag === "--check" && value === undefined) options.checkMode = true;
    else if (flag === "--time" && value === undefined) options.timeMode = true;
    else if (flag === "--reveal" && value === undefined) options.revealCase = next();
    else if (flag === "--real-copy" && value === undefined) options.realCopy = next();
    else if (flag === "--tier" && value !== undefined) {
      options.tiers = value.split(",");
      const unknown = options.tiers.filter((tier) => !TIERS.includes(tier));
      if (unknown.length > 0)
        throw new Error(`--tier takes ${TIERS.join(", ")} comma separated, not ${unknown.join(", ")}.`);
    } else if (flag === "--cases" && value !== undefined) {
      options.caseFilter = value.split("|");
      if (options.caseFilter.includes("")) throw new Error("--cases has an empty case name.");
    } else if (flag === "--phase-end" && value !== undefined) {
      options.phaseEnd = Number(value);
      if (!Number.isInteger(options.phaseEnd)) throw new Error(`--phase-end takes a phase number, not ${value}.`);
    } else throw new Error(`Unknown argument ${argument}.`);
  }
  if (options.timeMode && options.realCopy === undefined)
    throw new Error("--time needs --real-copy: it times a copy of a real database.");
  return options;
}

/** What this run was asked for: set by `main`, so that importing this file reads no command line. */
let options = parseRunArguments([]);
const SHOWN = [
  "base",
  "branch",
  "truth",
  "equal",
  "old_dropped",
  "old_extra",
  "old_duplicated",
  "tie_reorder",
  "marker_added",
  "budget_moved",
  "both_missed",
  "both_duplicated",
  "empty",
  "forbidden",
  "mismatch",
];

/**
 * @typedef {import("./classify.mjs").Projection} Projection
 * @typedef {import("./classify.mjs").LedgerEntry} LedgerEntry
 * @typedef {{ cases: Record<string, Projection & { error?: string }> }} ChildOutput what one child process wrote
 */

/** @returns {Record<string, LedgerEntry>} */
function loadLedger() {
  const path = join(here, "expected-differences.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

function checkpointedCopy(source, target) {
  const db = new DatabaseSync(source);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
  copyFileSync(source, target);
}

async function generateSynthetic(tier, directory, baseRoot) {
  if (tier === "W") {
    const { generateWindowDatabase } = await import("../lib/synthetic-window.mjs");
    return generateWindowDatabase({ directory, repositoryRoot: baseRoot });
  }
  const { generateScaleDatabase } = await import("../lib/synthetic-scale.mjs");
  return generateScaleDatabase({ tier, directory, repositoryRoot: baseRoot });
}

/**
 * Every child reads at the instant `now` (child.mjs pins its clock there), so base, branch and truth judge one database
 * at one "now" and a synthetic run does not change with the day it runs on. A case with `daysAfterNow` reads that many
 * days later on the same timeline, so a clock-relative part of a response (the 7-day Knowledge backlog hint) is
 * compared on purpose, not by the date the job happens to run.
 */
function runChild(role, { buildRoot, databasePath, outputPath, salt, now, quiet, time = false }) {
  const childArguments = [join(here, "child.mjs"), `--role=${role}`, `--db=${databasePath}`, `--out=${outputPath}`];
  if (buildRoot) childArguments.push(`--build=${buildRoot}`);
  if (options.caseFilter) childArguments.push(`--cases=${options.caseFilter.join("|")}`);
  if (time) childArguments.push("--time");
  const result = spawnSync(process.execPath, childArguments, {
    env: { ...process.env, WI_EQ_SALT: salt, WI_EQ_NOW: now, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
    stdio: ["ignore", "ignore", quiet ? "ignore" : "inherit"],
  });
  if (result.status !== 0) throw new Error(`The ${role} child failed${quiet ? "" : "; see its output above"}.`);
  return JSON.parse(readFileSync(outputPath, "utf8"));
}

/**
 * Judges every selected case on the sides that ran. A case that a side that ran does not have is an error (`threw`),
 * not a case that is left out.
 * @param {{ base: ChildOutput, branch: ChildOutput, truth?: ChildOutput, ledger: Record<string, LedgerEntry>, tier: string, real: boolean }} runs
 */
export function compareRuns({ base, branch, truth, ledger, tier, real }) {
  // The ledger may only describe cases: an entry of a case that was renamed is a verdict that no longer applies to anything.
  assertKnownCases("expected-differences.json", Object.keys(ledger));
  const rows = [];
  let forbidden = 0;
  let mismatched = 0;
  let threw = 0;
  const problems = [];
  const empties = [];
  for (const entry of selectCases(options.caseFilter)) {
    const b = base.cases[entry.name];
    const n = branch.cases[entry.name];
    const t = truth?.cases[entry.name];
    // Every selected case must be on every side that was run: a side that does not have it is an error, or the gate
    // would pass by comparing less. `truth` is asked only for the cases that have a SQL answer of their own.
    const truthAbsent = truth !== undefined && entry.truth !== undefined && !t;
    if (!b || !n || truthAbsent) {
      threw += 1;
      const absent = [...(b ? [] : ["base"]), ...(n ? [] : ["branch"]), ...(truthAbsent ? ["truth"] : [])];
      problems.push({ name: entry.name, problem: `missing:${absent.join("+")}` });
      continue;
    }
    if (b.facts?.threw || n.facts?.threw || t?.facts?.threw) threw += 1;
    const counts = classify({ base: b, branch: n, truth: t, compare: entry.compare });
    const verdict = judge({ counts, entry: ledger[entry.name], tier, real });
    forbidden += verdict.forbidden;
    if (!verdict.ok) mismatched += 1;
    for (const problem of verdict.problems) problems.push({ name: entry.name, problem });
    const empty = b.facts?.skipped || (b.ids.length === 0 && n.ids.length === 0 && (t?.ids.length ?? 0) === 0) ? 1 : 0;
    if (empty) empties.push(entry.name);
    const cells = {
      empty,
      base: b.ids.length,
      branch: n.ids.length,
      truth: t ? t.ids.length : -1,
      ...counts,
      forbidden: verdict.forbidden,
      mismatch: verdict.problems.length,
    };
    rows.push({ name: entry.name, cells: SHOWN.map((column) => cells[column]) });
  }
  // A real copy has no "empty on every tier" check to fall back on: if every selected case came back without a row or was
  // skipped (its selector found nothing), nothing was compared, and that is an error, not a clean run.
  if (real && empties.length === rows.length)
    throw new Error("Every selected case is empty or skipped on this copy: nothing was compared.");
  return { rows, forbidden, mismatched, threw, problems, empties };
}

function printProblems(problems) {
  for (const { name, problem } of problems) {
    const [kind, className, wanted, got] = problem.split(":");
    const detail = kind === "count" ? `${className} expected ${wanted}, observed ${got}` : `${kind} ${className}`;
    console.log(`  ${name}: ${detail}`);
  }
}

async function runSynthetic(tier, baseRoot) {
  const workspace = mkdtempSync(join(tmpdir(), "wi-equivalence-"));
  chmodSync(workspace, 0o700);
  const salt = randomBytes(32).toString("hex");
  try {
    const generated = await generateSynthetic(tier, join(workspace, "source"), baseRoot);
    generated.store.close();
    // main() pinned this process to the synthetic timeline before generating; the children read right after it.
    const now = new Date().toISOString();
    const copies = {};
    for (const role of ["base", "branch", "truth"]) {
      mkdirSync(join(workspace, role));
      copies[role] = join(workspace, role, "database.sqlite");
      checkpointedCopy(generated.databasePath, copies[role]);
    }
    const run = (role, buildRoot) =>
      runChild(role, {
        buildRoot,
        databasePath: copies[role],
        outputPath: join(workspace, `${role}.json`),
        salt,
        now,
        quiet: false,
      });
    const base = run("base", baseRoot);
    const branch = run("branch", repositoryRoot);
    const truth = run("truth");
    const result = compareRuns({ base, branch, truth, ledger: loadLedger(), tier, real: false });
    console.log(`\ntier ${tier}`);
    console.log(formatTable({ columns: SHOWN, rows: result.rows, allowedNames: CASES.map((entry) => entry.name) }));
    printProblems(result.problems);
    for (const entry of CASES)
      for (const side of [base, branch, truth]) {
        const error = side.cases[entry.name]?.error;
        if (error) console.log(`  ${entry.name} threw: ${error}`);
      }
    if (options.revealCase) {
      for (const [label, side] of [
        ["base", base],
        ["branch", branch],
        ["truth", truth],
      ]) {
        const found = side.cases[options.revealCase];
        if (found)
          console.log(
            `  ${options.revealCase} ${label}: ${found.ids.length} hashed ids, facts ${JSON.stringify(found.facts)}`,
          );
      }
    }
    return result;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

const TIME_COLUMNS = [
  "base_us",
  "branch_us",
  "ratio_pct",
  "aa_spread_us",
  "rows_base",
  "rows_branch",
  "bytes_base",
  "bytes_branch",
  "gate",
];
const TIME_ROUNDS = 7;
const NOT_GATED_BELOW_US = 5_000;
const RATIO_LIMIT_PCT = 130;
const ABSOLUTE_GAP_US = 5_000;
const SPREAD_FACTOR = 2;
const GATE_OK = 0;
const GATE_FAILED = 1;
const GATE_NOT_GATED = 2;

/** @typedef {{ timing: Record<string, { medianUs: number }>, integrityOk: number, foreignKeyViolations: number }} TimingRound what a timing child wrote */

/**
 * The cases a build tried to time (it has an entry for the case, `medianUs` -1 when the read threw) that some build did
 * not time in any round. A case that is gone from the table because it threw would otherwise drop out of the report and
 * out of the failures: the comparison needs all three builds, so a missing one is a failure, not a skipped row (RT7-L6).
 * Its input is only what it reads: the `timing` table of each round, not the integrity fields the rest of the run reads.
 * @param {Array<{ id: string, rounds: Array<Pick<TimingRound, "timing">> }>} builds
 * @returns {Array<{ name: string, builds: string[] }>}
 */
export function untimedCases(builds) {
  const tried = new Set(builds.flatMap((build) => build.rounds.flatMap((round) => Object.keys(round.timing))));
  const timed = (build, name) => build.rounds.some((round) => round.timing[name]?.medianUs >= 0);
  return [...tried]
    .map((name) => ({ name, builds: builds.filter((build) => !timed(build, name)).map((build) => build.id) }))
    .filter((entry) => entry.builds.length > 0);
}

/**
 * E3. Seven rounds with a rotating order of three builds: the base, the branch and a second copy of the base (A/A, so
 * the noise of the machine is measured on the same code). Each build keeps one database copy across rounds. A case
 * reports the minimum of its per-round medians (5 warm-ups, 40 timed runs per round). The deterministic gate is rows and
 * bytes per read; the timing gate fails only when the branch is slower by 30 %, by 5 ms and by more than twice the A/A
 * spread. Reads whose base time is under 5 ms are reported, not gated. finalizeSession is timed like a read: its work is
 * gated by the scale bench and the work baseline (docs/testing.md, "寫入成本").
 */
function runTiming({ source, workspace, baseRoot, salt, now }) {
  /** @type {Array<{ id: string, role: string, root: string, copy: string, rounds: TimingRound[] }>} */
  const builds = [
    { id: "base", role: "base", root: baseRoot },
    { id: "branch", role: "branch", root: repositoryRoot },
    { id: "aa", role: "base", root: baseRoot },
  ].map((build) => ({ ...build, copy: join(workspace, `time-${build.id}.sqlite`), rounds: [] }));
  for (const build of builds) copyFileSync(source, build.copy);
  for (let round = 0; round < TIME_ROUNDS; round += 1) {
    const shift = round % builds.length;
    for (const build of [...builds.slice(shift), ...builds.slice(0, shift)]) {
      build.rounds.push(
        runChild(build.role, {
          buildRoot: build.root,
          databasePath: build.copy,
          outputPath: join(workspace, `time-${build.id}-${round}.json`),
          salt,
          now,
          quiet: options.realCopy !== undefined,
          time: true,
        }),
      );
    }
  }
  const [base, branch, aa] = builds;
  const ledger = loadLedger();
  assertKnownCases("expected-differences.json", Object.keys(ledger));
  const stat = (build, name) => {
    const items = build.rounds.map((round) => round.timing[name]).filter((item) => item && item.medianUs >= 0);
    if (items.length === 0) return undefined;
    return {
      medianUs: Math.min(...items.map((item) => item.medianUs)),
      rows: items[items.length - 1].rows,
      bytes: items[items.length - 1].bytes,
    };
  };
  const rows = [];
  let failures = 0;
  for (const { name, builds: without } of untimedCases(builds)) {
    console.log(`  ${name}: not timed on ${without.join(", ")} (it threw, or there is nothing to read)`);
    failures += 1;
  }
  for (const name of [...CASES.map((entry) => entry.name), "finalizeSession"]) {
    const b = stat(base, name);
    const n = stat(branch, name);
    const a = stat(aa, name);
    if (!b || !n || !a) continue;
    const spread = Math.abs(a.medianUs - b.medianUs);
    const gap = n.medianUs - b.medianUs;
    const dropped = ledger[name]?.pending !== true && (ledger[name]?.allowed ?? []).includes("old_dropped");
    const grew = !dropped && (n.rows > b.rows || n.bytes > b.bytes);
    let gate = GATE_OK;
    if (b.medianUs < NOT_GATED_BELOW_US) gate = GATE_NOT_GATED;
    else if (n.medianUs * 100 > RATIO_LIMIT_PCT * b.medianUs && gap > ABSOLUTE_GAP_US && gap > SPREAD_FACTOR * spread)
      gate = GATE_FAILED;
    if (grew) gate = GATE_FAILED;
    if (gate === GATE_FAILED) failures += 1;
    rows.push({
      name,
      cells: [
        b.medianUs,
        n.medianUs,
        Math.round((n.medianUs / Math.max(b.medianUs, 1)) * 100),
        spread,
        b.rows,
        n.rows,
        b.bytes,
        n.bytes,
        gate,
      ],
    });
  }
  if (rows.length === 0) {
    console.log("  no case was timed on all three builds");
    failures += 1;
  }
  const finalBranch = branch.rounds[branch.rounds.length - 1];
  console.log(
    formatTable({
      columns: TIME_COLUMNS,
      rows,
      allowedNames: [...CASES.map((entry) => entry.name), "finalizeSession"],
    }),
  );
  console.log(
    formatTotals({
      timingFailures: failures,
      integrityOk: finalBranch.integrityOk,
      foreignKeyViolations: finalBranch.foreignKeyViolations,
    }),
  );
  return failures + (finalBranch.integrityOk === 1 && finalBranch.foreignKeyViolations === 0 ? 0 : 1);
}

/** Aggregate-only run on a copy of a real database: refusals first, a private copy, salted hashes, integers only. */
async function runRealCopy(path, baseRoot) {
  if (options.revealCase !== undefined) throw new Error("--reveal is refused with --real-copy.");
  const source = assertRealCopyAllowed(path, liveLocations({ env: process.env, home: homedir(), repositoryRoot }));
  const workspace = mkdtempSync(join(tmpdir(), "wi-equivalence-real-"));
  chmodSync(workspace, 0o700);
  const salt = randomBytes(32).toString("hex");
  // A real copy lives on the real timeline: every child reads at the instant the copies were taken.
  const now = new Date().toISOString();
  try {
    const copies = {};
    for (const role of ["base", "branch", "truth"]) {
      mkdirSync(join(workspace, role), { mode: 0o700 });
      copies[role] = join(workspace, role, "database.sqlite");
      copyFileSync(source, copies[role]);
      chmodSync(copies[role], 0o600);
    }
    const schemaFrom = assertSchemaSupported(copies.base, readBaseRef().schemaVersion);
    if (options.timeMode) {
      const failures = runTiming({ source: copies.base, workspace, baseRoot, salt, now });
      return { forbidden: failures, mismatched: 0, threw: 0 };
    }
    const run = (role, buildRoot) =>
      runChild(role, {
        buildRoot,
        databasePath: copies[role],
        outputPath: join(workspace, `${role}.json`),
        salt,
        now,
        quiet: true,
      });
    const base = run("base", baseRoot);
    const branch = run("branch", repositoryRoot);
    const truth = run("truth");
    const result = compareRuns({ base, branch, truth, ledger: loadLedger(), tier: "real", real: true });
    console.log(formatTable({ columns: SHOWN, rows: result.rows, allowedNames: CASES.map((entry) => entry.name) }));
    console.log(
      formatTotals({
        projects: branch.totals.projects,
        sessions: branch.totals.sessions,
        schemaFrom,
        schemaTo: branch.totals.schemaVersion,
        forbidden: result.forbidden,
        mismatched: result.mismatched,
        errors: result.threw,
      }),
    );
    return result;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

/**
 * A phase cannot end while a ledger entry of that phase or an earlier one is still pending.
 * @param {Record<string, LedgerEntry>} ledger
 * @param {number} phase
 * @returns {string[]} the names of the pending entries
 */
export function pendingEntries(ledger, phase) {
  return Object.entries(ledger)
    .filter(([, entry]) => entry.pending === true && (entry.phase ?? 1) <= phase)
    .map(([name]) => name);
}

export async function main(args = process.argv.slice(2)) {
  options = parseRunArguments(args);
  const { phaseEnd, realCopy } = options;
  selectCases(options.caseFilter);
  if (phaseEnd !== undefined) {
    const pending = pendingEntries(loadLedger(), phaseEnd);
    if (pending.length > 0) {
      for (const name of pending) console.log(`  ${name}: ledger entry is still pending`);
      throw new Error(`Phase ${phaseEnd} cannot end: ${pending.length} ledger entries are still pending.`);
    }
  }
  if (realCopy !== undefined) {
    if (options.revealCase !== undefined) throw new Error("--reveal is refused with --real-copy.");
    assertRealCopyAllowed(realCopy, liveLocations({ env: process.env, home: homedir(), repositoryRoot }));
  }
  const baseRoot = prepareBase({ log: (message) => console.error(message) });
  let failed = false;
  const emptyOn = new Map();
  if (realCopy !== undefined) {
    const result = await runRealCopy(realCopy, baseRoot);
    // A forbidden class or an error always fails a real-copy run; unlisted classes fail it with --check.
    if (result.forbidden > 0 || result.threw > 0 || (options.checkMode && result.mismatched > 0)) process.exitCode = 1;
    return;
  }
  // The synthetic data sits on a fixed timeline (lib/synthetic-scale.mjs, lib/synthetic-window.mjs), so its "now" is
  // fixed on it too, as in the scale bench: the generator and every child read on that timeline, never today's date.
  pinClock(FIXTURE_NOW);
  for (const tier of options.tiers) {
    const result = await runSynthetic(tier, baseRoot);
    if (result.forbidden > 0 || result.mismatched > 0 || result.threw > 0) failed = true;
    for (const name of result.empties ?? []) emptyOn.set(name, (emptyOn.get(name) ?? 0) + 1);
    console.log(formatTotals({ forbidden: result.forbidden, mismatched: result.mismatched, errors: result.threw }));
  }
  // A case that returns nothing on every tier proves nothing, so a synthetic run refuses it.
  const never = [...emptyOn].filter(([, count]) => count === options.tiers.length).map(([name]) => name);
  for (const name of never) console.log(`  ${name}: empty on every tier`);
  if (never.length > 0) failed = true;
  // E5 check 3(c): a file exported by this build is refused by the base build, which stays byte-identical.
  if (!options.caseFilter) {
    const format = checkBaseRefusesBranchExport({ baseRoot, branchRoot: repositoryRoot });
    console.log(
      `format check: export version ${format.formatVersion}, base refused ${format.refused}, base unchanged ${format.unchanged}`,
    );
    if (format.refused !== 1 || format.unchanged !== 1) failed = true;
  }
  if (failed && options.checkMode) process.exitCode = 1;
}

if (isMainModule(import.meta)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "The run failed.");
    process.exitCode = 1;
  }
}
