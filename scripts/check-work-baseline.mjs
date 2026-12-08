#!/usr/bin/env node
// Fails when a record file moves without a record: packages/storage/bench/work-baseline.json (test:work), the known
// violations' ceilings in packages/storage/bench/scale-known-violations.json (the scale bench) and
// packages/storage/bench/read-budget-known-growth.json (read-budgets.test.ts). The rule is lib/work-gates.mjs,
// ledgerProblems:
//
// - The head must be well formed as its readers take it (recordFileProblems, the function readBaseline and
//   readKnownViolations refuse a file with): every value and every record's from and to a non-negative integer, so a
//   quoted number cannot widen a band through string concatenation; one entry per case and gate, with an issue and a
//   note; a ceiling records only the measures its gate compares. These rules bind the head only.
// - Each file is a ledger, and the head is judged against every version since the base: the base's own, and that of
//   every commit that descends from the base and changes the file (merges that differ from any parent included), a
//   commit without the file counting as an empty one. An older version passed the rules of its day, so a stricter rule
//   added since does not leave it out: its values and records are read one by one as counts (nothing converted), and
//   only a version that is not JSON is left out (the count is printed). A base that is not JSON fails: nothing says
//   what the change started from (red team gates round 6, H1); on main revert the commit that broke it. The base's
//   records are read raw (item and measure, from, to), not by today's rules (round 8, M1).
// - A key's head value is compared with the lowest value it had in any of those versions, and a value above that
//   lowest one's band needs `raised` records { measure, from, to, issue, reason } the base did not have, carrying it
//   there step by step; so within one push neither a second commit, a merge, a removal and re-add nor a retire and revive can make a
//   raise its own base (several pushes to main are judged one after the other: docs/testing.md). A failure names the record that would carry it. `from` bounds a record's start from above (a
//   record cannot claim a smaller raise than the value made), not from below.
// - What is guaranteed is the target branch's value: every value above its band at the base carries a record. Only
//   descendants of the base count, so a pull request's merge, that merge pushed to main, and a branch after it merges
//   its target see the target's value, not a lower one the branch reached on the way; a branch's own push check sees
//   those too, but a branch that lowers a value and raises it back is guaranteed nothing more (red team gates round 6,
//   M1).
// - Records added since the base, and every `retired` entry, are append-only, so the head carries every record of its
//   own history and a record added later repairs a raise pushed without one (history is never rewritten); a record
//   may only be corrected by narrowing it (the same measure and to, a higher from). A record the base already had
//   explains nothing and may go; records of one step are counted, so a second one with its own reason is new. A baseline case that leaves needs a `retired` entry, a measure
//   cannot disappear, and every pending mark of the checked-out baseline must hold now (pendingProblems).
//
// `read-paths.bench.mjs --work --update-baseline` and `scale-compare.mjs --record-ceilings` write the records. The base
// must be in the clone: a shallow checkout fails. What only review guards (the tolerances, the gates' measures, the
// test:work arguments): docs/testing.md, "讀取工作量".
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
const GROWTH = "packages/storage/bench/read-budget-known-growth.json";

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

/** The file at `commit`, parsed; `empty` where that commit does not have it, undefined where it is not JSON. */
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
  } catch {
    return undefined;
  }
}

/**
 * Each commit that descends from `bottom` and leads to HEAD and changes `path`, merges that differ from any parent
 * included.
 */
function changes(repo, bottom, path) {
  const listed = git(repo, [
    "rev-list",
    "--full-history",
    "--ancestry-path",
    "--reverse",
    `${bottom}..HEAD`,
    "--",
    path,
  ]);
  return listed.split("\n").filter(Boolean);
}

/** The problems of each file's head against its every version since `bottom` (lib/work-gates.mjs, ledgerProblems). */
async function checkHistory(repo, bottom) {
  const { ledgerProblems } = await gates();
  const files = [
    { path: BASELINE, kind: "baseline", empty: { cases: {} } },
    { path: CEILINGS, kind: "ceilings", empty: {} },
    { path: GROWTH, kind: "ceilings", empty: {} },
  ];
  const problems = [];
  let versions = 0;
  let leftOut = 0;
  for (const { path, kind, empty } of files) {
    const history = [bottom, ...changes(repo, bottom, path)].map((commit) => ({
      label: commit.slice(0, 10),
      file: fileAt(repo, commit, path, empty),
    }));
    versions += history.length;
    leftOut += history.slice(1).filter((version) => version.file === undefined).length;
    const head = fileAt(repo, "HEAD", path, empty);
    for (const problem of head === undefined ? ["not JSON"] : ledgerProblems(kind, history, head))
      problems.push(`${path} at HEAD: ${problem}`);
  }
  return { problems, versions, leftOut };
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
    const pending = pendingProblems(fileAt(repo, "HEAD", BASELINE, { cases: {} }) ?? { cases: {} }, clock);
    problems = [...history.problems, ...pending.map((problem) => `${BASELINE} at HEAD: ${problem}`)];
    against = `${history.versions - history.leftOut} version(s) judged since ${bottom.slice(0, 10)}${target === undefined ? "" : ` (merge base with ${target})`}, ${history.leftOut} left out as not JSON`;
  }
  for (const problem of problems) console.error(`FAIL ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`Work baseline and ceiling changes all carry a record (${against}).`);
}
