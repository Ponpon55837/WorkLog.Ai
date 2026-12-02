import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import console from "node:console";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { classify, judge } from "./classify.mjs";
import { CASES } from "./cases.mjs";
import { prepareBase, repositoryRoot } from "./prepare-base.mjs";
import { formatTable, formatTotals } from "./printer.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name) => args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const tiers = (option("tier") ?? "S,M").split(",").filter(Boolean);
const caseFilter = option("cases")?.split("|").filter(Boolean);
const revealCase = args.includes("--reveal") ? args[args.indexOf("--reveal") + 1] : undefined;
const checkMode = args.includes("--check");
const SHOWN = [
  "base",
  "branch",
  "truth",
  "equal",
  "old_dropped",
  "old_duplicated",
  "tie_reorder",
  "marker_added",
  "both_missed",
  "both_duplicated",
  "forbidden",
  "mismatch",
];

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

function runChild(role, { buildRoot, databasePath, outputPath, salt, quiet }) {
  const childArguments = [join(here, "child.mjs"), `--role=${role}`, `--db=${databasePath}`, `--out=${outputPath}`];
  if (buildRoot) childArguments.push(`--build=${buildRoot}`);
  if (caseFilter) childArguments.push(`--cases=${caseFilter.join("|")}`);
  const result = spawnSync(process.execPath, childArguments, {
    env: { ...process.env, WI_EQ_SALT: salt, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
    stdio: ["ignore", "ignore", quiet ? "ignore" : "inherit"],
  });
  if (result.status !== 0) throw new Error(`The ${role} child failed${quiet ? "" : "; see its output above"}.`);
  return JSON.parse(readFileSync(outputPath, "utf8"));
}

export function compareRuns({ base, branch, truth, ledger, tier, real }) {
  const rows = [];
  let forbidden = 0;
  let mismatched = 0;
  let threw = 0;
  const problems = [];
  for (const entry of CASES) {
    if (caseFilter && !caseFilter.includes(entry.name)) continue;
    const b = base.cases[entry.name];
    const n = branch.cases[entry.name];
    const t = truth?.cases[entry.name];
    if (!b || !n) continue;
    if (b.facts?.threw || n.facts?.threw || t?.facts?.threw) threw += 1;
    const counts = classify({ base: b, branch: n, truth: t, compare: entry.compare });
    const verdict = judge({ counts, entry: ledger[entry.name], tier, real });
    forbidden += verdict.forbidden;
    if (!verdict.ok) mismatched += 1;
    for (const problem of verdict.problems) problems.push({ name: entry.name, problem });
    const cells = {
      base: b.ids.length,
      branch: n.ids.length,
      truth: t ? t.ids.length : -1,
      ...counts,
      forbidden: verdict.forbidden,
      mismatch: verdict.problems.length,
    };
    rows.push({ name: entry.name, cells: SHOWN.map((column) => cells[column]) });
  }
  return { rows, forbidden, mismatched, threw, problems };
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
    if (revealCase) {
      for (const [label, side] of [
        ["base", base],
        ["branch", branch],
        ["truth", truth],
      ]) {
        const found = side.cases[revealCase];
        if (found)
          console.log(`  ${revealCase} ${label}: ${found.ids.length} hashed ids, facts ${JSON.stringify(found.facts)}`);
      }
    }
    return result;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

export async function main() {
  const baseRoot = prepareBase({ log: (message) => console.error(message) });
  let failed = false;
  for (const tier of tiers) {
    if (!["W", "S", "M"].includes(tier)) throw new Error("--tier takes W, S and M, comma separated.");
    const result = await runSynthetic(tier, baseRoot);
    if (result.forbidden > 0 || result.mismatched > 0 || result.threw > 0) failed = true;
    console.log(formatTotals({ forbidden: result.forbidden, mismatched: result.mismatched, errors: result.threw }));
  }
  if (failed && checkMode) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
