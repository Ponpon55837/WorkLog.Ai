#!/usr/bin/env node
// R2 and R3 of the work ledgers (docs/testing.md, "讀取工作量"): packages/storage/bench/work-baseline.json (test:work),
// scale-known-violations.json (the scale bench) and read-budget-known-growth.json (read-budgets.test.ts). Each file is
// a table of sequences, each an ordered, append-only log of events (lib/ledger.mjs); the head is held to the rules
// below, and R1, the measured value against B, is the bench's own step.
//
// - R3, the shape (lib/work-gates.mjs, LEDGER_FILES): the head is valid JSON with the right table, every log is a
//   non-empty list of distinct events, every measure that has a band has one, and every event that no ancestor holds is
//   valid(s, e) (counts for counts, bands for `(tolerance)`, hashes for `result` and `(fixture)`, an issue and a reason
//   each); the same predicate decides what B and R2b take into account, so a refused event is inert in the history too. So a copy of an old event
//   cannot authorize its value again. An event an ancestor already holds is not judged again: a malformed one that got
//   into the history stays there, inert (it sets no value), until a new event corrects it. One pass, O(events).
// - R2a, no event is lost: for every ancestor version A of HEAD (`git rev-list --full-history`) and every sequence s,
//   the events of log_A(s) are among log_HEAD(s)'s (equal as canonical JSON, a repeat counted once): a hash set per
//   version, O(|A|).
// - R2b, the value is decided: in every sequence and for every measure, the events that no later event was written
//   knowing (the maximal ones, by the order the versions share) hold the value B holds. K(e), what was known when e was
//   written, is the intersection of the events listed before e over every version that holds e: one pass per version
//   with a growing bit set, O(D x S x ceil(n/64)) for D distinct versions of S sequences. Two branches that moved one
//   measure to different values leave two such events, whatever order a merge puts them in; the merge is red until one
//   more event states the value (`--update-baseline` and `--record-ceilings` write it).
//   No base is chosen, so no commit, merge, squash or push shape picks one: a value that differs from an ancestor's is
//   the last event of its log, and that event is one no ancestor had (docs/testing.md has the proof and what it does not
//   cover).
// - The format before the ledger (`raised` and `lowered` records) is ignored for the ancestors of the epoch commit
//   LEDGER_EPOCH, the one that migrated the three files. An older-format version that is not one of them (a branch that
//   forked before the migration and merged after it, a squash that dropped the epoch) is converted: every record's
//   reason must be an event of the head's log, or the branch's records would be dropped by taking the line's file.
// - A shallow clone fails: the ancestors are not there to judge. CI fetches the full history.
// - Every pending mark of the checked-out baseline must hold now (pendingProblems).
//
// `read-paths.bench.mjs --work --update-baseline` and `scale-compare.mjs --record-ceilings` append the events.
// Usage: node scripts/check-work-baseline.mjs [--repo <directory>]
import console from "node:console";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMainModule } from "./main-module.mjs";

const repositoryRoot = resolve(fileURLToPath(import.meta.url), "../..");

/**
 * The commit that moved the three ledger files into the ledger format (fa0737f5's child, #659 ledger card step 2). The
 * ancestors of this commit, and only they, are exempt in the format before the ledger: a commit that merely looks like
 * a migration (its parents hold no ledger) is not (red team ledger-impl, I-M2, E3).
 */
export const LEDGER_EPOCH = "c34e4e9fe5c76aa709886169c2ca00b0349968b1";

/**
 * @typedef {typeof import("../packages/storage/bench/lib/work-gates.mjs") & typeof import("../packages/storage/bench/lib/ledger.mjs") & typeof import("../packages/storage/bench/lib/ledger-history.mjs")} Library
 * @returns {Promise<Library>}
 */
async function library() {
  const bench = resolve(repositoryRoot, "packages/storage/bench/lib");
  return {
    ...(await import(pathToFileURL(resolve(bench, "work-gates.mjs")).href)),
    ...(await import(pathToFileURL(resolve(bench, "ledger.mjs")).href)),
    ...(await import(pathToFileURL(resolve(bench, "ledger-history.mjs")).href)),
  };
}

/**
 * The commits that are `epoch` or its ancestors; none when the repository does not have it (a squash, a test).
 * @param {string} repo
 * @param {string} epoch
 * @param {Pick<Library, "git" | "isGitTimeout">} lib
 * @returns {Set<string>}
 */
function ancestorsOf(repo, epoch, { git, isGitTimeout }) {
  try {
    git(repo, ["cat-file", "-e", `${epoch}^{commit}`]);
  } catch (error) {
    // No epoch commit: no ancestor is exempt, so every earlier version in the old format is converted and judged (the
    // stricter reading). A command that did not finish says nothing about the epoch: it is an error, not "none".
    if (isGitTimeout(error)) throw error;
    return new Set();
  }
  return new Set(git(repo, ["rev-list", epoch]).split("\n").filter(Boolean));
}

