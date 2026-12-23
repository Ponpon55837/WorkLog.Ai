// Runs the hand-written cases on one driver and returns every difference, each with the read it belongs to.
import { FIXTURES } from "./fixtures.mjs";
import { canonical, checkCursorBinding, checkList } from "./check.mjs";
import { truthOf } from "./truth.mjs";

const HAND_WRITTEN = ["verification", "pending", "attention", "spellings", "hints", "complete"];
export const MAX_ROWS = 800;

function readAll(driver, query, page = { items: [], nextCursor: undefined }) {
  const items = [];
  let { nextCursor: cursor } = page;
  do {
    const result = driver.read({ ...query, paths: [query.path], cursor, pageSize: 7 });
    if (result.outcome !== "ok") return items;
    items.push(...result.files[0].items);
    cursor = result.files[0].nextCursor;
  } while (cursor !== undefined);
  return items;
}

/** The truth against the hand-written answer: a difference here is a mistake in the truth or in the case. */
function checkTruth(truth, expected) {
  if (expected.outcome) return truth.outcome === expected.outcome ? [] : [{ kind: "truth outcome" }];
  const problems = [];
  for (const field of ["members", ...HAND_WRITTEN]) {
    if (expected[field] === undefined || canonical(expected[field]) === canonical(truth[field])) continue;
    problems.push({ kind: `truth ${field}`, actual: canonical(truth[field]), expected: canonical(expected[field]) });
  }
  return problems;
}

/** #572: with the hint's previous path and boundary, the older Sessions of the old name and not the reused name's. */
function checkEarlier(driver, query, { via, members }) {
  const hint = readAll(driver, query).find((item) => item.id === via)?.hint;
  if (!hint?.previousPaths) return [{ kind: "no hint to follow", actual: "none", expected: via }];
  const old = readAll(driver, { ...query, path: hint.previousPaths[0] });
  const earlier = old.filter((item) => item.completedAt < hint.until.completedAt).map((item) => item.id);
  return canonical(earlier) === canonical(members)
    ? []
    : [{ kind: "Sessions before the rename", actual: canonical(earlier), expected: canonical(members) }];
}

function runExpectation(driver, entry) {
  if (entry.expectFiles) {
    const { ids, ...query } = entry.expectFiles;
    const result = driver.read({ ...query, pageSize: 7 });
    if (result.outcome === "unsupported") return { unsupported: result.capability, problems: [] };
    const actual = canonical(result.files.map((file) => file.items.map((item) => item.id)));
    const problems = actual === canonical(ids) ? [] : [{ kind: "files", actual, expected: canonical(ids) }];
    return { problems };
  }
  if (entry.expectRefused) return checkCursorBinding(driver, entry.expectRefused.from, entry.expectRefused.others);
  const { project, path, mode, earlier } = entry.expect;
  const query = { project, path, mode, maxRows: MAX_ROWS };
  const wrongTruth = checkTruth(truthOf(driver.facts(), query), entry.expect);
  const { problems, unsupported } = checkList(driver, query);
  const follows = earlier && !unsupported && driver.name !== "product at bfda28ba";
  return {
    unsupported,
    problems: [...wrongTruth, ...problems, ...(follows ? checkEarlier(driver, query, earlier) : [])],
  };
}

/** One entry per expectation: { fixture, entry, problems, unsupported? }. */
export function runCases(createDriver, fixtures = FIXTURES) {
  const results = [];
  for (const fixture of fixtures) {
    const driver = createDriver();
    try {
      for (const entry of fixture.script) {
        if (entry.op) driver.apply(entry);
        else results.push({ fixture: fixture.name, entry, ...runExpectation(driver, entry) });
      }
    } finally {
      driver.close();
    }
  }
  return results;
}
