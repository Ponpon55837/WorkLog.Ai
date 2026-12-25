// node run-model.mjs [reports] [seed]: the prototype against the truth. Exit code 1 on a difference.
import * as prototype from "./render.mjs";
import { check } from "./check.mjs";
import { randomReport } from "./worlds.mjs";

const [count = 5000, seed = 1] = process.argv.slice(2).map(Number);
const result = check(prototype, count, seed);
console.log(`${result.wrong ? "RED" : "GREEN"} ${result.reports} reports, ${result.lines} lines: ${result.wrong ?? "0 differences"}`);
process.exitCode = result.wrong ? 1 : 0;

// Leaving the source ids out later is one decision: nothing but the closing lines may change.
let changed = 0;
for (let index = 0; index < 500; index += 1) {
  const { report, snapshots } = randomReport(index);
  const risks = prototype.riskFacts(report.sessions, snapshots);
  for (const language of ["zh-TW", "en-US"]) {
    const listed = prototype.toMarkdown(report, risks, language);
    const omitted = prototype.toMarkdown(report, risks, language, { omitSourceIds: true });
    const closing = listed.lastIndexOf("---\n\n");
    if (omitted !== listed.slice(0, closing)) changed += 1;
  }
}
console.log(`${changed ? "RED" : "GREEN"} without source ids: ${changed} of 1000 differ elsewhere`);
if (changed) process.exitCode = 1;
