// One test run and its report. A report left by an earlier run must not answer for this one, so it is removed before the
// run, and the run answers only when its own report is whole and explains how it ended.
import { existsSync, readFileSync, rmSync } from "node:fs";

/** Ends the work with a reason a person has to look at. */
export class Stop extends Error {}

const pathOf = (file) => file.slice(file.lastIndexOf("/tests/") + 1);

/**
 * The failing tests of one run, by file and title. `run` does it and answers its exit code (null when a signal ended it),
 * `path` is where its JSON report goes, `expected` the test files it has to report on. Throws `Stop` when it cannot tell.
 */
export async function failingTests(name, path, expected, run) {
  const undecided = (why) => new Stop(`cannot tell which tests of ${name} fail: ${why}`);
  if (expected.length === 0) throw undecided("no test file was found");
  rmSync(path, { force: true });
  const code = await run();
  if (!existsSync(path)) throw undecided(`it ended (exit ${code}) without a report`);
  let results;
  try {
    results = JSON.parse(readFileSync(path, "utf8")).testResults;
  } catch {
    throw undecided(`its report is cut off (exit ${code})`);
  }
  if (!Array.isArray(results)) throw undecided("its report has no results");
  const reported = new Set(results.map((file) => pathOf(file.name)));
  const missing = expected.filter((file) => !reported.has(file));
  if (missing.length > 0) throw undecided(`${missing.length} files are not in its report (${missing[0]})`);
  const failed = results.flatMap(({ name: file, assertionResults, status }) => {
    const titles = assertionResults
      .filter((test) => test.status === "failed")
      .map((test) => `${pathOf(file)} > ${test.fullName}`);
    return titles.length === 0 && status === "failed" ? [`${pathOf(file)} (does not load)`] : titles;
  });
  // Vitest ends with 0 when all is green and with 1 when a test fails; anything else is not a result.
  if (code !== 0 && !(code === 1 && failed.length > 0))
    throw undecided(`it ended with exit ${code} and its report names ${failed.length} failures`);
  return failed;
}
