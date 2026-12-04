#!/usr/bin/env node
// Fails when packages/storage/bench/work-baseline.json moves against its base without a record: each raise needs a new
// `raised` entry { measure, from, to, issue, reason } matching the two values, a case that leaves needs a `retired`
// entry, a measure cannot disappear, and a pending mark needs a reason, an issue and a deadline that has not passed
// (lib/work-gates.mjs, unexplainedRaises). `read-paths.bench.mjs --work --update-baseline` writes the records; a hand
// edit cannot pass without them. The base is the baseline at the merge base with the target branch, so a second push
// cannot make the first one's unexplained raise its own base. docs/testing.md, "讀取工作量".
// Usage: node scripts/check-work-baseline.mjs --merge-base-with <git ref> | --base <git ref> | --base-file <path>
//          [--head-file <path>] [--repo <directory>]
import { execFileSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(fileURLToPath(import.meta.url), "../..");
const BASELINE = "packages/storage/bench/work-baseline.json";

async function gates() {
  return import(pathToFileURL(resolve(repositoryRoot, "packages/storage/bench/lib/work-gates.mjs")).href);
}

/** The problems of `head` against `base`; an empty list passes. `clock` defaults to this checkout's version and today. */
export async function checkWorkBaseline(base, head, clock) {
  const { unexplainedRaises, workClock } = await gates();
  return unexplainedRaises(base, head, clock ?? workClock(repositoryRoot));
}

function git(repo, args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" });
}

function baseFromGit(repo, ref) {
  try {
    return JSON.parse(git(repo, ["show", `${ref}:${BASELINE}`]));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A base without the file has nothing to raise from; any other failure (an unknown ref) must not pass silently.
    if (/does not exist|exists on disk, but not in/.test(message)) return { cases: {} };
    throw new Error(`Could not read ${BASELINE} at ${ref}: ${message}`, { cause: error });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const valueOf = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const repo = resolve(valueOf("--repo") ?? repositoryRoot);
  const target = valueOf("--merge-base-with");
  const baseRef = valueOf("--base");
  const baseFile = valueOf("--base-file");
  if ([target, baseRef, baseFile].filter((value) => value !== undefined).length !== 1) {
    console.error(
      "Usage: check-work-baseline.mjs --merge-base-with <git ref> | --base <git ref> | --base-file <path> [--head-file <path>] [--repo <directory>]",
    );
    process.exit(2);
  }
  const ref = target === undefined ? baseRef : git(repo, ["merge-base", "HEAD", target]).trim();
  const base = baseFile ? JSON.parse(readFileSync(baseFile, "utf8")) : baseFromGit(repo, ref);
  const head = JSON.parse(readFileSync(valueOf("--head-file") ?? resolve(repo, BASELINE), "utf8"));
  const { workClock } = await gates();
  const problems = await checkWorkBaseline(base, head, workClock(repo));
  for (const problem of problems) console.error(`FAIL ${problem}`);
  const against = target === undefined ? (baseRef ?? baseFile) : `${ref} (merge base with ${target})`;
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`Work baseline changes all carry a record (against ${against}).`);
}
