#!/usr/bin/env node
// Fails when packages/storage/bench/work-baseline.json or the known violations' ceilings in
// packages/storage/bench/scale-known-violations.json move without a record. A raise needs a new `raised` entry
// { measure, from, to, issue, reason } matching the two values, a baseline case that leaves needs a `retired` entry, a
// measure cannot disappear (lib/work-gates.mjs, unexplainedRaises, unexplainedCeilingRaises), and every pending mark
// of the checked-out baseline must hold now (pendingProblems). `read-paths.bench.mjs --work --update-baseline` and
// `scale-compare.mjs --record-ceilings` write the records; a hand edit cannot pass without them.
//
// Every commit after the base that changes either file is compared with each of its parents, and a side without the
// file counts as an empty one. So the check needs no baseline at the base: a branch whose merge base predates the files
// (the integration branch against main, its final PR, a stream branched before the gates) checks every change from the
// commit that created them, and neither a second push nor a merge can make an unexplained raise its own base. A raise
// is explained by a record in its own commit or in any later version of the file on the branch, so a record added later
// repairs a raise that was pushed without one (history is never rewritten).
// docs/testing.md, "讀取工作量".
// Usage: node scripts/check-work-baseline.mjs --merge-base-with <git ref> | --base <git ref>
//          [--repo <directory>]
//        node scripts/check-work-baseline.mjs --base-file <path> [--head-file <path>]   (two baseline files)
import { execFileSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(fileURLToPath(import.meta.url), "../..");
const BASELINE = "packages/storage/bench/work-baseline.json";
const CEILINGS = "packages/storage/bench/scale-known-violations.json";

async function gates() {
  return import(pathToFileURL(resolve(repositoryRoot, "packages/storage/bench/lib/work-gates.mjs")).href);
}

/**
 * The problems of baseline `head` against baseline `base`, its pending marks included; an empty list passes. `clock`
 * defaults to this checkout's version.
 */
export async function checkWorkBaseline(base, head, clock) {
  const { pendingProblems, unexplainedRaises, workClock } = await gates();
  return [...unexplainedRaises(base, head), ...pendingProblems(head, clock ?? workClock(repositoryRoot))];
}

function git(repo, args) {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** The file at `commit`, parsed; `empty` where that commit does not have it. */
function fileAt(repo, commit, path, empty) {
  let text;
  try {
    text = git(repo, ["show", `${commit}:${path}`]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/does not exist|exists on disk, but not in/.test(message)) return empty;
    throw new Error(`Could not read ${path} at ${commit}: ${message}`, { cause: error });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} at ${commit} is not JSON`, { cause: error });
  }
}

/** Each commit after `bottom` up to HEAD that changes `path`, merges that differ from any parent included. */
function changes(repo, bottom, path) {
  const listed = git(repo, ["rev-list", "--full-history", "--reverse", `${bottom}..HEAD`, "--", path]);
  return listed.split("\n").filter(Boolean);
}

/** The problems of every change after `bottom`, each against each parent of its commit. */
async function checkHistory(repo, bottom) {
  const { unexplainedCeilingRaises, unexplainedRaises } = await gates();
  const files = [
    { path: BASELINE, empty: { cases: {} }, compare: unexplainedRaises },
    { path: CEILINGS, empty: {}, compare: unexplainedCeilingRaises },
  ];
  const problems = [];
  let checked = 0;
  for (const { path, empty, compare } of files) {
    const versions = changes(repo, bottom, path).map((commit) => ({ commit, file: fileAt(repo, commit, path, empty) }));
    const later = versions.map((version) => version.file);
    for (const { commit, file: head } of versions) {
      const [, ...parents] = git(repo, ["rev-list", "--parents", "-n", "1", commit]).trim().split(" ");
      const short = commit.slice(0, 10);
      for (const parent of parents.length > 0 ? parents : [undefined]) {
        const base = parent === undefined ? empty : fileAt(repo, parent, path, empty);
        if (JSON.stringify(base) === JSON.stringify(head)) continue;
        checked += 1;
        const against = parent === undefined ? "nothing" : parent.slice(0, 10);
        for (const problem of compare(base, head, later))
          problems.push(`${path} at ${short} (against ${against}): ${problem}`);
      }
    }
  }
  return { problems, checked };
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
      "Usage: check-work-baseline.mjs --merge-base-with <git ref> | --base <git ref> [--repo <directory>] | --base-file <path> [--head-file <path>]",
    );
    process.exit(2);
  }
  const { pendingProblems, workClock } = await gates();
  const clock = workClock(repo);
  let problems;
  let against;
  if (baseFile !== undefined) {
    const head = JSON.parse(readFileSync(valueOf("--head-file") ?? resolve(repo, BASELINE), "utf8"));
    problems = await checkWorkBaseline(JSON.parse(readFileSync(baseFile, "utf8")), head, clock);
    against = baseFile;
  } else {
    const bottom = target === undefined ? baseRef : git(repo, ["merge-base", "HEAD", target]).trim();
    const history = await checkHistory(repo, bottom);
    const pending = pendingProblems(fileAt(repo, "HEAD", BASELINE, { cases: {} }), clock);
    problems = [...history.problems, ...pending.map((problem) => `${BASELINE} at HEAD: ${problem}`)];
    against = `${history.checked} change(s) after ${bottom.slice(0, 10)}${target === undefined ? "" : ` (merge base with ${target})`}`;
  }
  for (const problem of problems) console.error(`FAIL ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`Work baseline and ceiling changes all carry a record (${against}).`);
}
