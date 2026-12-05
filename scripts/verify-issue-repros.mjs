import { spawnSync } from "node:child_process";
import console from "node:console";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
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

/**
 * Files a test or its config imports, or a config names with `new URL(...)` (its setup files), from tests/helpers or
 * tests/fixtures that the base ref does not have are copied along with it.
 */
function supportFiles(files, baseRoot) {
  return files.flatMap((file) => {
    const source = readFileSync(join(root, file), "utf8");
    const found = [...source.matchAll(/(?:from |new URL\()"(\.[^"]*\/(?:helpers|fixtures)\/[^"]+)"/g)].map(
      (match) => match[1],
    );
    return found
      .map((specifier) => join(dirname(file), specifier).replace(/\.js$/, ".ts"))
      .filter((path) => existsSync(join(root, path)) && !existsSync(join(baseRoot, path)));
  });
}

const ROOT_CONFIG = "vitest.config.ts";
const STORAGE_CONFIG = "packages/storage/vitest.config.ts";

/**
 * Maps each test file to the vitest config of the project that runs it in `pnpm test`: vitest lists the files each
 * project config includes, and a file no project includes falls to the root config, as the packages whose `test`
 * script passes no `--config` run it.
 */
function testProjects() {
  const configs = spawnSync("git", ["ls-files", `*/${ROOT_CONFIG}`], { cwd: root, encoding: "utf8" })
    .stdout.split("\n")
    .filter(Boolean);
  const owners = new Map();
  for (const config of configs) {
    const listed = spawnSync(
      "pnpm",
      ["exec", "vitest", "list", "--filesOnly", "--json", "--root", ".", "--config", config],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    if (listed.status !== 0) throw new Error(`vitest could not list the files of ${config}:\n${listed.stderr}`);
    for (const { file } of JSON.parse(listed.stdout)) {
      const path = relative(root, file);
      owners.set(path, [...(owners.get(path) ?? []), config]);
    }
  }
  return (file) => {
    const found = owners.get(file) ?? [ROOT_CONFIG];
    if (found.length > 1) throw new Error(`${file} is included by more than one vitest project: ${found.join(", ")}`);
    return found[0];
  };
}

/**
 * Runs one named test under its project's config. On the base the branch's copy of that config is placed beside the
 * base's own, so both builds run the test with the same plugins, environment, setup files and aliases; only the
 * product sources differ.
 */
function runVitest(directory, file, name, workspace, config) {
  const outputFile = join(workspace, "result.json");
  rmSync(outputFile, { force: true });
  const runConfig = directory === root ? config : join(dirname(config), "vitest.repro.config.ts");
  if (runConfig !== config) copyFileSync(join(root, config), join(directory, runConfig));
  try {
    spawnSync(
      "pnpm",
      [
        "exec",
        "vitest",
        "run",
        "--root",
        ".",
        "--config",
        runConfig,
        file,
        "-t",
        escapeRegExp(name),
        "--reporter=json",
        `--outputFile=${outputFile}`,
      ],
      {
        cwd: directory,
        encoding: "utf8",
        env: { ...process.env, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
      },
    );
  } finally {
    if (runConfig !== config) rmSync(join(directory, runConfig), { force: true });
  }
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

function verify(entry, baseRoot, workspace, projectOf) {
  if (entry.kind === "harness") return { base: "harness", branch: "harness", verdict: "harness (reviewer decides)" };
  if (entry.kind !== "test" && entry.kind !== "e2e")
    return { base: "-", branch: "-", verdict: "NOT PROVEN: unknown kind" };
  const config = entry.kind === "test" ? projectOf(entry.file) : undefined;
  const run = (directory) =>
    config
      ? runVitest(directory, entry.file, entry.name, workspace, config)
      : runPlaywright(directory, entry.file, entry.name);
  const open = entry.status === "open";
  // A branch-only entry reproduces a problem in a contract the base does not have, so there is nothing to run there: the
  // branch fails by assertion while the entry is open and passes once it is fixed.
  if (entry.branchOnly) {
    if (baseOnly) return { base: "-", branch: "-", verdict: "branch only (no base contract)" };
    const branch = run(root);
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
  // Browser reproductions run from this checkout against the base build (WI_REPRO_BUILD_ROOT); only vitest files are
  // copied, and only into paths the base does not have, so removing them afterwards leaves the base as it was.
  if (config && existsSync(join(baseRoot, entry.file)))
    return { base: "-", branch: "-", verdict: "NOT PROVEN: the base has its own file at this path; use a new file" };
  const copied = config ? [entry.file, ...supportFiles([entry.file, config], baseRoot)] : [];
  for (const path of copied) {
    mkdirSync(dirname(join(baseRoot, path)), { recursive: true });
    copyFileSync(join(root, path), join(baseRoot, path));
  }
  let base;
  try {
    base = run(baseRoot);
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
    const branch = run(root);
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
  const branch = run(root);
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
const projectOf = testProjects();
// The storage-only base build serves the storage project; any other project or a browser reproduction needs the whole
// workspace installed and built.
const baseRoot = prepareBase({
  log: (message) => console.error(message),
  full: entries.some(
    (entry) => entry.kind === "e2e" || (entry.kind === "test" && projectOf(entry.file) !== STORAGE_CONFIG),
  ),
});
const workspace = mkdtempSync(join(tmpdir(), "wi-repros-"));
let failed = false;
try {
  console.log(["issue", "kind", "base", "branch", "verdict"].join("  |  "));
  for (const entry of entries) {
    const result = verify(entry, baseRoot, workspace, projectOf);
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
