import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

/*
 * node docs/experiments/exit-upgrade-time/ci-history.mjs
 *
 * The tier L upgrades CI already measured (results/ci-reports.json, taken from the `upgrade-report-l` artifacts of the
 * runs it names): what the two variants took at each schema, how much two runs of one schema differ, and whether 59 s
 * and 100 to 107 s can be the same file. The rule reads the medians; the check reads every run on its own.
 */
const reports = JSON.parse(readFileSync(fileURLToPath(new URL("./results/ci-reports.json", import.meta.url)), "utf8"));
const median = (values) => [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];
const seconds = (ms) => (ms / 1000).toFixed(1);
const plain = (report, variant) => median(report[variant].plainMs);

console.log(`${reports.length} runs, ${reports[0].at.slice(0, 10)} to ${reports.at(-1).at.slice(0, 10)}\n`);
console.log("| schema | runs | T plain s (min–max) | W plain s (min–max) | T migrations after 57, s | W migrations after 57, s | T open s (min–max) |\n| ---: | ---: | --- | --- | ---: | ---: | --- |");
for (const schema of [...new Set(reports.map((report) => report.schema))].sort((a, b) => a - b)) {
  const runs = reports.filter((report) => report.schema === schema);
  const range = (values) => `${seconds(Math.min(...values))}–${seconds(Math.max(...values))}`;
  const after = (variant) => seconds(median(runs.map((run) => run[variant].after57Ms)));
  console.log(
    `| ${schema} | ${runs.length} | ${range(runs.map((run) => plain(run, "T")))} | ${range(runs.map((run) => plain(run, "W")))} | ${after("T")} | ${after("W")} | ${range(runs.map((run) => run.T.openMs))} |`,
  );
}
const problems = [];
const slower = reports.filter((report) => plain(report, "W") <= plain(report, "T"));
if (slower.length > 0) problems.push(`W is not the slower variant in ${slower.length} runs`);
const within = (variant, from, to) => reports.filter((report) => report[variant].plainMs.some((ms) => ms >= from && ms < to));
console.log(`\nW takes longer than T in ${reports.length - slower.length} of ${reports.length} runs, x ${median(reports.map((report) => plain(report, "W") / plain(report, "T"))).toFixed(2)} (median)`);
console.log(`a plain run of 58 to 60 s: ${within("T", 58_000, 60_000).length} runs of T, ${within("W", 58_000, 60_000).length} of W`);
console.log(`a plain run of 100 to 108 s: ${within("T", 100_000, 108_000).length} runs of T, ${within("W", 100_000, 108_000).length} of W`);
if (within("T", 100_000, 108_000).length > 0 || within("W", 58_000, 60_000).length > 0)
  problems.push("one variant holds both numbers");
// The mistake: T's schema 57 time against W's time now, as if they were one file.
const at = (schema, variant) => median(reports.filter((report) => report.schema === schema).map((report) => plain(report, variant)));
const now = Math.max(...reports.map((report) => report.schema));
const grew = (from, to) => at(now, to) / at(57, from);
console.log(`schema 57 to ${now}: T x ${grew("T", "T").toFixed(2)}, W x ${grew("W", "W").toFixed(2)}; T against W (the mistake) x ${grew("T", "W").toFixed(2)}`);
console.log(problems.length === 0 ? "ok" : `FAIL: ${problems.join("; ")}`);
process.exitCode = problems.length === 0 ? 0 : 1;
