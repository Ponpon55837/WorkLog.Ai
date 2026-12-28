// Re-runs the path-search tests against mutants of the search and of the reads it stands on, and fails unless each is
// caught by a test other than the small-budget differential. Run it after any change to the search:
// `pnpm run test:path-search-mutants`. The source files are mutated in place and always restored.
import { spawnSync } from "node:child_process";
import console from "node:console";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const source = (file) => join(repositoryRoot, "packages", "storage", "src", file);
const testFiles = [
  "tests/storage/graph-path.test.ts",
  "tests/storage/graph-file-entries.test.ts",
  "tests/storage/end-weight.test.ts",
  "tests/redesign/fixed/review-f2-shortest-path.test.ts",
];
/** Under the default time limit the largest case fails without a mutant, so every mutant would count as caught. */
const STORAGE_TESTS = ["--root", ".", "--config", "packages/storage/vitest.config.ts"];
const DIFFERENTIAL = "under small budgets is complete and equal to the reference, or partial with no path";
const SEARCH = "graph-path-search.ts";
const WEIGHT = join("query", "end-weight.ts");
const COUNTS = join("projector", "graph-file-counts.ts");
const FILES = join("query", "graph-files.ts");

const MUTANTS = [
  {
    name: "a search the meter ended answers no path",
    file: SEARCH,
    find: 'if (read.state !== "ended") {',
    replace: 'if (read.state !== "ended") {\n          return none("", COMPLETE);',
  },
  {
    name: "what the meter's last read brought is dropped",
    file: SEARCH,
    find: "for (const { next: node, edge } of read.items) {",
    replace: 'for (const { next: node, edge } of read.state === "ended" ? read.items : []) {',
  },
  {
    name: "an end beyond the budget is still counted to its last row",
    file: WEIGHT,
    find: "if (light.counted > most) return undefined;",
    replace: "",
  },
  {
    name: "the heavier end is counted first",
    file: WEIGHT,
    find: "b.counted < a.counted ? [b, a] : [a, b]",
    replace: "b.counted > a.counted ? [b, a] : [a, b]",
  },
  {
    name: "one end is counted whole before the other",
    file: WEIGHT,
    find: "const [light, heavy] = b.counted < a.counted ? [b, a] : [a, b];",
    replace: "const [light, heavy] = a.isWhole && b.counted < a.counted ? [b, a] : [a, b];",
  },
  {
    name: "a count level with a whole end is taken for more",
    file: WEIGHT,
    find: "light.counted < heavy.counted ? undefined : heavy",
    replace: "light.counted <= heavy.counted ? undefined : heavy",
  },
  {
    name: "counting stops as soon as one end is beyond the budget",
    file: WEIGHT,
    find: "if (light.counted > most) return",
    replace: "if (heavy.counted > most) return",
  },
  {
    name: "what is kept does not decide between two ends beyond the budget",
    file: WEIGHT,
    find: "Math.max(this.sizes.kept(current), this.counted - this.before)",
    replace: "this.counted - this.before",
  },
  {
    name: "the nodes after the one counted weigh nothing",
    file: WEIGHT,
    find: "later.reduce((sum, id) => sum + this.sizes.kept(id), this.before + ofCurrent)",
    replace: "later.reduce((sum) => sum, this.before + ofCurrent)",
  },
  {
    name: "an end is counted again for every level",
    file: SEARCH,
    find: "side.frontier = next;",
    replace: "side.frontier = next;\n      other.weight = this.weigh(other.frontier);",
  },
  {
    name: "a rename's other end is no row read",
    file: COUNTS,
    find: "yield { rows, entries: () => rows * changed };",
    replace: "yield { rows: rows * changed, entries: () => rows * changed };",
  },
  {
    name: "a file weighs one Session",
    file: SEARCH,
    find: 'if (node?.kind !== "file") return [1];',
    replace: "if (node) return [1];",
  },
  {
    name: "a project weighs one Session",
    file: SEARCH,
    find: 'if (node?.kind === "project") return',
    replace: 'if (node?.kind === "none") return',
  },
  {
    name: "a project's number is read for every use",
    file: FILES,
    find: "this.projects.set(projectId, project);",
    replace: "void 0;",
  },
  {
    name: "another spelling's renamed end is no row read",
    file: COUNTS,
    find: "yield { rows: 1, entries:",
    replace: "yield { rows: row.changed, entries:",
  },
  {
    name: "a file weighs the entries that name it, not its rows",
    file: FILES,
    find: "for (const { rows } of this.naming) yield rows;",
    replace: "for (const { entries } of this.naming) yield entries();",
  },
  {
    name: "the row that told a file is there is not counted",
    file: FILES,
    find: "yield* this.read;",
    replace: "",
  },
  {
    name: "a name written another way does not weigh the plain rows of its spelling",
    file: FILES,
    find: "yield* otherRows(this.prepare, this.asked, this.enough);",
    replace: "",
  },
  {
    name: "an end's rows are read again to weigh it",
    file: SEARCH,
    find: "this.rowsOfEnds.set(id, rows);",
    replace: "rows.close();",
  },
  {
    name: "a longer way to write a key does not weigh the key's rows",
    file: COUNTS,
    find: "if (pathExact(file.name) !== keyOf(file.name)) return;",
    replace: "if (file.name !== keyOf(file.name)) return;",
  },
  {
    name: "of two equal ends the one asked for last is read",
    file: WEIGHT,
    find: "return a.estimate() < b.estimate();",
    replace: "return a.estimate() <= b.estimate();",
  },
  {
    name: "a project's Knowledge weighs nothing",
    file: SEARCH,
    find: "k.project_id = $project AND k.status = 'active' LIMIT",
    replace: "k.project_id = $project AND k.status = 'none' LIMIT",
  },
  {
    name: "only the first 50 nodes of a level are expanded",
    file: SEARCH,
    find: "for (const current of side.frontier) {",
    replace: "for (const current of side.frontier.slice(0, 50)) {",
  },
  {
    name: "what the path index lacks is not told",
    file: SEARCH,
    find: "if (gaps.length === 0 || settled) return result;",
    replace: "if (gaps.length >= 0 || settled) return result;",
  },
  {
    name: "any path found is settled whatever the index lacks",
    file: SEARCH,
    find: "result.steps.length === 1 &&",
    replace: "result.steps.length >= 1 &&",
  },
  {
    name: "a derived relation is settled whatever the index lacks",
    file: SEARCH,
    find: ' && result.steps[0]!.edge.provenance === "recorded"',
    replace: "",
  },
  {
    name: "an index row that is no relation is not paid for",
    file: SEARCH,
    find: "if (!row.listed) {\n        yield null;",
    replace: "if (!row.listed) {",
  },
  {
    name: "Sessions of many files count as a co-change",
    file: FILES,
    find: "coChange && !row.broad",
    replace: "coChange",
  },
  {
    name: "two Sessions are a co-change",
    file: SEARCH,
    find: "count !== DEFAULT_CO_CHANGE_SESSIONS",
    replace: "count !== DEFAULT_CO_CHANGE_SESSIONS - 1",
  },
  {
    name: "a co-change is told with the threshold for its count",
    file: SEARCH,
    find: "Math.max(DEFAULT_CO_CHANGE_SESSIONS, count)",
    replace: "DEFAULT_CO_CHANGE_SESSIONS",
  },
  {
    name: "a voided Session the index still holds is a relation",
    file: FILES,
    find: "s.project_id = $project AND s.voided_at IS NULL THEN",
    replace: "s.project_id = $project THEN",
  },
  {
    name: "a voided Session the index still holds counts in a co-change",
    file: FILES,
    find: "AND s.project_id = $project AND s.voided_at IS NULL`",
    replace: "AND s.project_id = $project`",
  },
  {
    name: "a file is weighed by its name as asked, not by its key",
    file: FILES,
    find: "const keyHash = pathHash(projectId, pathKey(exact));",
    replace: "const keyHash = pathHash(projectId, path);",
  },
  {
    name: "a half-built index is read",
    file: SEARCH,
    find: "return state.readable;",
    replace: "return true;",
  },
];

