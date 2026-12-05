#!/usr/bin/env node
// Fails when packages/storage/bench/work-baseline.json or the known violations' ceilings in
// packages/storage/bench/scale-known-violations.json move without a record. A raise needs a new `raised` entry
// { measure, from, to, issue, reason } matching the two values, a baseline case that leaves needs a `retired` entry, a
// measure cannot disappear (lib/work-gates.mjs, unexplainedRaises, unexplainedCeilingRaises), and every pending mark
// of the checked-out baseline must hold now (pendingProblems). `read-paths.bench.mjs --work --update-baseline` and
// `scale-compare.mjs --record-ceilings` write the records; a hand edit cannot pass without them.
//
// Each file is a ledger, and the head is judged against every version since the base: the base's own, and that of every
// commit after it that changes the file (merges that differ from any parent included), a commit without the file
// counting as an empty one. A key's head value is compared with the lowest value it had in any of them, so neither a
// second push, a merge, a removal and re-add nor a retire and revive can make a raise its own base; raised and retired
// entries are append-only, so the head carries every record of its own history, and a record added later repairs a
// raise pushed without one (history is never rewritten). The base must be in the clone: a shallow checkout fails.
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
  const { ledgerProblems, pendingProblems, workClock } = await gates();
  return [
    ...ledgerProblems("baseline", [{ label: "base", file: base }], head),
    ...pendingProblems(head, clock ?? workClock(repositoryRoot)),
  ];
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

/** The problems of each file's head against its every version since `bottom` (lib/work-gates.mjs, ledgerProblems). */
async function checkHistory(repo, bottom) {
  const { ledgerProblems } = await gates();
  const files = [
    { path: BASELINE, kind: "baseline", empty: { cases: {} } },
    { path: CEILINGS, kind: "ceilings", empty: {} },
  ];
  const problems = [];
  let versions = 0;
  for (const { path, kind, empty } of files) {
    const history = [bottom, ...changes(repo, bottom, path)].map((commit) => ({
      label: commit.slice(0, 10),
      file: fileAt(repo, commit, path, empty),
    }));
    versions += history.length;
    for (const problem of ledgerProblems(kind, history, fileAt(repo, "HEAD", path, empty)))
      problems.push(`${path} at HEAD: ${problem}`);
  }
  return { problems, versions };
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
    const bottom = git(
      repo,
      target === undefined ? ["rev-parse", "--verify", `${baseRef}^{commit}`] : ["merge-base", "HEAD", target],
    ).trim();
    const history = await checkHistory(repo, bottom);
    const pending = pendingProblems(fileAt(repo, "HEAD", BASELINE, { cases: {} }), clock);
    problems = [...history.problems, ...pending.map((problem) => `${BASELINE} at HEAD: ${problem}`)];
    against = `${history.versions} version(s) since ${bottom.slice(0, 10)}${target === undefined ? "" : ` (merge base with ${target})`}`;
  }
  for (const problem of problems) console.error(`FAIL ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`Work baseline and ceiling changes all carry a record (${against}).`);
}
