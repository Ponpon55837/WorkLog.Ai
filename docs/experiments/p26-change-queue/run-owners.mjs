// Evidence 1: the owners named by queue rows, derived again, equal a derivation from the facts, over the 36 hand
// written cases and the 24 seeded sequences of p20-record-refs.
// `WITHOUT=outstanding_item_events node run-owners.mjs` runs it as if that table had no map entry (must fail).
import console from "node:console";
import process from "node:process";
import { runCases } from "../p20-record-refs/run-cases.mjs";
import { firstDifference, generate } from "../p20-record-refs/sequences.mjs";
import { Driver } from "./queue-driver.mjs";

const results = runCases(Driver);
const failed = results.filter(({ problems }) => problems.length > 0);
for (const { name, problems } of failed.slice(0, 5))
  console.log(`FAIL case ${name}: ${problems[0].kind}: ${problems[0].detail}`);
console.log(`cases: ${results.length}, failed ${failed.length}`);

const seeds = Array.from({ length: 24 }, (_, index) => index + 1);
const broken = [];
for (const seed of seeds) {
  const found = firstDifference(Driver, generate({ seed, steps: 120 }), {});
  if (found) broken.push(`seed ${seed}, entry ${found.index}: ${found.problem.kind}`);
}
for (const line of broken.slice(0, 5)) console.log(`FAIL ${line}`);
console.log(`sequences: ${seeds.length}, failed ${broken.length}`);
process.exitCode = failed.length + broken.length > 0 ? 1 : 0;
