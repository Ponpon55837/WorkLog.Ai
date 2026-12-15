#!/usr/bin/env node
// R2 and R3 of the work ledgers (docs/testing.md, "讀取工作量"): packages/storage/bench/work-baseline.json (test:work),
// scale-known-violations.json (the scale bench) and read-budget-known-growth.json (read-budgets.test.ts). Each file is
// a table of sequences, each an ordered, append-only log of events (lib/ledger.mjs); the head is held to two rules, and
// R1, the measured value against B, is the bench's own step.
//
// - R3, the shape (lib/work-gates.mjs, LEDGER_FILES): the head is valid JSON, every log holds well formed events (counts
//   for counts, hashes for `result` and `(fixture)`, an issue and a reason each) and no two events of a log are equal,
//   so a copy of an old event cannot authorize its value again. One pass, O(events).
// - R2, the history: for every ancestor version A of HEAD (`git rev-list --full-history`) and every sequence s, log_A(s)
//   is a subsequence of log_HEAD(s) (events equal as canonical JSON): the two-pointer match, O(|A| + |HEAD|) per
//   sequence and version. The versions are the distinct blobs of the file, read with one `git cat-file --batch`, so the
//   cost is O(D x S) for D distinct versions of S sequences. No base is chosen, so no commit, merge, squash or push
//   shape picks one: a value that differs from an ancestor's is the last event of its log, and that event is one no
//   ancestor had (docs/testing.md has the proof and what it does not cover).
// - The format before the ledger (`raised` and `lowered` records) is ignored for the ancestors of the epoch, the
//   commits that first held a file in the ledger format. An older-format version that is not one (a branch that forked
//   before the migration and merged after it) is converted: every record's reason must be an event of the head's log,
//   or the branch's records would be dropped by taking the line's file.
// - A shallow clone fails: the ancestors are not there to judge. CI fetches the full history.
// - Every pending mark of the checked-out baseline must hold now (pendingProblems).
//
// `read-paths.bench.mjs --work --update-baseline` and `scale-compare.mjs --record-ceilings` append the events.
// Usage: node scripts/check-work-baseline.mjs [--repo <directory>]
import { execFileSync } from "node:child_process";
import console from "node:console";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(fileURLToPath(import.meta.url), "../..");

async function gates() {
  const bench = resolve(repositoryRoot, "packages/storage/bench/lib");
  return {
    ...(await import(pathToFileURL(resolve(bench, "work-gates.mjs")).href)),
    ...(await import(pathToFileURL(resolve(bench, "ledger.mjs")).href)),
  };
}

