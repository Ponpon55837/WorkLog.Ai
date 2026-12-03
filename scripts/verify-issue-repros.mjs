import { spawnSync } from "node:child_process";
import console from "node:console";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { prepareBase } from "../packages/storage/bench/equivalence/prepare-base.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const phaseIndex = args.indexOf("--phase");
const phase = phaseIndex >= 0 ? Number(args[phaseIndex + 1]) : undefined;
const baseOnly = args.includes("--base-only");
const phaseEndIndex = args.indexOf("--phase-end");
const phaseEnd = phaseEndIndex >= 0 ? Number(args[phaseEndIndex + 1]) : undefined;
const NOT_AN_ASSERTION =
  /TypeError|ReferenceError|SyntaxError|Cannot find|Failed to resolve|is not a function|is not defined/;

// eslint-disable-next-line no-control-regex -- Playwright colours its error messages
const ANSI = /\u001b\[[0-9;]*m/g;
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Files a test imports from tests/helpers or tests/fixtures that the base ref does not have are copied along with it. */
function supportFiles(file, baseRoot) {
  const source = readFileSync(join(root, file), "utf8");
  const found = [...source.matchAll(/from "(\.[^"]*\/(?:helpers|fixtures)\/[^"]+)"/g)].map((match) => match[1]);
  return found
    .map((specifier) => join(dirname(file), specifier).replace(/\.js$/, ".ts"))
    .filter((path) => existsSync(join(root, path)) && !existsSync(join(baseRoot, path)));
}

function runVitest(directory, file, name, workspace) {
  const outputFile = join(workspace, "result.json");
  rmSync(outputFile, { force: true });
  spawnSync(
    "pnpm",
    ["exec", "vitest", "run", file, "-t", escapeRegExp(name), "--reporter=json", `--outputFile=${outputFile}`],
    {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
    },
  );
  if (!existsSync(outputFile)) return { status: "error", assertion: false, detail: "no result" };
  const report = JSON.parse(readFileSync(outputFile, "utf8"));
  const tests = report.testResults.flatMap((suite) => suite.assertionResults);
  const found = tests.find((test) => test.fullName.includes(name) || test.title === name);
  if (!found) return { status: "error", assertion: false, detail: "the named test did not run" };
  const message = (found.failureMessages ?? [])[0] ?? "";
  return {
    status: found.status,
    assertion:
      found.status === "failed" && /^AssertionError/.test(message) && !NOT_AN_ASSERTION.test(message.split("\n")[0]),
    detail: message.split("\n")[0].slice(0, 160),
  };
}

function runPlaywright(directory, file, name) {
  const result = spawnSync(
    "pnpm",
    [
      "exec",
      "playwright",
      "test",
      "-c",
      "tests/redesign/playwright.config.ts",
      file,
      "-g",
      escapeRegExp(name),
      "--reporter=json",
    ],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        NODE_OPTIONS: "--disable-warning=ExperimentalWarning",
        ...(directory === root ? {} : { WI_REPRO_BUILD_ROOT: directory }),
      },
    },
  );
  let report;
  try {
    report = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
  } catch {
    return { status: "error", assertion: false, detail: "no result" };
  }
  const specs = [];
  const walk = (suite) => {
    specs.push(...(suite.specs ?? []));
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  const test = specs.flatMap((spec) => spec.tests ?? [])[0];
  const outcome = test?.results?.[test.results.length - 1];
  if (!outcome) return { status: "error", assertion: false, detail: "the named test did not run" };
  const status = outcome.status === "passed" ? "passed" : "failed";
  const message = (outcome.error?.message ?? "").replace(ANSI, "");
  return {
    status,
    assertion:
      status === "failed" && /^Error: expect\(/.test(message) && !/Test timeout|browserType\.launch/.test(message),
    detail: message.split("\n")[0].slice(0, 160),
  };
}

function runner(entry) {
  return entry.kind === "e2e" ? (directory, file, name) => runPlaywright(directory, file, name) : runVitest;
}

function verify(entry, baseRoot, workspace) {
  if (entry.kind === "harness") return { base: "harness", branch: "harness", verdict: "harness (reviewer decides)" };
  if (entry.kind !== "test" && entry.kind !== "e2e")
    return { base: "-", branch: "-", verdict: "NOT PROVEN: unknown kind" };
  const run = runner(entry);
  const open = entry.status === "open";
  // A branch-only entry reproduces a problem in a contract the base does not have, so there is nothing to run there: the
  // branch fails by assertion while the entry is open and passes once it is fixed.
  if (entry.branchOnly) {
    if (baseOnly) return { base: "-", branch: "-", verdict: "branch only (no base contract)" };
    const branch = run(root, entry.file, entry.name, workspace);
    if (open)
      return {
        base: "-",
        branch: branch.status,
        verdict:
          branch.status === "failed" && branch.assertion
            ? "open branch-only (fails on the branch by assertion)"
            : "NOT OPEN: the branch no longer fails by assertion; flip the entry",
        detail: branch.detail,
        detailFrom: "branch",
      };
    return {
      base: "-",
      branch: branch.status,
      verdict: branch.status === "passed" ? "proven (branch only)" : "branch-only problem not fixed",
    };
  }
  // Browser reproductions run from this checkout against the base build (WI_REPRO_BUILD_ROOT); only vitest files are copied.
  const copied = entry.kind === "e2e" ? [] : [entry.file, ...supportFiles(entry.file, baseRoot)];
  for (const path of copied) {
    mkdirSync(dirname(join(baseRoot, path)), { recursive: true });
    copyFileSync(join(root, path), join(baseRoot, path));
  }
  let base;
  try {
    base = run(baseRoot, entry.file, entry.name, workspace);
  } finally {
    for (const path of copied) rmSync(join(baseRoot, path), { force: true });
  }
  const baseLabel =
    base.status === "failed" ? (base.assertion ? "fails (assertion)" : "fails (NOT an assertion)") : base.status;
  // A regression entry reproduces a problem the branch introduced: the base must pass, and the branch fails while the
  // entry is open and passes once it is fixed.
  if (entry.regression) {
    if (base.status !== "passed")
      return { base: baseLabel, branch: "-", verdict: `NOT PROVEN: a regression must pass on base, base ${baseLabel}` };
    if (baseOnly) return { base: baseLabel, branch: "-", verdict: "passes on base (regression)" };
    const branch = run(root, entry.file, entry.name, workspace);
    if (open)
      return {
        base: baseLabel,
        branch: branch.status,
        verdict:
          branch.status === "failed" && branch.assertion
            ? "open regression (fails on the branch by assertion)"
            : "NOT OPEN: the branch no longer fails by assertion; flip the entry",
        detail: branch.detail,
        detailFrom: "branch",
      };
    return {
      base: baseLabel,
      branch: branch.status,
      verdict: branch.status === "passed" ? "proven (regression fixed)" : "regression not fixed on the branch",
    };
  }
  if (!(base.status === "failed" && base.assertion))
    return {
      base: baseLabel,
      branch: "-",
      verdict: `NOT PROVEN: base ${baseLabel}${base.detail ? ` - ${base.detail}` : ""}`,
    };
  if (baseOnly) return { base: baseLabel, branch: "-", verdict: "fails on base by assertion", detail: base.detail };
  const branch = run(root, entry.file, entry.name, workspace);
  // An open entry is a reproduction of a problem not fixed yet: it must fail by assertion on both builds.
  if (open)
    return {
      base: baseLabel,
      branch: branch.status,
      verdict:
        branch.status === "failed" && branch.assertion
          ? "open (fails on both by assertion)"
          : "NOT OPEN: the branch no longer fails by assertion; flip the entry",
      detail: base.detail,
    };
  return {
    base: baseLabel,
    branch: branch.status,
    verdict: branch.status === "passed" ? "proven" : "fails on base; not fixed on the branch yet",
    detail: base.detail,
  };
}

const manifest = JSON.parse(readFileSync(join(root, "tests", "redesign", "issue-repros.json"), "utf8"));
const entries = manifest.filter((entry) => phase === undefined || entry.phase === phase);
const openEntries = manifest.filter(
  (entry) => entry.status === "open" && (phaseEnd === undefined || entry.phase <= phaseEnd),
);
if (phaseEnd !== undefined && openEntries.length > 0) {
  for (const entry of openEntries) console.log(`#${entry.issue}: still open`);
  console.error(`Phase ${phaseEnd} cannot end: ${openEntries.length} reproductions are still open.`);
  process.exit(1);
}
const baseRoot = prepareBase({
  log: (message) => console.error(message),
  full: entries.some((entry) => entry.kind === "e2e"),
});
const workspace = mkdtempSync(join(tmpdir(), "wi-repros-"));
let failed = false;
try {
  console.log(["issue", "kind", "base", "branch", "verdict"].join("  |  "));
  for (const entry of entries) {
    const result = verify(entry, baseRoot, workspace);
    console.log([`#${entry.issue}`, entry.kind, result.base, result.branch, result.verdict].join("  |  "));
    if (result.detail) console.log(`      ${result.detailFrom ?? "base"}: ${result.detail}`);
    const accepted =
      result.verdict.startsWith("proven") ||
      result.verdict.startsWith("harness") ||
      result.verdict.startsWith("open (") ||
      result.verdict.startsWith("open regression") ||
      result.verdict.startsWith("open branch-only") ||
      (baseOnly && result.verdict.startsWith("branch only")) ||
      (baseOnly && result.verdict === "passes on base (regression)") ||
      (baseOnly && result.verdict.startsWith("fails on base by"));
    if (!accepted) failed = true;
  }
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
if (failed) process.exitCode = 1;
