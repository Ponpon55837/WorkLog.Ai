// node docs/experiments/exit-open-requests/run-model.mjs [--seed N]
// The reference model keeps the contract over random step orders, from old databases and from new ones.
import { ModelWorld } from "./model-world.mjs";
import { Machine } from "./model.mjs";
import { at, FLAGS, Report } from "./report.mjs";
import { breachesOf, generate, shrink, show } from "./sequences.mjs";

const seeds = FLAGS.seed ? [Number(FLAGS.seed)] : Array.from({ length: 4000 }, (_, index) => index + 1);
const report = new Report("model");

for (const legacy of [false, true]) {
  const run = (steps, only) => breachesOf(new ModelWorld(Machine, legacy), steps, only);
  let bad;
  let steps = 0;
  for (const seed of seeds) {
    at(`seed ${seed}, legacy ${legacy}`);
    const sequence = generate({ seed, steps: 40, legacy });
    steps += sequence.length;
    const [property] = run(sequence).keys();
    if (property) {
      const small = shrink(sequence, (candidate) => run(candidate, property).size > 0);
      bad = `seed ${seed}: ${property}\n${show(small)}`;
      break;
    }
  }
  const from = legacy ? "old databases, upgraded on the way" : "new databases";
  report.check(`${from}: ${seeds.length} sequences, ${steps} steps`, bad === undefined, bad);
}
report.finish();
