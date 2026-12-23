// node docs/experiments/exit-page-review/run-model.mjs [--seed N] [--count N]
// The reference model keeps every property over random step orders, so the decided behaviour can hold all at once.
import { ModelWorld } from "./model.mjs";
import { at, FLAGS, Report } from "./report.mjs";
import { breachesOf, generate, PROPERTIES, shrink, show } from "./sequences.mjs";

const first = Number(FLAGS.seed ?? 1);
const count = Number(FLAGS.count ?? (FLAGS.seed ? 1 : 4000));
const report = new Report("model");
const run = (steps, only) => breachesOf(new ModelWorld(), steps, only);
const bad = new Map();
for (let seed = first; seed < first + count; seed += 1) {
  at(`seed ${seed}`);
  const sequence = generate({ seed, steps: 45 });
  for (const [property, breach] of await run(sequence)) {
    if (bad.has(property)) continue;
    const small = await shrink(sequence, async (steps) => (await run(steps, property)).size > 0);
    bad.set(property, `seed ${seed}: ${JSON.stringify(breach.detail)}, shrunk to\n${show(small)}`);
  }
}
console.log(`${count} sequences`);
for (const property of PROPERTIES) report.check(property, !bad.has(property), bad.get(property));
report.finish();
