// node docs/experiments/exit-open-requests/run-product-sequences.mjs [--baseline] [--seed N] [--count N]
// The product over the same random step orders as the model; the smallest sequence that breaks each property.
import { ProductWorld } from "./product-world.mjs";
import { at, FLAGS, Report } from "./report.mjs";
import { breachesOf, generate, PROPERTIES, shrink, show } from "./sequences.mjs";

const first = Number(FLAGS.seed ?? 1);
const count = Number(FLAGS.count ?? (FLAGS.seed ? 1 : 60));
const report = new Report("product-sequences");

function run(seed, steps, only) {
  const world = new ProductWorld(seed);
  try {
    return breachesOf(world, steps, only);
  } finally {
    world.close();
  }
}

// One pass over the seeds; the first sequence that breaks a property is the one that is shrunk.
const bad = new Map();
let steps = 0;
for (let seed = first; seed < first + count; seed += 1) {
  at(`seed ${seed}`);
  const sequence = generate({ seed, steps: 30, legacy: false });
  steps += sequence.length;
  for (const [property, { index }] of run(seed, sequence)) {
    if (bad.has(property)) continue;
    const small = shrink(sequence.slice(0, index + 1), (candidate) => {
      at(`shrinking seed ${seed} for ${property}`);
      return run(seed, candidate, property).size > 0;
    });
    bad.set(property, `seed ${seed}, ${sequence.length} steps shrunk to ${small.length}:\n${show(small)}`);
  }
}
console.log(`${count} sequences, ${steps} steps`);
for (const property of PROPERTIES) report.check(property, !bad.has(property), bad.get(property));
report.finish();
