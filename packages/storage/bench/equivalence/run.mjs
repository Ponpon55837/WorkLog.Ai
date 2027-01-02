import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import console from "node:console";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { assertBodyLedger, differingPaths, digestsToRecord, judgeBody } from "./body.mjs";
import { classify, expectedOf, judge } from "./classify.mjs";
import { withContextTotals } from "./context-truth.mjs";
import {
  COMPONENTS,
  DIRECTIONS,
  gridOf,
  judgeCell,
  answerOf,
  truthOf,
  coverageOf,
  probeOf,
  sumOf,
  wrappedOf,
  risesOf,
  REASONS,
  STATES,
  downsOf,
  uncalibratedCells,
} from "./endpoint.mjs";
import { assertRealCopyAllowed, assertSchemaSupported, liveLocations } from "./guards.mjs";
import { assertKnownCases, CASES, isWriteCase, selectCases } from "./cases.mjs";
import { excludedOf, gapsOf } from "./coverage.mjs";
import { FIXTURE_NOW, fixtureRoot, pinClock, seedRandomUuids } from "../lib/work-baseline.mjs";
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
 * @property {boolean} endpointMode the cold-read work of the anchor build against this one (docs/testing.md, "端點證明")
 * @property {boolean} determinism the synthetic answers' bodies of two independently made databases, on each Node given (docs/testing.md, "回應主體的比對")
 * @property {string[]} nodes the Node executables `--determinism` reads on, besides this one
 * @property {boolean} recordDigests write the subtree digests of the entries body-differences.json already has (docs/testing.md, "回應主體的比對")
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
    endpointMode: false,
    determinism: false,
    nodes: [],
    recordDigests: false,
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
    if (value !== undefined && ["--tier", "--cases", "--phase-end", "--node"].includes(flag) && value === "")
      throw new Error(`${flag}= is empty: it needs a value.`);
    if (flag === "--check" && value === undefined) options.checkMode = true;
    else if (flag === "--time" && value === undefined) options.timeMode = true;
    else if (flag === "--endpoint" && value === undefined) options.endpointMode = true;
    else if (flag === "--determinism" && value === undefined) options.determinism = true;
    else if (flag === "--node" && value !== undefined) options.nodes = value.split(",");
    else if (flag === "--record-digests" && value === undefined) options.recordDigests = true;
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
  if (options.endpointMode && (options.realCopy !== undefined || options.revealCase !== undefined))
    throw new Error("--endpoint measures the synthetic tiers only: it takes neither --real-copy nor --reveal.");
  if (
    options.recordDigests &&
    (options.realCopy !== undefined || options.endpointMode || options.determinism || options.caseFilter)
  )
    throw new Error(
      "--record-digests writes the synthetic tiers' digests of every case: it takes none of --real-copy, --endpoint, --determinism, --cases.",
    );
  if (options.nodes.length > 0 && !options.determinism)
    throw new Error("--node names the Node executables --determinism reads on: it needs --determinism.");
  if (
    options.determinism &&
    (options.realCopy !== undefined || options.endpointMode || options.revealCase !== undefined)
  )
    throw new Error(
      "--determinism compares the synthetic tiers with themselves: it takes none of --real-copy, --endpoint, --reveal.",
    );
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
 * @typedef {import("./endpoint.mjs").Run} Run
 * @typedef {import("./classify.mjs").LedgerEntry} LedgerEntry
 * @typedef {{ cases: Record<string, Projection & import("./body.mjs").BodySide & { error?: string }> }} ChildOutput what one child process wrote
 */

