// node docs/experiments/exit-request-revival/run-model.mjs [--table T] [--seed N] [--count N]
// The one merge keeps every property of every table over random step orders, from new databases and, for the two tables
// the upgrade consolidates, from old ones; and a reopening stays possible under it.
import { shrink, show } from "../exit-open-requests/sequences.mjs";
import { ModelWorld, RULES } from "./model.mjs";
import { at, chosen, FLAGS, Report } from "./report.mjs";
import { breachesOf, generate } from "./sequences.mjs";
import { TABLES } from "./tables.mjs";

const first = Number(FLAGS.seed ?? 1);
const count = Number(FLAGS.count ?? (FLAGS.seed ? 1 : 3000));
const report = new Report("model");

/** The first breach of each property over the seeds, shrunk; and what the sequences exercised. */
function search(table, legacy) {
  const run = (steps, only) => breachesOf(table, new ModelWorld(table, RULES, legacy), steps, only);
  const bad = new Map();
  let steps = 0;
  for (let seed = first; seed < first + count; seed += 1) {
    at(`seed ${seed}`);
    const sequence = generate(table, { seed, steps: 40, legacy });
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
  for (const legacy of TABLES[name].consolidated ? [false, true] : [false]) {
    const { bad, steps } = search(TABLES[name], legacy);
    const from = legacy ? "old databases, upgraded on the way" : "new databases";
    report.check(`${name}, ${from}: ${count} sequences, ${steps} steps`, bad.size === 0, [...bad.entries()].join("\n"));
  }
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
  report.check(
    `${name}: reopened after a failure`,
    failed === "failed" && reopened === "processing" && breaches.size === 0,
  );
}

report.finish();
