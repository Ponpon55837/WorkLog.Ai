// node docs/experiments/p20-record-refs/run-sequences.mjs [--driver reference] [--seed N] [--steps N]
// Without --seed: seeds 1..24. A failure prints the seed, the first difference and the shortest sequence.
// Exit code: 0 no difference, 1 a difference, 2 something the driver does not support.
import console from "node:console";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { parseArgs } from "node:util";
import { Unsupported } from "./check.mjs";
import { firstDifference, generate, shrink } from "./sequences.mjs";

const { values } = parseArgs({
  options: {
    driver: { type: "string", default: "reference" },
    seed: { type: "string" },
    steps: { type: "string", default: "120" },
  },
});
const { Driver } = await import(`./${values.driver}-driver.mjs`);
const seeds = values.seed ? [Number(values.seed)] : Array.from({ length: 24 }, (_, index) => index + 1);
const stats = {};
const checks = { step: 0, check: 0, walk: 0, write: 0 };
const started = performance.now();
try {
  for (const seed of seeds) {
    const sequence = generate({ seed, steps: Number(values.steps) });
    for (const entry of sequence) checks[entry.do] += 1;
    const found = firstDifference(Driver, sequence, stats);
    if (!found) continue;
    const fails = (steps) => firstDifference(Driver, steps)?.problem.kind === found.problem.kind;
    console.log(`FAIL seed ${seed}, entry ${found.index}: ${found.problem.kind}: ${found.problem.detail}`);
    console.log(`shortest: ${JSON.stringify(shrink(sequence.slice(0, found.index + 1), fails))}`);
    process.exitCode = 1;
    break;
  }
} catch (error) {
  if (!(error instanceof Unsupported)) throw error;
  console.log(`未涵蓋: ${error.message}`);
  process.exitCode = 2;
}
const seconds = ((performance.now() - started) / 1000).toFixed(1);
const verdict = { 1: "FAILED", 2: "not covered" }[process.exitCode] ?? "0 differences";
console.log(
  `${values.driver}, seeds ${seeds[0]}..${seeds.at(-1)}, ${values.steps} entries each: ${verdict} (${seconds} s)`,
);
console.log(`  entries: ${JSON.stringify(checks)}`);
console.log(`  facts written: ${JSON.stringify(stats)}`);