/** @returns {Record<string, LedgerEntry>} */
function loadLedger() {
  const path = join(here, "expected-differences.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

const BODY_LEDGER = "body-differences.json";

/**
 * The expected differences of the answers' bodies (body.mjs): only of cases, never of a write case, which has no body.
 * With `digests: false` an entry may lack its digests (what `--record-digests` reads).
 * @returns {Record<string, import("./body.mjs").BodyEntry>}
 */
export function loadBodyLedger({ digests = true } = {}) {
  const ledger = JSON.parse(readFileSync(join(here, BODY_LEDGER), "utf8"));
  assertKnownCases("body-differences.json", Object.keys(ledger));
  const writes = Object.keys(ledger).filter(isWriteCase);
  if (writes.length > 0)
    throw new Error(`body-differences.json names a write case, which has no body: ${writes.join(", ")}.`);
  assertBodyLedger(ledger, TIERS, { digests });
  return ledger;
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

/**
 * The seed of a tier's ids: a base plus the tier's place in TIERS, so that W keeps the seed it always had (0x5eed).
 * @param {string} tier
 */
const seedOf = (tier) => 0x5eed + TIERS.indexOf(tier);

/**
 * The data of a tier is a function of its seed alone: ids come from a generator seeded here, once per tier, before anything
 * is written (their order shapes the B-trees and decides every ORDER BY id), so a tier reads the same bytes whether it
 * runs alone or after another, in the ordinary mode and in the endpoint mode (docs/testing.md).
 */
async function generateSynthetic(tier, directory, baseRoot) {
  seedRandomUuids(seedOf(tier));
  const { generateScaleDatabase, listTheirOwnRows } = await import("../lib/synthetic-scale.mjs");
  const generate =
    tier === "W" ? (await import("../lib/synthetic-window.mjs")).generateWindowDatabase : generateScaleDatabase;
  const generated = await generate({ tier, directory, repositoryRoot: baseRoot });
  if (tier !== "W") await listTheirOwnRows({ ...generated, repositoryRoot: baseRoot });
  pagesWrittenFromARead(generated.databasePath);
  return generated;
}

/**
 * The generators save each page without a read, so nothing shows that its own sources were read, and this build names
 * such sources where the base does not (tests/storage/knowledge-page-unread-citation.test.ts). The comparison is over
 * pages written from a read of what they cite; every other Session received since stays unread. The data revision is put
 * back, so no other case answers with another one.
 */
function pagesWrittenFromARead(databasePath) {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(
      `CREATE TEMP TABLE revision AS SELECT data_revision AS value FROM change_revisions WHERE singleton = 1;
       UPDATE knowledge_pages SET reviewed_through_revision = MAX(reviewed_through_revision, COALESCE((
         SELECT MAX(s.receipt_revision)
         FROM json_each(knowledge_pages.sections_json) section, json_each(section.value, '$.sourceSessionIds') source
         JOIN sessions s ON s.id = source.value), 0));
       UPDATE change_revisions SET data_revision = (SELECT value FROM temp.revision) WHERE singleton = 1`,
    );
  } finally {
    database.close();
  }
}

/**
 * Every child reads at the instant `now` (child.mjs pins its clock there), so base, branch and truth judge one database
 * at one "now" and a synthetic run does not change with the day it runs on. A case with `daysAfterNow` reads that many
 * days later on the same timeline, so a clock-relative part of a response (the 7-day Knowledge backlog hint) is
 * compared on purpose, not by the date the job happens to run.
 */
/**
 * @param {string} role
 * @param {{ buildRoot?: string, databasePath: string, outputPath: string, salt: string, now: string, quiet: boolean, time?: boolean, endpoint?: string, cases?: string[], truth?: boolean, body?: { root: string, samples?: boolean }, node?: string, prepared?: { path: string, sha: string } }} childOptions
 */
function runChild(
  role,
  {
    buildRoot,
    databasePath,
    outputPath,
    salt,
    now,
    quiet,
    time = false,
    endpoint,
    cases = options.caseFilter,
    truth = false,
    body,
    node = process.execPath,
    prepared,
  },
) {
  const childArguments = [join(here, "child.mjs"), `--role=${role}`, `--db=${databasePath}`, `--out=${outputPath}`];
  if (buildRoot) childArguments.push(`--build=${buildRoot}`);
  if (cases) childArguments.push(`--cases=${cases.join("|")}`);
  if (time) childArguments.push("--time");
  if (endpoint) childArguments.push(`--endpoint=${endpoint}`);
  if (truth) childArguments.push("--truth");
  if (body) childArguments.push("--body", `--body-root=${body.root}`, ...(body.samples ? ["--body-sample"] : []));
  if (prepared) childArguments.push(`--prepared=${prepared.path}`, `--prepared-sha=${prepared.sha}`);
  const result = spawnSync(node, childArguments, {
    env: { ...process.env, WI_EQ_SALT: salt, WI_EQ_NOW: now, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
    stdio: ["ignore", "ignore", quiet ? "ignore" : "inherit"],
  });
  if (result.status !== 0) throw new Error(`The ${role} child failed${quiet ? "" : "; see its output above"}.`);
  return JSON.parse(readFileSync(outputPath, "utf8"));
}

/**
 * Judges every selected case on the sides that ran. A case that a side that ran does not have is an error (`threw`),
 * not a case that is left out.
 * `only` names the cases to judge; without it, the cases the command line selected.
 * With `bodyLedger` (the synthetic tiers) the body of each case's answers is judged as well (body.mjs, `judgeBody`): what it
 * finds is a problem of the case like a count the ledger does not expect, and decides nothing else.
 * @param {{ base: ChildOutput, branch: ChildOutput, truth?: ChildOutput, ledger: Record<string, LedgerEntry>, tier: string, real: boolean, only?: string[], bodyLedger?: Record<string, import("./body.mjs").BodyEntry> }} runs
 */
export function compareRuns({ base, branch, truth, ledger, tier, real, only, bodyLedger }) {
  // The ledger may only describe cases: an entry of a case that was renamed is a verdict that no longer applies to anything.
  assertKnownCases("expected-differences.json", Object.keys(ledger));
  const rows = [];
  let forbidden = 0;
  let mismatched = 0;
  let threw = 0;
  const problems = [];
  const empties = [];
  for (const entry of selectCases(only ?? options.caseFilter)) {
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
    const judged = withContextTotals({ base: b, branch: n, truth: t });
    const counts = classify({ ...judged, compare: entry.compare });
    const verdict = judge({ counts, entry: ledger[entry.name], tier, real });
    const bodyProblems = bodyLedger
      ? judgeBody({ name: entry.name, tier, base: b, branch: n, entry: bodyLedger[entry.name] })
      : [];
    forbidden += verdict.forbidden;
    if (!verdict.ok || bodyProblems.length > 0) mismatched += 1;
    for (const problem of [...verdict.problems, ...bodyProblems]) problems.push({ name: entry.name, problem });
    const empty = b.facts?.skipped || (b.ids.length === 0 && n.ids.length === 0 && (t?.ids.length ?? 0) === 0) ? 1 : 0;
    if (empty) empties.push(entry.name);
    const cells = {
      empty,
      base: b.ids.length,
      branch: n.ids.length,
      truth: t ? judged.truth.ids.length : -1,
      ...counts,
      forbidden: verdict.forbidden,
      mismatch: verdict.problems.length + bodyProblems.length,
    };
    rows.push({ name: entry.name, cells: SHOWN.map((column) => cells[column]), counts });
  }
  // A real copy has no "empty on every tier" check to fall back on: if every selected case came back without a row or was
  // skipped (its selector found nothing), nothing was compared, and that is an error, not a clean run.
  if (real && empties.length === rows.length)
    throw new Error("Every selected case is empty or skipped on this copy: nothing was compared.");
  return { rows, forbidden, mismatched, threw, problems, empties };
}

/**
 * The ledger's judgement of one endpoint cell: the Equivalence mode's own `compareRuns` (classify, then `judge` against the
 * ledger's exact and allowed counts for the tier) on the first run of each build and the anchor's truth. Nothing here decides
 * a cell by another rule; a case that has a truth query and no truth is a missing side, which `compareRuns` reports.
 * @param {{ name: string, anchor: Run, candidate: Run, ledger: Record<string, LedgerEntry>, tier: string }} input
 * @returns {import("./endpoint.mjs").Verdict}
 */
export function verdictOf({ name, anchor, candidate, ledger, tier }) {
  const only = (/** @type {Run} */ run) => ({ cases: { [name]: answerOf(run) } });
  const truth = truthOf(anchor);
  const result = compareRuns({
    base: only(anchor),
    branch: only(candidate),
    truth: { cases: truth ? { [name]: truth } : {} },
    ledger,
    tier,
    real: false,
    only: [name],
  });
  // The ledger registers marker_added for this case on this tier: the candidate may say more follows where the anchor does not.
  const registered = (expectedOf(ledger[name])?.[tier]?.marker_added ?? 0) > 0;
  return {
    counts: result.rows[0]?.counts ?? {},
    problems: result.problems.map(({ problem }) => problem),
    ...(registered ? { marker: ledger[name]?.issue ?? "the ledger" } : {}),
  };
}

function printProblems(problems) {
  for (const { name, problem } of problems) {
    // A body problem names a path of the answer (body.mjs): `body:<what> <path>`, printed as it is.
    if (problem.startsWith("body:")) {
      console.log(`  ${name}: body ${problem.slice("body:".length)}`);
      continue;
    }
    const [kind, className, wanted, got] = problem.split(":");
    const detail = kind === "count" ? `${className} expected ${wanted}, observed ${got}` : `${kind} ${className}`;
    console.log(`  ${name}: ${detail}`);
  }
}

/** The synthetic runs hash ids with a constant: nothing in them is private (a real copy keeps a random salt per run). */
const SYNTHETIC_SALT = "0".repeat(64);

/** The `change_revisions.database_id` of every synthetic database: a migration writes it from randomblob, and a cursor binds it. */
const SYNTHETIC_DATABASE_ID = "0".repeat(32);

/**
 * The synthetic data of a tier, made the same way every run, with what the run adds to it fixed (docs/testing.md, "回應主體的比對"):
 * the clock is a logical one that starts at the tier's own beginning (one millisecond per read, so a timestamp is a function of
 * the code that wrote it), the ids come from the tier's seed, the `database_id` that a cursor binds is a constant, and the
 * projects' directory is the one thing left. An answer holds it as ROOT_MARK, but a budget counts it as it is stored, so
 * its length has to be the same everywhere: `root` is one of `fixtureRoot`.
 * @param {string} tier
 * @param {string} baseRoot
 * @param {string} root
 */
async function generateDeterministic(tier, baseRoot, root) {
  pinClock(FIXTURE_NOW, { logical: true });
  const generated = await generateSynthetic(tier, root, baseRoot);
  generated.store.close();
  const db = new DatabaseSync(generated.databasePath);
  try {
    if (Number(db.prepare("UPDATE change_revisions SET database_id = ?").run(SYNTHETIC_DATABASE_ID).changes) !== 1)
      throw new Error("The synthetic database has no single database_id to fix.");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
  return { databasePath: generated.databasePath, root, now: new Date().toISOString() };
}

/**
 * @typedef {{ name: string, tier: string } & ReturnType<typeof digestsToRecord>[number]} RecordedDigest
 */

/**
 * @param {string} tier
 * @param {string} baseRoot
 * @param {RecordedDigest[]} [recorded] with it (`--record-digests`) the digests each expected path has now are added to it
 */
async function runSynthetic(tier, baseRoot, recorded) {
  const { directory: workspace, root } = fixtureRoot("wi-equivalence-");
  chmodSync(workspace, 0o700);
  try {
    const generated = await generateDeterministic(tier, baseRoot, root);
    const { now } = generated;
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
        salt: SYNTHETIC_SALT,
        now,
        quiet: false,
        body: { root: generated.root, samples: recorded !== undefined },
      });
    const base = run("base", baseRoot);
    const branch = run("branch", repositoryRoot);
    const truth = run("truth");
    const bodyLedger = loadBodyLedger({ digests: recorded === undefined });
    const result = compareRuns({
      base,
      branch,
      truth,
      ledger: loadLedger(),
      tier,
      real: false,
      bodyLedger,
    });
    if (recorded)
      for (const [name, entry] of Object.entries(bodyLedger))
        recorded.push(
          ...digestsToRecord({
            tier,
            base: base.cases[name] ?? {},
            branch: branch.cases[name] ?? {},
            entry,
          }).map((digest) => ({ name, tier, ...digest })),
        );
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

/**
 * `--record-digests`: writes into body-differences.json the digest each entry's subtree has now, for the tiers that ran. It
 * only fills `digests` of entries that exist and names an issue; it adds no entry and leaves `tiers`, `issue` and `why` as
 * they are. What it changes is printed (the digest before and after, and the first value of each build under the path), so
 * the person reading the diff of the file sees what moved.
 * @param {RecordedDigest[]} recorded
 */
async function writeRecordedDigests(recorded) {
  const ledger = loadBodyLedger({ digests: false });
  let changed = 0;
  let added = 0;
  let same = 0;
  for (const { name, tier, path, pinned, now, base, branch } of recorded) {
    const entry = ledger[name]?.[path];
    if (!entry) throw new Error(`"${name}", "${path}" is not an entry of ${BODY_LEDGER}: --record-digests adds none.`);
    if (pinned === now) {
      same += 1;
      continue;
    }
    if (pinned === undefined) added += 1;
    else changed += 1;
    console.log(`  ${name} :: ${path} :: ${tier}: ${pinned?.slice(0, 12) ?? "(none)"} -> ${now.slice(0, 12)}`);
    console.log(`      ${entry.issue}; base ${base ?? "(no value)"}`);
    console.log(`      this build ${branch ?? "(no value)"}`);
    entry.digests = Object.fromEntries(
      TIERS.filter((each) => each === tier || entry.digests?.[each] !== undefined).map((each) => [
        each,
        each === tier ? now : /** @type {Record<string, string>} */ (entry.digests)[each],
      ]),
    );
  }
  const file = join(here, BODY_LEDGER);
  const prettier = await import("prettier");
  const text = await prettier.format(JSON.stringify(ledger), {
    ...(await prettier.resolveConfig(file)),
    filepath: file,
  });
  writeFileSync(file, text);
  console.log(`digests: ${added} new, ${changed} changed, ${same} unchanged; written to ${BODY_LEDGER}`);
}

/** @param {string} node a Node executable */
const nodeVersion = (node) => spawnSync(node, ["-p", "process.version"], { encoding: "utf8" }).stdout.trim();

/**
 * The invariant that makes the body comparison stable (docs/testing.md, "回應主體的比對"): a build's answers hold the same
 * bodies whichever of two independently made databases they read and whichever Node reads them, in every column the
 * volatile paths (body.mjs, P) do not mask. A tier is made twice, each in a new temporary directory; each build reads each
 * copy once on each Node. Cost per tier: 2 generations, and 2 × (1 + |nodes|) reads of each of the two builds.
 * @param {string} tier
 * @param {string} baseRoot
 * @returns {Promise<{ problems: string[], cases: number, columns: number, reads: number }>}
 */
async function runDeterminism(tier, baseRoot) {
  const nodes = [process.execPath, ...options.nodes];
  /** @type {Array<{ label: string, role: string, output: ChildOutput }>} */
  const reads = [];
  for (const round of [1, 2]) {
    const { directory: workspace, root } = fixtureRoot("wi-equivalence-");
    chmodSync(workspace, 0o700);
    try {
      const generated = await generateDeterministic(tier, baseRoot, root);
      for (const role of ["base", "branch"]) {
        for (const [index, node] of nodes.entries()) {
          // A read can write (an upgrade, a backfill): each read gets its own copy of the data, as in the ordinary run.
          const directory = join(workspace, `${role}-${index}`);
          mkdirSync(directory);
          const databasePath = join(directory, "database.sqlite");
          checkpointedCopy(generated.databasePath, databasePath);
          const output = runChild(role, {
            buildRoot: role === "base" ? baseRoot : repositoryRoot,
            databasePath,
            outputPath: join(directory, "output.json"),
            salt: SYNTHETIC_SALT,
            now: generated.now,
            quiet: false,
            body: { root: generated.root },
            node,
          });
          reads.push({ label: `database ${round} on Node ${nodeVersion(node)}`, role, output });
        }
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
  const problems = [];
  let cases = 0;
  let columns = 0;
  for (const role of ["base", "branch"]) {
    const [first, ...others] = reads.filter((read) => read.role === role);
    for (const [name, found] of Object.entries(first.output.cases)) {
      if (found.body === undefined) continue;
      if (role === "branch") {
        cases += 1;
        columns += Object.keys(found.body).length;
      }
      for (const other of others) {
        for (const path of differingPaths(found.body, other.output.cases[name]?.body ?? {}))
          problems.push(`${role} ${name}: ${path} differs between ${first.label} and ${other.label}`);
        for (const path of other.output.cases[name]?.bodyShape ?? []) problems.push(`${role} ${name}: shape ${path}`);
      }
    }
  }
  return { problems, cases, columns, reads: reads.length };
}

/**
 * The cases the probe is checked on, together: each reads with SQL on every tier, and between them, over the two builds, they
 * go down every way of reading the probe wraps (`coverageOf`). The probe is one program both builds are measured with, so a way
 * of reading that one build's case walks is walked: 1.7.33 has no read that writes on the S tier (no `run`), the candidate has.
 */
export const PROBE_CASES = ["fileHistory (hot)", "relatedWork", "timeline"];

/** What is wrong with a probe: the components that differ from the independent count, and the ones that are zero. */
const probeProblems = (/** @type {ReturnType<typeof probeOf>} */ probe) => [
  ...probe.differing,
  ...probe.zero.map((name) => `${name} is zero`),
];

/** What is wrong with the probe cases as a set: the ways of reading the probe wraps that none of them walked. */
const coverageProblems = (/** @type {string[]} */ uncovered) =>
  uncovered.map((method) => `${method} is wrapped by the probe and walked by no probe case on either build`);

/** The statement methods the probe of this checkout wraps (the probe both builds are measured with). */
async function wrappedByProbe() {
  const { withReadProbe } = await import("../../dist/query/read-probe.js");
  const db = new DatabaseSync(":memory:");
  try {
    return /** @type {string[]} */ (withReadProbe(db, () => wrappedOf(db.prepare("SELECT 1"))).value);
  } finally {
    db.close();
  }
}

const ENDPOINT_COMPONENT_COLUMNS = COMPONENTS.flatMap((name) => [`${name}_a`, `${name}_h`]);
const ENDPOINT_WORDS = [...STATES, ...REASONS, ...DIRECTIONS, "hit", "empty"];

/** @param {string} path */
function sha256Of(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Seals a database file: its WAL is checkpointed into it, its SHA-256 is taken and it is made read-only. Every use of it
 * is a copy that proves the same hash.
 * @param {string} path
 */
function sealSnapshot(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
  chmodSync(path, 0o444);
  return { path, sha: sha256Of(path) };
}

/**
 * A new copy of a sealed snapshot in a directory of its own, equal to it byte for byte (SHA-256) or an error.
 * @param {{ path: string, sha: string }} seal
 * @param {string} directory
 */
function verifiedCopy(seal, directory) {
  mkdirSync(directory, { recursive: true });
  const target = join(directory, "database.sqlite");
  copyFileSync(seal.path, target);
  chmodSync(target, 0o600);
  if (sha256Of(target) !== seal.sha) throw new Error("A copy of a sealed snapshot is not byte-equal to it.");
  return target;
}

/**
 * What the ruling counts as the data a case reads: equal before and after the upgrade, or the two builds read different data.
 * @param {Record<string, number>} a
 * @param {Record<string, number>} b
 */
function sameData(a, b) {
  return ["projects", "sessions", "knowledge", "pages", "outstanding"].every((name) => a[name] === b[name]);
}

/**
 * One tier of the endpoint mode. The anchor seeds one source, which is sealed after a checkpoint; the candidate upgrades
 * a byte-equal copy of it through its own open and the upgraded file is sealed. Every case then runs on each build in two
 * new processes on two new copies, once each, unwarmed. Before any case, the probe is checked once per build on the probe
 * case: an independent counter's count equals the probe's vector and is not zero, or the tier is red. Cost, for C comparable
 * cells: 4C measuring child processes and 4 for the probe check (4C + 4), the same number of copies of a snapshot, plus 1
 * upgrade child and 1 truth query per case on the anchor side.
 * @param {string} tier
 * @param {string} baseRoot
 */
async function runEndpointTier(tier, baseRoot) {
  const workspace = mkdtempSync(join(tmpdir(), "wi-endpoint-"));
  chmodSync(workspace, 0o700);
  const salt = randomBytes(32).toString("hex");
  let processes = 0;
  try {
    const generated = await generateSynthetic(tier, join(workspace, "source"), baseRoot);
    generated.store.close();
    const now = FIXTURE_NOW;
    const anchorSeal = sealSnapshot(generated.databasePath);
    const common = { salt, now, quiet: false };
    /**
     * One measuring process on a new verified copy of `seal`.
     * @param {"base" | "branch"} role
     * @param {string} buildRoot
     * @param {{ path: string, sha: string }} seal
     * @param {string} name
     * @param {{ endpoint: string, cases: string[], truth?: boolean, prepared?: { path: string, sha: string } }} child
     * @returns {import("./endpoint.mjs").Run & { counted?: { executions: number, rows: number, bytes: number, vmSteps?: number, changes?: number }, walked?: string[] }}
     */
    const spawn = (role, buildRoot, seal, name, child) => {
      processes += 1;
      const databasePath = verifiedCopy(seal, join(workspace, name));
      return runChild(role, {
        ...common,
        buildRoot,
        databasePath,
        outputPath: join(workspace, `${name}.json`),
        ...child,
      });
    };
    // Byte equality is checked before the upgrade: the candidate starts from exactly the anchor's file.
    const upgradePath = verifiedCopy(anchorSeal, join(workspace, "upgrade"));
    processes += 1;
    runChild("branch", {
      ...common,
      buildRoot: repositoryRoot,
      databasePath: upgradePath,
      outputPath: join(workspace, "upgrade.json"),
      endpoint: "upgrade",
      cases: undefined,
    });
    const candidateSeal = sealSnapshot(upgradePath);
    // The probe is checked once per build before any case is measured: the probe cases counted by statement wrappers in
    // processes with no probe, and by the probe in others. Equal and not zero on each build, and every way of reading the
    // probe wraps walked by some case on some build, or the whole tier is red.
    const wrapped = await wrappedByProbe();
    const probes = /** @type {const} */ ([
      ["anchor", "base", baseRoot, anchorSeal],
      ["candidate", "branch", repositoryRoot, candidateSeal],
    ]).map(([side, role, root, seal]) => {
      const parts = PROBE_CASES.map((name, index) => {
        const counted = spawn(role, root, seal, `calibrate-${side}-${index}`, { endpoint: "calibrate", cases: [name] });
        const probed = spawn(role, root, seal, `probe-${side}-${index}`, { endpoint: "measure", cases: [name] });
        for (const directory of [`calibrate-${side}-${index}`, `probe-${side}-${index}`])
          rmSync(join(workspace, directory), { recursive: true, force: true });
        return { counted: counted.counted, vector: probed.vector, walked: counted.walked ?? [] };
      });
      const equal = probeOf({
        counted: sumOf(parts.map((part) => part.counted)),
        vector: sumOf(parts.map((part) => part.vector)),
      });
      return { side, ...equal, walked: parts.flatMap((part) => part.walked) };
    });
    const uncovered = coverageOf({ wrapped, walked: [...new Set(probes.flatMap((probe) => probe.walked))] });
    const coverage = { wrapped, uncovered };
    const names = selectCases(options.caseFilter).map((entry) => entry.name);
    const failures = [
      ...probes
        .filter((probe) => !probe.ok)
        .map((probe) => `the probe on the ${probe.side}: ${probeProblems(probe).join(", ")}`),
      ...(uncovered.length > 0 ? [`the probe cases: ${coverageProblems(uncovered).join(", ")}`] : []),
    ];
    if (failures.length > 0)
      return {
        cells: uncalibratedCells({ cases: names, tier, failures }),
        names,
        tier,
        processes,
        drift: 0,
        probes,
        coverage,
      };
    /**
     * What each build's measuring processes copy and read. A case with a `prepare` gets it done first, in a process of its
     * own on a copy of the build's snapshot: the copy it leaves is sealed again, and the product the read is given is
     * sealed by its SHA-256, so the measuring process only reads cold. A product both builds read is the anchor's.
     * @param {import("./cases.mjs").EquivalenceCase} entry
     * @returns {Partial<Record<"anchor" | "candidate", { seal: { path: string, sha: string }, prepared?: { path: string, sha: string } }>>} a side whose selector found nothing has none: it answers nothing, as an empty answer
     */
    const sourcesOf = (entry) => {
      if (!entry.prepare) return { anchor: { seal: anchorSeal }, candidate: { seal: candidateSeal } };
      /** @type {ReturnType<typeof sourcesOf>} */
      const made = {};
      for (const [side, role, root, seal] of /** @type {const} */ ([
        ["anchor", "base", baseRoot, anchorSeal],
        ["candidate", "branch", repositoryRoot, candidateSeal],
      ])) {
        // A product both builds read is the anchor's: where the anchor found no input there is none to give the candidate.
        if (side === "candidate" && entry.sharedPrepare) {
          if (made.anchor) made.candidate = { seal, prepared: made.anchor.prepared };
          continue;
        }
        processes += 1;
        const directory = join(workspace, `prepare-${side}`);
        rmSync(directory, { recursive: true, force: true });
        const databasePath = verifiedCopy(seal, directory);
        const out = runChild(role, {
          ...common,
          buildRoot: root,
          databasePath,
          outputPath: join(directory, "prepare.json"),
          endpoint: "prepare",
          cases: [entry.name],
        });
        if (out.skipped) continue;
        const productPath = join(directory, "product.json");
        writeFileSync(productPath, JSON.stringify(out.product));
        chmodSync(productPath, 0o444);
        made[side] = { seal: sealSnapshot(databasePath), prepared: { path: productPath, sha: sha256Of(productPath) } };
      }
      return made;
    };
    /** @type {Map<string, import("./endpoint.mjs").Cell>} */
    const cells = new Map();
    const ledger = loadLedger();
    let drift = 0;
    for (const entry of selectCases(options.caseFilter)) {
      const key = `${tier}|${entry.name}`;
      if (isWriteCase(entry.name)) {
        cells.set(key, { state: "pending", reason: "write_path", red: false });
        continue;
      }
      const sources = sourcesOf(entry);
      /** @type {Record<"anchor" | "candidate", Array<Run>>} */
      const runs = { anchor: [], candidate: [] };
      for (const [side, role, root] of /** @type {const} */ ([
        ["anchor", "base", baseRoot],
        ["candidate", "branch", repositoryRoot],
      ])) {
        const source = sources[side];
        // A side with no input is a selector that found nothing: it is judged as the empty answer it is.
        if (source === undefined) {
          runs[side].push({ skipped: true });
          continue;
        }
        for (const attempt of [1, 2]) {
          const name = `${side}-${attempt}`;
          const measured = spawn(role, root, source.seal, name, {
            endpoint: "measure",
            cases: [entry.name],
            truth: side === "anchor" && attempt === 1,
            prepared: source.prepared,
          });
          runs[side].push(measured);
          rmSync(join(workspace, name), { recursive: true, force: true });
          // A selector that finds nothing, or a read that throws, ends the case: the second process would say the same.
          if (attempt === 1 && (measured.skipped || measured.error)) break;
        }
      }
      if (
        runs.anchor[0].totals &&
        runs.candidate[0].totals &&
        !sameData(runs.anchor[0].totals, runs.candidate[0].totals)
      )
        drift += 1;
      // The ledger's judgement of every cell, whatever ended it: a side that has no answer is the empty answer.
      const ended = [runs.anchor[0], runs.candidate[0]].some((run) => run.skipped || run.error);
      const verdict = verdictOf({
        name: entry.name,
        anchor: runs.anchor[0],
        candidate: runs.candidate[0],
        ledger,
        tier,
      });
      const judged = judgeCell({
        anchor: ended ? [runs.anchor[0], runs.anchor[0]] : runs.anchor,
        candidate: ended ? [runs.candidate[0], runs.candidate[0]] : runs.candidate,
        verdict,
      });
      cells.set(key, judged);
    }
    return { cells, names, tier, processes, drift, probes, coverage };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

/**
 * Prints the grid and the work table of one tier.
 * @param {ReturnType<typeof gridOf>} grid
 * @param {string} tier
 */
function printEndpointTier({ rows, tally }, tier) {
  console.log(`\nendpoint tier ${tier}`);
  console.log(
    formatTable({
      columns: ["state", "reason", "direction", "hit"],
      rows: rows.map(({ name, cell }) => ({
        name,
        // The answer of a compared cell holds a row (hit) or none: what a Down is witnessed by.
        cells: [
          cell.state,
          cell.reason,
          cell.direction ?? "none",
          cell.hit === undefined ? "none" : cell.hit ? "hit" : "empty",
        ],
      })),
      allowedNames: CASES.map((entry) => entry.name),
      words: ENDPOINT_WORDS,
    }),
  );
  for (const { name, cell } of rows) {
    if (cell.gap) console.log(`  ${name}: ${cell.gap}`);
    // An Up is listed as the components that went up and by how much, with no ratio and no cause.
    if (cell.delta && risesOf(cell.delta).length > 0)
      console.log(
        `  ${name}: up on ${risesOf(cell.delta)
          .map(([component, rise]) => `${component} +${rise}`)
          .join(", ")}`,
      );
    // The fields the anchor's answer has and the candidate's lacks are listed as a fact. Work that went down on such a cell
    // may be work not done for the fields no longer returned, which the cell says in so many words.
    if (cell.lacks && cell.lacks.length > 0)
      console.log(
        `  ${name}: the candidate's answer lacks ${cell.lacks.length} field(s) of the anchor's${["down", "mixed"].includes(cell.direction ?? "") ? " (its drop in work may come from the fields it no longer returns)" : ""}: ${cell.lacks.join(", ")}`,
      );
    // The appliesTo window tail: a row of the truth that both builds missed is accepted as #612's staged behaviour, per cell.
    if (cell.state === "compared" && (cell.counts?.both_missed ?? 0) > 0)
      console.log(
        `  ${name}: ${cell.counts?.both_missed} row(s) of the independent truth were missed by both builds (accepted as #612's staged behaviour, the ruling of 2026-12-16)`,
      );
    // Two builds that answered different rows: no direction, but what the ledger's classification found is listed.
    if (cell.reason === "answers_differ" && cell.counts)
      console.log(
        `  ${name}: the answers differ, no direction is decided; classification ${Object.entries(cell.counts)
          .filter(([, count]) => count > 0)
          .map(([klass, count]) => `${klass} ${count}`)
          .join(", ")}`,
      );
    if (cell.open?.anchor || cell.open?.candidate)
      console.log(
        `  ${name}: the answer still says more follows on ${[cell.open.anchor ? "the anchor" : "", cell.open.candidate ? "the candidate" : ""].filter(Boolean).join(" and ")}`,
      );
    // Compared although the completeness differs: the ledger registers marker_added for this case on this tier.
    if (cell.scopeBy)
      console.log(
        `  ${name}: compared on the same rows although the completeness differs, because the ledger registers marker_added for this case on this tier (${cell.scopeBy})`,
      );
  }
  // A cell that was measured carries both vectors and both wall clocks; one whose answers differ lists them without a direction.
  const compared = rows.flatMap(({ name, cell }) =>
    cell.anchor && cell.candidate && cell.wallMs
      ? [{ name, anchor: cell.anchor, candidate: cell.candidate, wallMs: cell.wallMs }]
      : [],
  );
  console.log(
    formatTable({
      columns: [...ENDPOINT_COMPONENT_COLUMNS, "wall_a_ms", "wall_h_ms"],
      rows: compared.map(({ name, anchor, candidate, wallMs }) => ({
        name,
        cells: [
          ...COMPONENTS.flatMap((component) => [anchor[component] ?? -1, candidate[component] ?? -1]),
          Math.round(wallMs.anchor),
          Math.round(wallMs.candidate),
        ],
      })),
      allowedNames: CASES.map((entry) => entry.name),
    }),
  );
  return tally;
}

/**
 * @param {string} baseRoot
 * @returns {Promise<boolean>} whether any cell is red or any data moved: the run failed
 */
async function runEndpoint(baseRoot) {
  // The work vector is a function of the data and the code only: ids come from a generator seeded per tier (generateSynthetic;
  // their order shapes the B-trees) and every timestamp from a logical clock, one millisecond per read, so two runs seed the same bytes.
  pinClock(FIXTURE_NOW, { logical: true });
  const grids = [];
  let failed = false;
  let processes = 0;
  for (const tier of options.tiers) {
    const result = await runEndpointTier(tier, baseRoot);
    processes += result.processes;
    const grid = gridOf({ cases: result.names, tiers: [tier], cells: result.cells });
    printEndpointTier(grid, tier);
    for (const probe of result.probes)
      console.log(
        `  probe on the ${probe.side}: ${probe.ok ? "the independent counter equals the probe and none is zero" : `NOT OK (${probeProblems(probe).join(", ")}); the probe is not to be believed`}: independent ${JSON.stringify(probe.counted)}, probe ${JSON.stringify(probe.probe)}`,
      );
    console.log(
      `  probe cases ${PROBE_CASES.join(", ")}: ${result.coverage.uncovered.length === 0 ? `walk every way the probe wraps (${result.coverage.wrapped.join(", ")}), over the two builds` : `NOT OK (${coverageProblems(result.coverage.uncovered).join(", ")})`}`,
    );
    console.log(formatTotals({ ...grid.tally, red: grid.red, dataDrift: result.drift, processes: result.processes }));
    if (grid.red > 0 || result.drift > 0) failed = true;
    grids.push(...grid.rows);
  }
  const { proven, unproven, witnesses } = downsOf({ rows: grids });
  for (const name of proven) console.log(`  proven: ${name} (${witnesses.get(name)?.join(", ")})`);
  for (const name of unproven)
    console.log(
      `  ${name}: a Down that fewer than two tiers witness (a compared cell that went down and whose answer holds a row)${(witnesses.get(name) ?? []).length > 0 ? `: ${witnesses.get(name)?.join(", ")}` : ""}`,
    );
  for (const { need, count } of gapsOf())
    console.log(
      `  evidence to supply, no fixture: ${need} (${count} case${count === 1 ? "" : "s"} of the read-paths baseline)`,
    );
  for (const { reason, count } of excludedOf())
    console.log(`  excluded by the ruling, ledger only: ${reason} (${count} case${count === 1 ? "" : "s"})`);
  console.log(formatTotals({ provenDowns: proven.length, unprovenDowns: unproven.length, processes }));
  return failed;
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

/**
 * A case that returns nothing on every tier proves nothing, so a synthetic run refuses it. This relies on I' (Projection.ids
 * in classify.mjs): ids are rows of the answer, so a read that found nothing is empty, whatever label the case once carried.
 * @param {Map<string, number>} emptyOn on how many tiers each case was empty
 * @param {string[]} tiers
 */
export const emptyOnEvery = (emptyOn, tiers) =>
  [...emptyOn].filter(([, count]) => count === tiers.length).map(([name]) => name);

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
  if (options.endpointMode) {
    // A red cell (a result the ledger does not allow, a probe that is wrong, data that moved) is no gate to switch off: the
    // exit code does not wait for --check.
    if (await runEndpoint(baseRoot)) process.exitCode = 1;
    return;
  }
  if (realCopy !== undefined) {
    const result = await runRealCopy(realCopy, baseRoot);
    // A forbidden class or an error always fails a real-copy run; unlisted classes fail it with --check.
    if (result.forbidden > 0 || result.threw > 0 || (options.checkMode && result.mismatched > 0)) process.exitCode = 1;
    return;
  }
  if (options.determinism) {
    // Each tier's clock starts on the fixed timeline by itself (generateDeterministic), never on today's date.
    const versions = [process.execPath, ...options.nodes].map((node) =>
      spawnSync(node, ["-p", "process.version"], { encoding: "utf8" }).stdout.trim(),
    );
    console.log(`determinism on Node ${versions.join(", ")}`);
    for (const tier of options.tiers) {
      const result = await runDeterminism(tier, baseRoot);
      console.log(
        `tier ${tier}: ${result.cases} read cases, ${result.columns} columns each read, ${result.reads} reads; ${result.problems.length} columns differ`,
      );
      for (const problem of result.problems) console.log(`  ${problem}`);
      if (result.problems.length > 0 || result.cases === 0) failed = true;
    }
    if (failed) process.exitCode = 1;
    return;
  }
  // The synthetic data sits on a fixed timeline (lib/synthetic-scale.mjs, lib/synthetic-window.mjs), so its "now" is
  // fixed on it too, as in the scale bench: each tier's clock starts on it (generateDeterministic), never on today's date.
  /** @type {RecordedDigest[] | undefined} */
  const recorded = options.recordDigests ? [] : undefined;
  let blocked = false;
  for (const tier of options.tiers) {
    const result = await runSynthetic(tier, baseRoot, recorded);
    // A digest nobody has pinned yet, or one that moved, is what recording writes; anything else is not for it to decide.
    const other = result.problems.filter(({ problem }) => !problem.startsWith("body:digest"));
    if (recorded && (other.length > 0 || result.forbidden > 0 || result.threw > 0)) blocked = true;
    if (!recorded && (result.forbidden > 0 || result.mismatched > 0 || result.threw > 0)) failed = true;
    for (const name of result.empties ?? []) emptyOn.set(name, (emptyOn.get(name) ?? 0) + 1);
    console.log(formatTotals({ forbidden: result.forbidden, mismatched: result.mismatched, errors: result.threw }));
  }
  if (recorded) {
    if (blocked) {
      console.log(
        "--record-digests wrote nothing: the problems above are not digests, and recording does not decide them.",
      );
      process.exitCode = 1;
    } else await writeRecordedDigests(recorded);
    return;
  }
  const never = emptyOnEvery(emptyOn, options.tiers);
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
