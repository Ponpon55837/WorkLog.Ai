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
const NOT_AN_ASSERTION =
  /TypeError|ReferenceError|SyntaxError|Cannot find|Failed to resolve|is not a function|is not defined/;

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

function verify(entry, baseRoot, workspace) {
  if (entry.kind === "harness") return { base: "harness", branch: "harness", verdict: "harness (reviewer decides)" };
  if (entry.kind !== "test")
    return { base: "-", branch: "-", verdict: "NOT PROVEN: only kind test and harness are run here" };
  const copied = [entry.file, ...supportFiles(entry.file, baseRoot)];
  for (const path of copied) {
    mkdirSync(dirname(join(baseRoot, path)), { recursive: true });
    copyFileSync(join(root, path), join(baseRoot, path));
  }
  let base;
  try {
    base = runVitest(baseRoot, entry.file, entry.name, workspace);
  } finally {
    for (const path of copied) rmSync(join(baseRoot, path), { force: true });
  }
  const baseLabel =
    base.status === "failed" ? (base.assertion ? "fails (assertion)" : "fails (NOT an assertion)") : base.status;
  if (!(base.status === "failed" && base.assertion))
    return {
      base: baseLabel,
      branch: "-",
      verdict: `NOT PROVEN: base ${baseLabel}${base.detail ? ` - ${base.detail}` : ""}`,
    };
  if (baseOnly) return { base: baseLabel, branch: "-", verdict: "fails on base by assertion", detail: base.detail };
  const branch = runVitest(root, entry.file, entry.name, workspace);
  return {
    base: baseLabel,
    branch: branch.status,
    verdict: branch.status === "passed" ? "proven" : "fails on base; not fixed on the branch yet",
    detail: base.detail,
  };
}

const manifest = JSON.parse(readFileSync(join(root, "tests", "redesign", "issue-repros.json"), "utf8"));
const entries = manifest.filter((entry) => phase === undefined || entry.phase === phase);
const baseRoot = prepareBase({ log: (message) => console.error(message) });
const workspace = mkdtempSync(join(tmpdir(), "wi-repros-"));
let failed = false;
try {
  console.log(["issue", "kind", "base", "branch", "verdict"].join("  |  "));
  for (const entry of entries) {
    const result = verify(entry, baseRoot, workspace);
    console.log([`#${entry.issue}`, entry.kind, result.base, result.branch, result.verdict].join("  |  "));
    if (result.detail) console.log(`      base: ${result.detail}`);
    const accepted =
      result.verdict === "proven" ||
      result.verdict.startsWith("harness") ||
      (baseOnly && result.verdict.startsWith("fails on base by"));
    if (!accepted) failed = true;
  }
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
if (failed) process.exitCode = 1;
