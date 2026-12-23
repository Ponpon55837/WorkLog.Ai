// node docs/experiments/exit-request-revival/run-product-sequences.mjs --table T [--baseline] [--seed N] [--count N]
// The product over the random step orders of the model; the smallest sequence that breaks each property. One table per
// run, so each run stays short and the four can run side by side.
import { shrink, show } from "../exit-open-requests/sequences.mjs";
import { at, FLAGS, Report, TABLE_NAME } from "./report.mjs";
import { breachesOf, generate, PROPERTIES } from "./sequences.mjs";
import { TABLES } from "./tables.mjs";
import { ProductWorld } from "./world.mjs";

const table = TABLES[TABLE_NAME];
if (!table || TABLE_NAME === "metadata_backfill")
  throw new Error("--table names one of the four tables of this folder.");
// Forty orders keep a run under a minute, and 61 to 100 with 22 (two open candidate requests in one project) reach every
// property these tables are known to break.
const range = (from, length) => Array.from({ length }, (_, index) => from + index);
const seeds = FLAGS.seed
  ? range(Number(FLAGS.seed), Number(FLAGS.count ?? 1))
  : [22, ...range(61, Number(FLAGS.count ?? 40))];
const report = new Report("product-sequences");

function run(seed, steps, only) {
  const world = new ProductWorld(table, seed);
  try {
    return breachesOf(table, world, steps, only);
  } finally {
    world.close();
  }
}

// One pass over the seeds; the first sequence that breaks a property is the one that is shrunk.
const bad = new Map();
let steps = 0;
for (const seed of seeds) {
  at(`seed ${seed}`);
  const sequence = generate(table, { seed, steps: 25 });
  steps += sequence.length;
  for (const [property, { index }] of run(seed, sequence)) {
    if (bad.has(property)) continue;
    const small = shrink(sequence.slice(0, index + 1), (candidate) => {
      at(`shrinking seed ${seed} for ${property}`);
      return run(seed, candidate, property).size > 0;
    });
    const { detail } = run(seed, small, property).get(property);
    bad.set(property, `seed ${seed}, shrunk to ${small.length} steps: ${JSON.stringify(detail)}\n${show(small)}`);
  }
}
console.log(`${TABLE_NAME}: ${seeds.length} sequences, ${steps} steps`);
for (const property of PROPERTIES) {
  if (property === "one-open-per-scope" && !table.oneOpen)
    report.uncovered(property, "the product has no such contract");
  else if (property === "published-is-completed" && !table.publishes) continue;
  else report.check(property, !bad.has(property), bad.get(property));
}
report.finish();
