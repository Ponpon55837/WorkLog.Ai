// Seeded sequences against the reference model, every reader, node, scope, range and page size after every step:
// `node docs/experiments/p20-adjacency/random-model.mjs [--seed N]`.
import assert from "node:assert/strict";
import { guarded } from "./guard.mjs";
import { ModelDriver } from "./model.mjs";
import { explain, firstFailure, seedsOf, sequence } from "./run.mjs";

const SEEDS = Array.from({ length: 8 }, (_, index) => index + 1);
const SMALL = { sessions: 16, count: 40 };
/** One Session with more than 200 links, among Sessions with a few. */
const HUB = { sessions: 240, count: 10, hubLinks: 215 };

await guarded(({ stage }) => {
  const tally = {};
  let steps = 0;
  for (const seed of seedsOf(SEEDS)) {
    const run = sequence(seed, SMALL);
    let writes = 0;
    // A title or a project name is no input of the projection: such a step writes no row.
    const onStep = (step, _accepted, driver) => {
      if (step.type === "retitle") assert.equal(driver.rowWrites(), writes, "a title change wrote a row");
      writes = driver.rowWrites();
    };
    const failure = firstFailure(new ModelDriver(), run, {
      tally,
      onStep,
      stage: (text) => stage(`seed ${seed}: ${text}`),
    });
    if (failure) throw new Error(`seed ${seed}: ${explain(() => new ModelDriver(), failure).text}`);
    steps += run.steps.length;
  }
  console.log(`small worlds: ${steps} changes; expected items compared per reader ${JSON.stringify(tally)}`);
  hub(stage);
});

function hub(stage) {
  const run = sequence(100, HUB);
  const driver = new ModelDriver();
  const hubId = run.start.find((step) => step.type === "addSession").id;
  const nodes = [
    hubId,
    ...run.start
      .filter((step) => step.type === "addSession")
      .slice(1, 9)
      .map(({ id }) => id),
  ];
  const failure = firstFailure(driver, run, { nodes, stage: (text) => stage(`hub: ${text}`) });
  if (failure) throw new Error(`hub: ${failure.message}`);
  const degrees = new Map();
  for (const link of driver.facts().links)
    if (link.removedAt === null)
      for (const id of [link.sessionId, link.relatedId]) degrees.set(id, (degrees.get(id) ?? 0) + 1);
  const others = [...degrees].filter(([id]) => id !== hubId).map(([, degree]) => degree);
  const upTo5 = driver.facts().sessions.filter(({ id }) => (degrees.get(id) ?? 0) <= 5).length;
  console.log(
    `hub world: ${driver.facts().sessions.length} Sessions, hub degree ${degrees.get(hubId)}, ${upTo5} with 0 to 5 links, next degree ${Math.max(...others)}`,
  );
}
