// node docs/experiments/exit-request-revival/run-model.mjs [--table T] [--seed N] [--count N]
// The one merge keeps every property of every table over random step orders, and a reopening stays possible under it.
import { shrink, show } from "../exit-open-requests/sequences.mjs";
import { ModelWorld, PROPOSED, RULES } from "./model.mjs";
import { at, chosen, FLAGS, Report } from "./report.mjs";
import { breachesOf, generate } from "./sequences.mjs";
import { TABLES } from "./tables.mjs";

const first = Number(FLAGS.seed ?? 1);
const count = Number(FLAGS.count ?? (FLAGS.seed ? 1 : 3000));
const report = new Report("model");

/** The first breach of each property over the seeds, shrunk; and what the sequences exercised. */
function search(table, rules) {
  const run = (steps, only) => breachesOf(table, new ModelWorld(table, rules), steps, only);
  const bad = new Map();
  let steps = 0;
  for (let seed = first; seed < first + count; seed += 1) {
    at(`seed ${seed}`);
    const sequence = generate(table, { seed, steps: 40 });
    steps += sequence.length;
    for (const property of run(sequence).keys()) {
      if (bad.has(property)) continue;
      const small = shrink(sequence, (candidate) => run(candidate, property).size > 0);
      bad.set(property, `seed ${seed}: ${JSON.stringify(run(small, property).get(property).detail)}\n${show(small)}`);
    }
  }
  return { bad, steps };
}

for (const name of chosen(Object.keys(TABLES))) {
  const { bad, steps } = search(TABLES[name], RULES);
  report.check(`${name}: ${count} sequences, ${steps} steps`, bad.size === 0, [...bad.entries()].join("\n"));
}

// A failed request is read again: it starts, the file from before the reopening does not stop it, and it can complete.
for (const name of chosen(["agent_review", "knowledge_candidate"])) {
  const steps = [
    { op: "create", on: "a", label: "r0", scope: "p1" },
    { op: "read", on: "a", label: "r0" },
    { op: "timeout", on: "a" },
    { op: "share", label: "r0", from: "a", to: "b" },
    { op: "read", on: "b", label: "r0" },
    { op: "import", from: "a", to: "b", strategy: "newer-wins", entry: "bundle" },
  ];
  const world = new ModelWorld(TABLES[name], RULES);
  const breaches = breachesOf(TABLES[name], world, steps);
  const [failed, reopened] = ["a", "b"].map((machine) => world.rows(machine)[0].status);
  report.check(`${name}: reopened after a failure`, failed === "failed" && reopened === "processing" && breaches.size === 0);
}

console.log("\nthe merge as proposed, on the same orders");
for (const name of chosen(Object.keys(TABLES))) {
  const { bad } = search(TABLES[name], PROPOSED);
  for (const [property, example] of bad) console.log(`  ${name}: ${property}, ${example}`);
  if (bad.size === 0) console.log(`  ${name}: nothing broken`);
  // What it breaks everywhere is the tie of two copies; only a report loses its completion.
  const loses = bad.has("published-is-completed");
  report.check(`proposed, ${name}: only a table that publishes loses it`, loses === (TABLES[name].publishes === true));
}
report.finish();
