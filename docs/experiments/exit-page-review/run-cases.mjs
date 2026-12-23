// node --no-warnings docs/experiments/exit-page-review/run-cases.mjs [--baseline]
// The fixed cases on the reference model, which must keep all of them, and on the product.
import { CASES } from "./cases.mjs";
import { ModelWorld } from "./model.mjs";
import { ProductWorld } from "./product.mjs";
import { at, Report } from "./report.mjs";
import { play } from "./sequences.mjs";

const report = new Report("cases");
const worlds = { model: async () => new ModelWorld(), product: () => ProductWorld.open(1) };
for (const [name, open] of Object.entries(worlds)) {
  for (const { name: title, steps, about, also = {} } of CASES) {
    at(`${name}: ${title}`);
    console.log(`\n${name}: ${title}`);
    const world = await open();
    const run = await play(world, steps);
    await world.close();
    const check = (what, holds, detail) => report.check(`${name}: ${title}: ${what}`, holds, detail);
    for (const property of about) check(property, !run.breaches.has(property), run.breaches.get(property)?.detail);
    for (const [what, holds] of Object.entries(also)) {
      const answer = holds(run);
      check(what, answer === true, answer);
    }
    const others = [...run.breaches].filter(([property]) => !about.includes(property));
    const text = others.map(([property, { detail }]) => `${property}: ${JSON.stringify(detail)}`).join("\n      ");
    check("no other property breaks", others.length === 0, text);
  }
}
report.finish();