/**
 * The problems of one ledger file (a LEDGER_FILES entry) at the head of `repo`, and what was judged. The versions of
 * the file are the distinct blobs over the commits `git rev-list --full-history` lists for its path, from the head's
 * parents: the ancestors, the head itself not among them.
 * @param {string} repo
 * @param {import("../packages/storage/bench/lib/work-gates.mjs").LedgerFile} layout
 * @param {Library} lib
 * @param {Set<string>} beforeEpoch
 */
function judge(repo, layout, lib, beforeEpoch) {
  const { path } = layout;
  const { git, fileHistory, ledgerVersions, historyProblems, legacyProblems, canonical } = lib;
  const parents = git(repo, ["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ").slice(1);
  const history = fileHistory(repo, layout, parents, [`HEAD:${path}`]);
  const headId = history.idOf(`HEAD:${path}`);
  const headFormat = history.format(headId);
  if (headFormat === "unreadable") return { problems: [`${path} at HEAD: not JSON`], head: undefined };
  if (headFormat === "legacy")
    return {
      problems: [`${path} at HEAD: still in the format before the ledger; migrate it (docs/testing.md, "讀取工作量")`],
      head: undefined,
    };
  const headFile = headId ? history.file(headId) : undefined;
  const malformed = headFile === undefined ? [] : layout.problems(headFile);
  if (malformed.length > 0)
    return { problems: malformed.map((problem) => `${path} at HEAD: ${problem}`), head: headFile };
  const headSequences = layout.sequences(headFile);

  const ledger = ledgerVersions(history, layout);
  const legacyVersions = new Map();
  let ignored = 0;
  let unreadable = 0;
  for (const { commit } of history.commits) {
    const id = history.idAt(commit);
    const format = history.format(id);
    if (format === "unreadable") unreadable += 1;
    else if (format === "legacy") {
      if (beforeEpoch.has(commit)) ignored += 1;
      else if (!legacyVersions.has(id)) legacyVersions.set(id, commit.slice(0, 10));
    }
  }
  // An event no ancestor holds is new: it has to be valid. The ones an ancestor holds were judged when they came.
  const held = new Map();
  for (const { sequences } of ledger.values())
    for (const [name, log] of sequences) {
      const keys = held.get(name) ?? new Set();
      for (const event of log) keys.add(canonical(event));
      held.set(name, keys);
    }
  const isOld = (/** @type {string} */ name, /** @type {unknown} */ event) =>
    held.get(name)?.has(canonical(event)) ?? false;
  const problems = [
    ...(headFile === undefined ? [] : layout.newEventProblems(headFile, isOld)),
    ...historyProblems([...ledger.values()], headSequences, layout.valid(headFile)),
    ...[...legacyVersions].flatMap(([id, label]) =>
      legacyProblems(layout.legacyRecords(history.file(id)), headSequences, layout.valid(headFile)).map(
        (problem) => `${problem} (at ${label})`,
      ),
    ),
  ].map((problem) => `${path} at HEAD: ${problem}`);
  return {
    problems,
    head: headFile,
    summary: `${path}: ${ledger.size} earlier version(s) judged, ${legacyVersions.size} of the earlier format converted and judged, ${ignored} of the earlier format ignored (before the epoch), ${unreadable} left out as not JSON`,
  };
}

/**
 * The problems of the three ledger files at HEAD of `repo`, and one summary line each. `epoch` is the commit whose
 * ancestors are exempt in the format before the ledger.
 * @param {string} repo
 * @param {{ epoch?: string }} [options]
 * @returns {Promise<{ problems: string[], summaries: string[] }>}
 */
export async function checkWorkLedgers(repo, { epoch = LEDGER_EPOCH } = {}) {
  const lib = await library();
  if (lib.isShallow(repo))
    return {
      problems: [
        "the clone is shallow, so the ancestor versions of the ledgers are not there to judge; fetch the full history (CI: fetch-depth: 0)",
      ],
      summaries: [],
    };
  const beforeEpoch = ancestorsOf(repo, epoch, lib);
  const problems = [];
  const summaries = [];
  for (const layout of lib.LEDGER_FILES) {
    const result = judge(repo, layout, lib, beforeEpoch);
    problems.push(...result.problems);
    if (result.summary) summaries.push(result.summary);
    if (layout === lib.LEDGER_FILES[0] && result.head !== undefined && result.problems.length === 0)
      problems.push(
        ...lib.pendingProblems(result.head, lib.workClock(repo)).map((problem) => `${layout.path} at HEAD: ${problem}`),
      );
  }
  return { problems, summaries };
}

if (isMainModule(import.meta)) {
  const args = process.argv.slice(2);
  if (args.length > 0 && !(args.length === 2 && args[0] === "--repo")) {
    console.error("Usage: check-work-baseline.mjs [--repo <directory>]");
    process.exit(2);
  }
  const { problems, summaries } = await checkWorkLedgers(resolve(args[1] ?? repositoryRoot));
  for (const problem of problems) console.error(`FAIL ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else {
    for (const summary of summaries) console.log(summary);
    console.log(
      "Work ledgers: every ancestor version's events are held by the head, the values agree, and every new event is well formed.",
    );
  }
}
