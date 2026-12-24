import { readFileSync } from "node:fs";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import { growthOf } from "./judge.mjs";
import { buildVmProbe, loadCounters } from "./stage-probe.mjs";

/*
 * node docs/experiments/exit-upgrade-time/growth.mjs [--variant=T]
 *
 * How each segment's VM steps grow with the data rows, from the stored results of tiers S, M and L (run-stages.mjs), with
 * the exponent of the time beside it: a sort's comparisons and a B-tree's depth are no VM steps, so only the time shows
 * them. The classifier is checked first on four queries whose growth is known from their text (a scan, a halving per row,
 * a self-join, one row), counted by the same counters; reading the join as linear must fail.
 */
const results = fileURLToPath(new URL("./results/", import.meta.url));
const variant = process.argv.slice(2).find((argument) => argument.startsWith("--variant="))?.slice(10) ?? "T";
const tiers = ["S", "M", "L"].map((tier) => JSON.parse(readFileSync(`${results}stages-${tier}-${variant}.json`, "utf8")));
const rows = JSON.parse(readFileSync(`${results}data-rows.json`, "utf8"));
const totals = ["S", "M", "L"].map((tier) => Object.values(rows[tier]).reduce((sum, count) => sum + count, 0));

/**
 * The size a segment's work is held against. The tiers do not grow every table alike (page versions grow 15 times from M
 * to L, Sessions 5 times), so it is the rows of the tables the segment's own statements name; for a step that reads the
 * file whatever is in it, its pages; and all rows where no recorded statement names a table.
 */
function sizesOf(name, each) {
  if (/dbstat|VACUUM|quick_check|COMMIT/.test(name)) return { by: "pages", sizes: tiers.map((tier) => tier.pagesBefore) };
  const text = tiers.flatMap((tier) => tier.statements.filter((statement) => statement.segment === name)).map((statement) => statement.sql);
  const named = Object.keys(rows.L).filter((table) => text.some((sql) => new RegExp(`\\b${table}\\b`).test(sql)));
  if (named.length === 0) return { by: "all rows", sizes: totals };
  return { by: named.length > 2 ? `${named.length} tables` : named.join(", "), sizes: each.map((_, index) => named.reduce((sum, table) => sum + (Object.values(rows)[index][table] ?? 0), 0)) };
}

const KNOWN = {
  linear: "SELECT count(*) FROM t WHERE k % 7 = 3",
  "n log n": "WITH RECURSIVE h(k, left) AS (SELECT k, (SELECT count(*) FROM t) FROM t UNION ALL SELECT k, left / 2 FROM h WHERE left > 1) SELECT count(*) FROM h",
  "worse than n log n": "SELECT count(*) FROM t a CROSS JOIN t b WHERE a.k + b.k = 7",
  "too small": "SELECT k FROM t LIMIT 1",
};

function classifierProblems() {
  const probe = buildVmProbe();
  if (!probe) return ["no C compiler: the classifier was not checked"];
  const read = loadCounters(probe);
  const work = Object.fromEntries(Object.keys(KNOWN).map((kind) => [kind, []]));
  const planted = totals.map((size) => Math.round(size / 400));
  for (const size of planted) {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE t (k INTEGER PRIMARY KEY); WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM n WHERE k < ${size}) INSERT INTO t SELECT k FROM n`);
    for (const [kind, sql] of Object.entries(KNOWN)) {
      const before = read()[0];
      db.prepare(sql).all();
      work[kind].push(read()[0] - before);
    }
    db.close();
  }
  const problems = [];
  for (const kind of Object.keys(KNOWN)) {
    const found = growthOf(planted, work[kind], { floor: 100 }).kind;
    if (found !== kind) problems.push(`a query that grows ${kind} is read as ${found} (${work[kind].join(", ")})`);
  }
  const quadratic = work["worse than n log n"];
  console.log(`classifier on known growth: ${problems.length === 0 ? "ok" : problems.join("; ")}`);
  const mistaken = growthOf(planted, quadratic, { floor: 100, slack: 10 }).kind;
  console.log(`mistake slack-of-ten: the self-join reads ${mistaken}: ${mistaken === "worse than n log n" ? "NOT CAUGHT" : "red"}`);
  return mistaken === "worse than n log n" ? [...problems, "the planted mistake was not caught"] : problems;
}

const problems = classifierProblems();
const stepsOf = (segment) => (segment.name === "backup: VACUUM INTO" ? segment.ticks : segment.vmSteps);
const lines = tiers[2].segments.map((segment, index) => {
  const each = tiers.map((tier) => tier.segments[index]);
  if (each.some((other) => other.name !== segment.name)) throw new Error(`Segments differ at ${segment.name}.`);
  const steps = each.map(stepsOf);
  const ms = each.map((entry) => entry.ms);
  const { by, sizes } = sizesOf(segment.name, each);
  return { name: segment.name, by, sizes, steps, ms, ...growthOf(sizes, steps, { floor: 100_000 }), timeExponent: Math.log(ms[2] / ms[1]) / Math.log(sizes[2] / sizes[1]) };
});
console.log(`\nvariant ${variant}, data rows ${totals.join(" / ")}\n`);
console.log("| segment | held against | its size M to L | steps S | steps M | steps L | steps grow | exponent of steps M-L | ms S | ms M | ms L | exponent of time M-L |");
console.log("| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |");
for (const line of lines)
  console.log(
    `| ${line.name} | ${line.by} | x ${(line.sizes[2] / line.sizes[1]).toFixed(1)} | ${line.steps.join(" | ")} | ${line.kind} | ${line.exponent?.toFixed(2) ?? "-"} | ${line.ms.map((ms) => ms.toFixed(0)).join(" | ")} | ${line.ms[2] >= 50 ? line.timeExponent.toFixed(2) : "-"} |`,
  );
console.log("\nfive most expensive segments added after migration 57, at tier L:");
for (const line of lines
  .filter((entry) => Number(/^migration (\d+)$/.exec(entry.name)?.[1]) > 57)
  .sort((left, right) => right.ms[2] - left.ms[2])
  .slice(0, 5))
  console.log(`- ${line.name}: ${line.ms[2].toFixed(0)} ms, ${line.kind} in ${line.by}, exponent of time ${line.timeExponent.toFixed(2)}`);
process.exitCode = problems.length === 0 ? 0 : 1;
