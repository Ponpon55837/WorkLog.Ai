// node docs/experiments/p26-file-history/run-sequences.mjs [--driver reference|product] [--seed N] [--steps N]
// Without --seed: a fixed list of seeds. A failure prints the seed, the first difference and the shortest sequence.
import console from "node:console";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { ReferenceModel } from "./reference-model.mjs";
import { firstDifference, generate, shrink } from "./sequences.mjs";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { driver: { type: "string", default: "reference" }, seed: { type: "string" }, steps: { type: "string" } },
});
// A row limit of 40 lets the 5 <-> 60 file edits cross it; 800 is the contract's least, crossed by lists of 801.
const REFERENCE = [
  { maxRows: 40, bulk: 60, steps: 60 },
  { maxRows: 800, bulk: 801, steps: 40 },
];
// The built read has no row limit, one mode, and another path rule: only paths both rules agree on are used.
const PRODUCT = [{ maxRows: Infinity, bulk: 60, steps: 40, unicode: false, modes: ["key"] }];

async function runsOf(driver) {
  if (driver === "reference")
    return { seeds: 12, runs: REFERENCE, create: (config) => new ReferenceModel({ maxRows: config.maxRows }) };
  const { ProductDriver } = await import("./product-driver.mjs");
  return { seeds: 3, runs: PRODUCT, create: () => new ProductDriver() };
}

const { seeds, runs, create } = await runsOf(values.driver);
const list = values.seed ? [Number(values.seed)] : Array.from({ length: seeds }, (_, index) => index + 1);
for (const config of runs) {
  const steps = values.steps ? Number(values.steps) : config.steps;
  const started = performance.now();
  const stats = { steps: 0, lists: 0 };
  const writes = {};
  for (const seed of list) {
    const sequence = generate({ ...config, seed, steps });
    for (const { op } of sequence) writes[op] = (writes[op] ?? 0) + 1;
    const found = firstDifference(() => create(config), sequence, { ...config, stats });
    if (!found) continue;
    const { kind } = found.problem;
    const fails = (candidate) => firstDifference(() => create(config), candidate, config)?.problem.kind === kind;
    console.error(`FAIL seed ${seed}, step ${found.index}:`, found.problem);
    console.error("shortest sequence:", JSON.stringify(shrink(sequence.slice(0, found.index + 1), fails), null, 1));
    process.exitCode = 1;
    break;
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(
    `${values.driver}, K=${config.maxRows}, seeds ${list[0]}..${list.at(-1)}, ${steps} steps each: ` +
      `${stats.steps} steps, ${stats.lists} lists at 4 page sizes, ${process.exitCode ? "FAILED" : "0 differences"} (${seconds} s)`,
  );
  console.log(`  writes: ${JSON.stringify(writes)}`);
}
