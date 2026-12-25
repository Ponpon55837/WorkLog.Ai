// node run-sequences.mjs [--from N] [--count N]
import console from "node:console";
import process from "node:process";
import { parseArgs } from "node:util";
import { runSequence } from "./checks.mjs";

const given = parseArgs({ options: { from: { type: "string", default: "1" }, count: { type: "string", default: "100" } } }).values;
const from = Number(given.from);
const count = Number(given.count);
const total = { searches: 0, cut: 0, openings: 0, inherited: 0, rows: 0 };
let failed = 0;
for (let seed = from; seed < from + count; seed += 1) {
  const { failures, counts } = runSequence(seed);
  for (const key of Object.keys(total)) total[key] += counts[key];
  if (failures.length > 0) {
    failed += 1;
    console.error(`seed ${seed}: ${failures[0]}`);
  }
}
console.log(`seeds ${from}-${from + count - 1}: ${failed} differ; ${JSON.stringify(total)}`);
process.exitCode = failed > 0 ? 1 : 0;