function git(repo, args, input) {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: input === "buffer" ? "buffer" : "utf8",
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Runs `git <args>` with `lines` on its stdin; the output as a buffer. */
function gitWith(repo, args, lines) {
  return execFileSync("git", args, {
    cwd: repo,
    input: `${lines.join("\n")}\n`,
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/** The blob id of each `<commit>:<path>` spec, null where the commit has no such file: one `cat-file --batch-check`. */
function blobIds(repo, specs) {
  const lines = gitWith(repo, ["cat-file", "--batch-check"], specs).toString("utf8").split("\n");
  return new Map(
    specs.map((spec, index) => [spec, /^[0-9a-f]{40,64} blob /.test(lines[index]) ? lines[index].split(" ")[0] : null]),
  );
}

/** The text of each blob id: one `cat-file --batch`, each entry `<id> blob <size>\n<content>\n`. */
function blobTexts(repo, ids) {
  const out = gitWith(repo, ["cat-file", "--batch"], ids);
  const texts = new Map();
  let at = 0;
  for (const id of ids) {
    const end = out.indexOf(10, at);
    const size = Number(out.toString("utf8", at, end).split(" ")[2]);
    texts.set(id, out.toString("utf8", end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return texts;
}

/** `text` parsed, or undefined where it is not JSON (a syntax error, a BOM). */
function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The problems of one ledger file (a LEDGER_FILES entry) at the head of `repo`, and what was judged. The versions of
 * the file are its distinct blobs over the commits `git rev-list --full-history` lists for its path.
 */
function judge(repo, layout, { historyProblems, legacyProblems }) {
  const { path } = layout;
  const commits = git(repo, ["rev-list", "--full-history", "--parents", "HEAD", "--", path])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit, ...parents] = line.split(" ");
      return { commit, parents };
    });
  const specs = [
    `HEAD:${path}`,
    ...new Set(commits.flatMap(({ commit, parents }) => [commit, ...parents].map((id) => `${id}:${path}`))),
  ];
  const ids = blobIds(repo, specs);
  const texts = blobTexts(repo, [...new Set([...ids.values()].filter(Boolean))]);
  const formats = new Map();
  const files = new Map();
  for (const [id, text] of texts) {
    const file = parse(text);
    files.set(id, file);
    formats.set(id, file === undefined ? "unreadable" : layout.isLegacy(file) ? "legacy" : "ledger");
  }
  const formatAt = (commit) => {
    const id = ids.get(`${commit}:${path}`);
    return id ? formats.get(id) : "absent";
  };
  const headId = ids.get(`HEAD:${path}`);
  const headFormat = headId ? formats.get(headId) : "absent";
  if (headFormat === "unreadable") return { problems: [`${path} at HEAD: not JSON`], head: undefined };
  if (headFormat === "legacy")
    return {
      problems: [`${path} at HEAD: still in the format before the ledger; migrate it (docs/testing.md, "讀取工作量")`],
      head: undefined,
    };
  const headFile = headId ? files.get(headId) : undefined;
  const malformed = headFile === undefined ? [] : layout.problems(headFile);
  if (malformed.length > 0)
    return { problems: malformed.map((problem) => `${path} at HEAD: ${problem}`), head: headFile };
  const headSequences = layout.sequences(headFile);

  // The epoch: a commit that holds the file in the ledger format with no ledger parent. Its ancestors are the
  // migration's own history, in a format no record of the head can be compared with.
  const epochs = commits
    .filter(
      ({ commit, parents }) =>
        formatAt(commit) === "ledger" && parents.every((parent) => formatAt(parent) !== "ledger"),
    )
    .map(({ commit }) => commit);
  const beforeEpoch = new Set(
    epochs.length > 0
      ? git(repo, ["rev-list", ...epochs])
          .split("\n")
          .filter(Boolean)
      : [],
  );

  const ledgerVersions = new Map();
  const legacyVersions = new Map();
  let ignored = 0;
  let unreadable = 0;
  for (const { commit } of commits) {
    const id = ids.get(`${commit}:${path}`);
    const format = id ? formats.get(id) : "absent";
    if (format === "unreadable") unreadable += 1;
    else if (format === "legacy") {
      if (beforeEpoch.has(commit)) ignored += 1;
      else if (!legacyVersions.has(id)) legacyVersions.set(id, commit.slice(0, 10));
    } else if (format === "ledger" && id !== headId && !ledgerVersions.has(id))
      ledgerVersions.set(id, { label: commit.slice(0, 10), sequences: layout.sequences(files.get(id)) });
  }
  const problems = [
    ...historyProblems([...ledgerVersions.values()], headSequences),
    ...[...legacyVersions].flatMap(([id, label]) =>
      legacyProblems(layout.legacyRecords(files.get(id)), headSequences).map((problem) => `${problem} (at ${label})`),
    ),
  ].map((problem) => `${path} at HEAD: ${problem}`);
  return {
    problems,
    head: headFile,
    summary: `${path}: ${ledgerVersions.size} earlier version(s) judged, ${legacyVersions.size} of the earlier format converted and judged, ${ignored} of the earlier format ignored (before the epoch), ${unreadable} left out as not JSON`,
  };
}

/** The problems of the three ledger files at HEAD of `repo`, and one summary line each. */
export async function checkWorkLedgers(repo) {
  const library = await gates();
  if (git(repo, ["rev-parse", "--is-shallow-repository"]).trim() === "true")
    return {
      problems: [
        "the clone is shallow, so the ancestor versions of the ledgers are not there to judge; fetch the full history (CI: fetch-depth: 0)",
      ],
      summaries: [],
    };
  const problems = [];
  const summaries = [];
  for (const layout of library.LEDGER_FILES) {
    const result = judge(repo, layout, library);
    problems.push(...result.problems);
    if (result.summary) summaries.push(result.summary);
    if (layout === library.LEDGER_FILES[0] && result.head !== undefined && result.problems.length === 0)
      problems.push(
        ...library
          .pendingProblems(result.head, library.workClock(repo))
          .map((problem) => `${layout.path} at HEAD: ${problem}`),
      );
  }
  return { problems, summaries };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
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
    console.log("Work ledgers: every ancestor version's logs are held by the head, and every log is well formed.");
  }
}
