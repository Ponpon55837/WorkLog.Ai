// node --no-warnings docs/experiments/exit-page-review/run-product-sequences.mjs [--baseline] [--seed N] [--count N]
// The product over the random step orders the model runs, and for each broken property the smallest order that breaks it.
// Every K4 breach is printed with its seed and its reason: what moved since the read, and what the write answered.
import { availableParallelism } from "node:os";
import { URL } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { ProductWorld, scratch } from "./product.mjs";
import { at, FLAGS, Report, stop } from "./report.mjs";
import { breachesOf, generate, PROPERTIES, shrink, show } from "./sequences.mjs";

async function run(seed, steps, only, drains) {
  const world = await ProductWorld.open(seed);
  try {
    return await breachesOf(world, steps, only, drains);
  } finally {
    await world.close();
  }
}

/** The first breach of each property, and every breach by seed. */
async function search(first, count) {
  const bad = new Map();
  for (let seed = first; seed < first + count; seed += 1) {
    at(`seed ${seed}`);
    const sequence = generate({ seed, steps: 30 });
    for (const [property, { index, every }] of await run(seed, sequence)) {
      const held = bad.get(property);
      const seeds = [...(held?.seeds ?? []), { seed, every }];
      // The breach that comes earliest is the shortest to shrink.
      bad.set(property, !held || index < held.index ? { property, seed, index, sequence, seeds } : { ...held, seeds });
    }
  }
  return bad;
}

async function shrunk({ property, seed, index, sequence }) {
  const breaches = (steps) => run(seed, steps, property, index === sequence.length);
  const small = await shrink(sequence.slice(0, index + 1), async (steps) => (await breaches(steps)).size > 0);
  return `seed ${seed}: ${JSON.stringify((await breaches(small)).get(property).detail)}\n${show(small)}`;
}

const reasons = ({ property, seeds }) =>
  property.startsWith("K4")
    ? seeds.flatMap(({ seed, every }) =>
        every.map(({ index, detail }) => `\n      seed ${seed}, step ${index}: ${JSON.stringify(detail)}`),
      )
    : [`\n      seeds ${seeds.map(({ seed }) => seed).join(", ")}`];

/** One queue of breaches, a worker per processor. */
async function shrinkAll(breaches) {
  const queue = [...breaches];
  const texts = new Map();
  const lane = async () => {
    for (let breach = queue.shift(); breach; breach = queue.shift()) {
      at(`shrinking seed ${breach.seed} for ${breach.property}`);
      const text = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { breach, scratch }, argv: [] });
        worker.once("message", resolve);
        worker.once("error", reject);
        worker.once("exit", (code) => reject(new Error(`A shrinking worker left with ${code}.`)));
      });
      texts.set(breach.property, text);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, lane));
  return texts;
}

if (isMainThread) {
  const count = Number(FLAGS.count ?? (FLAGS.seed ? 1 : 40));
  const report = new Report("product-sequences");
  const bad = await search(Number(FLAGS.seed ?? 1), count);
  const texts = await shrinkAll(bad.values());
  console.log(`${count} sequences`);
  for (const property of PROPERTIES) {
    const found = bad.get(property);
    report.check(
      property,
      !found,
      found &&
        `${found.seeds.length} of ${count} sequences${reasons(found).join("")}\n      smallest: ${texts.get(property)}`,
    );
  }
  report.finish();
} else {
  parentPort.postMessage(await shrunk(workerData.breach));
  stop();
}
