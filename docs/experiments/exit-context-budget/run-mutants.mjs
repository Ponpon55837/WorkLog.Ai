// node --no-warnings docs/experiments/exit-context-budget/run-mutants.mjs [--seed 20260101]
// Eleven ways to get the builder wrong. Each must break the property it is about, on the same worlds the model passes,
// and its smallest world is printed. The control is the model with no defect.
import { describe, exhaustive, randomFrom, randomWorld, shrink } from "./generate.mjs";
import { buildContext, viewOf } from "./model.mjs";
import { at, FLAGS, Report } from "./report.mjs";
import { breachesOf } from "./truth.mjs";

const TRUNCATED = "truncated exactly when something shown is cut or an item is missing";
const COUNTED = "every source is listed or counted as unlisted";
const MUTANTS = {
  "constant quota": "answer at most B",
  "server not counted": "answer at most B",
  "K not counted": "answer at most B",
  "separators not counted": "answer at most B",
  "text measured in units": "answer at most B",
  "summary only without workSummary": "three empty sections give a summary preview",
  "title cut not marked": TRUNCATED,
  "title cut by units splits a pair": "shown text is the stored text or a cut of it",
  "wide id dropped uncounted": COUNTED,
  "sources past the tenth uncounted": COUNTED,
  "divides by n = 0": "the quota is a finite number",
};

const report = new Report("run-mutants");
const random = randomFrom(Number(FLAGS.seed ?? 20_260_101));
const worlds = [...exhaustive()].concat(Array.from({ length: 500 }, () => randomWorld(random)));
const found = (world, defect) => breachesOf({ sources: world.sources }, viewOf(buildContext(world, { defect })));

at("control");
report.check("control: no defect, no red property", !worlds.some((world) => found(world).length > 0));
for (const [defect, property] of Object.entries(MUTANTS)) {
  at(defect);
  const breaks = (world) => found(world, defect).some(([name]) => name === property);
  const first = worlds.find(breaks);
  report.check(`mutant "${defect}" breaks "${property}"`, first !== undefined, "no world showed it");
  if (!first) continue;
  const smallest = shrink(first, breaks);
  const breach = found(smallest, defect).find(([name]) => name === property);
  console.log(`            red: ${breach.join(": ")}\n            ${describe(smallest)}`);
}
report.finish();
