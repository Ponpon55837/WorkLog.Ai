// Counts, from CI logs already on disk, every end-to-end test that failed or passed only on a retry.
//   node docs/experiments/exit-e2e-flaky/history.mjs --logs <folder>   (prints the content of history.json)
// The folder holds runs.json (`workflow_runs`), jobs/<run>.json (`jobs`) and logs/<job>.log; README.md has the queries.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const given = process.argv.slice(2);
const folder = given[given.indexOf("--logs") + 1];
if (!given.includes("--logs") || !folder) throw new Error("--logs takes the folder with the CI logs");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const listOf = (value, key) => (Array.isArray(value) ? value : value[key]);
const escape = String.fromCodePoint(27);
const plainLines = (path) =>
  readFileSync(path, "utf8")
    .split("\n")
    .map((line) =>
      line
        .replace(/^\S+Z /, "")
        .replaceAll(new RegExp(`${escape}\\[[0-9;]*m`, "g"), "")
        .trimEnd(),
    );

/** Titles under the closing "N flaky" and "N failed" headings; that list is the runner's own verdict. */
function outcomes(lines) {
  const found = [];
  let heading;
  for (const line of lines) {
    const next = /^ {2}\d+ (flaky|failed|passed|skipped|did not run|interrupted)\b/.exec(line)?.[1];
    if (next) heading = next;
    else if (heading === "flaky" || heading === "failed") {
      const test = /^ {4}\[(\w+)\] › (tests\/e2e\/\S+?):(\d+):\d+ › (.+?)\s*$/.exec(line);
      if (test)
        found.push({ outcome: heading, browser: test[1], file: test[2], line: Number(test[3]), title: test[4] });
      else if (line.trim() !== "") heading = undefined;
    }
  }
  return found;
}

/** The first error printed under the numbered block of that test. */
function firstError(lines, { file, line, title }) {
  const at = lines.findIndex(
    (text) => /^ {2}\d+\) /.test(text) && text.includes(`${file}:${line}:`) && text.includes(title),
  );
  const errors = [];
  for (const text of at < 0 ? [] : lines.slice(at + 1)) {
    if (/^ {2}\d+\) |^ {2}\d+ (flaky|failed|passed)/.test(text)) break;
    if (/^\s*(Error: |Test timeout)/.test(text)) errors.push(text.trim());
  }
  return errors.find((text) => text.includes("already handled")) ?? errors[0] ?? "";
}

const runs = listOf(readJson(join(folder, "runs.json")), "workflow_runs");
const summary = {
  runs: runs.length,
  oldest: runs.map((run) => run.created_at).sort()[0],
  newest: runs
    .map((run) => run.created_at)
    .sort()
    .at(-1),
  conclusions: Object.fromEntries(
    [...Map.groupBy(runs, (run) => run.conclusion ?? run.status)].map(([key, all]) => [key, all.length]),
  ),
  e2eJobs: 0,
  e2eJobsWithoutLog: [],
  e2eJobsFailedBeforeAnyTest: [],
};
const tests = new Map();
const jobFiles = readdirSync(join(folder, "jobs")).filter((name) => name.endsWith(".json"));
const runIds = new Set(runs.map((run) => `${run.id}.json`));
for (const name of jobFiles.filter((file) => runIds.has(file))) {
  for (const job of listOf(readJson(join(folder, "jobs", name)), "jobs")) {
    if (
      !/^E2E \((chromium|firefox|webkit)\)$/.test(job.name) ||
      !["success", "failure", "cancelled"].includes(job.conclusion)
    )
      continue;
    summary.e2eJobs += 1;
    const path = join(folder, "logs", `${job.id}.log`);
    const where = { job: job.id, run: job.run_id, attempt: job.run_attempt, sha: job.head_sha.slice(0, 8) };
    if (!existsSync(path) || readFileSync(path).length < 1_000) {
      summary.e2eJobsWithoutLog.push({ ...where, conclusion: job.conclusion });
      continue;
    }
    const lines = plainLines(path);
    const found = outcomes(lines);
    if (found.length === 0 && job.conclusion === "failure") summary.e2eJobsFailedBeforeAnyTest.push(where);
    for (const test of found) {
      const title = test.title.replace(/ (light|dark) (375|1280)(?= @)/, " <theme> <width>");
      const key = `${test.file} › ${title}`;
      const entry = tests.get(key) ?? { test: key, passedOnRetry: 0, failed: 0, byBrowser: {}, occurrences: [] };
      entry[test.outcome === "flaky" ? "passedOnRetry" : "failed"] += 1;
      entry.byBrowser[test.browser] = (entry.byBrowser[test.browser] ?? 0) + 1;
      entry.occurrences.push({ ...where, ...test, file: undefined, error: firstError(lines, test) });
      tests.set(key, entry);
    }
  }
}
const ordered = [...tests.values()].sort(
  (a, b) => b.occurrences.length - a.occurrences.length || (a.test < b.test ? -1 : 1),
);
console.log(JSON.stringify({ ...summary, tests: ordered }, null, 2));