function failingTests(reportPath) {
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  return report.testResults.flatMap((file) =>
    file.assertionResults.filter((test) => test.status === "failed").map((test) => test.title),
  );
}

const originals = new Map(MUTANTS.map(({ file }) => [file, readFileSync(source(file), "utf8")]));
const restore = () => {
  for (const [file, text] of originals) writeFileSync(source(file), text);
};
process.on("SIGINT", () => {
  restore();
  process.exit(130);
});
const temporaryRoot = mkdtempSync(join(tmpdir(), "wi-path-mutants-"));
const problems = [];
try {
  for (const mutant of MUTANTS) {
    const original = originals.get(mutant.file);
    if (original.split(mutant.find).length !== 2) {
      problems.push(`${mutant.name}: its source text is not in ${mutant.file} exactly once; update this script`);
      continue;
    }
    writeFileSync(
      source(mutant.file),
      original.replace(mutant.find, () => mutant.replace),
    );
    const reportPath = join(temporaryRoot, "report.json");
    spawnSync(
      "pnpm",
      ["exec", "vitest", "run", ...STORAGE_TESTS, ...testFiles, "--reporter=json", `--outputFile=${reportPath}`],
      { cwd: repositoryRoot, stdio: "ignore" },
    );
    writeFileSync(source(mutant.file), original);
    const failed = failingTests(reportPath);
    const beyond = failed.filter((title) => !title.startsWith(DIFFERENTIAL));
    console.log(`${mutant.name}: ${failed.length} failing (${beyond.length} besides the small-budget differential)`);
    for (const title of failed) console.log(`  - ${title}`);
    if (beyond.length === 0)
      problems.push(`${mutant.name}: caught only by the small-budget differential, or not at all`);
  }
} finally {
  restore();
  rmSync(temporaryRoot, { recursive: true, force: true });
}
if (problems.length > 0) {
  for (const problem of problems) console.error(`FAIL ${problem}`);
  process.exit(1);
}
console.log("Every mutant is caught beyond the small-budget differential.");
