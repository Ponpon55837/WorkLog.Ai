// Seeded sequences against the product's own writes and reads; after every step its five readers must give the oracle's
// answer from the product's own tables: `node docs/experiments/p20-adjacency/random-product.mjs [--seed N]`.
// The model follows the same tables, so it is also held to facts a real import or deletion makes.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AdjacencyModel } from "./model.mjs";
import { firstDifference, queriesOf } from "./check.mjs";
import { guarded } from "./guard.mjs";
import { ProductDriver } from "./product-driver.mjs";
import { check, explain, firstFailure, seedsOf, sequence } from "./run.mjs";

const SEEDS = [1, 2, 3, 4, 5, 6];
const SMALL = { sessions: 14, count: 36 };
const HUB = { sessions: 225, count: 6, hubLinks: 210 };

await guarded(({ directory, stage }) => {
  let opened = 0;
  const open = () => {
    opened += 1;
    const root = join(directory, String(opened));
    mkdirSync(root);
    return new ProductDriver(root);
  };
  const tally = {};
  const applied = {};
  const onStep = (step, accepted) => {
    for (const [index, { type }] of (step.type === "transaction" ? step.steps : [step]).entries()) {
      applied[type] ??= { accepted: 0, refused: 0 };
      applied[type][accepted[index] ? "accepted" : "refused"] += 1;
    }
  };
  for (const seed of seedsOf(SEEDS)) {
    const driver = open();
    const model = new AdjacencyModel();
    try {
      const failure = firstFailure(driver, sequence(seed, SMALL), {
        streams: true,
        rotate: true,
        tally,
        stage: (text) => stage(`seed ${seed}: ${text}`),
        onStep: (step, accepted) => {
          onStep(step, accepted);
          const difference = modelDifference(model, driver.facts());
          if (difference) throw new Error(`seed ${seed}: model over the product's tables: ${difference}`);
        },
      });
      if (failure) {
        stage(`seed ${seed}: shortening`);
        throw new Error(`seed ${seed}: ${explain(open, failure, { streams: true }, 60).text}`);
      }
      const last = check(driver, { streams: true });
      if (last) throw new Error(`seed ${seed}, end state: ${last}`);
      limitedSupplements(driver);
    } finally {
      driver.close();
    }
  }
  console.log(`steps ${JSON.stringify(applied)}`);
  console.log(`expected items compared per reader ${JSON.stringify(tally)}`);
  hub(open, stage);
});

function modelDifference(model, facts) {
  model.absorb(facts);
  const driver = { name: "model", supports: () => true, page: (...query) => model.page(...query) };
  const nodes = facts.sessions.map(({ id }) => id);
  const queries = queriesOf(facts, { nodes, projects: [], ranges: [{ from: "2026-03-03", to: "2026-03-04" }] });
  return firstDifference(driver, facts, queries, [7]);
}

/** As the product calls it, a supplement read stops early: what it holds is the start of the whole answer. */
function limitedSupplements(driver) {
  for (const { id } of driver.facts().sessions) {
    if (driver.store.getSessionById(id).voided) continue;
    const whole = driver.supplement({ node: id });
    if (whole.length === 0) continue;
    for (const [index, relation] of ["parent", "related"].entries()) {
      const read = driver.supplementRead(id, [])[index].items.map((item) => `${relation} ${item.id}`);
      const same = whole.filter((item) => item.startsWith(`${relation} `)).slice(0, read.length);
      if (JSON.stringify(read) !== JSON.stringify(same))
        throw new Error(`limited supplement of ${id}: ${read} / ${same}`);
    }
  }
}

function hub(open, stage) {
  const driver = open();
  try {
    const run = sequence(100, HUB);
    const ids = run.start.filter((step) => step.type === "addSession").map(({ id }) => id);
    const failure = firstFailure(driver, run, {
      streams: true,
      rotate: true,
      nodes: ids.slice(0, 6),
      stage: (text) => stage(`hub: ${text}`),
    });
    if (failure) throw new Error(`hub: ${failure.message}`);
    const degree = driver
      .facts()
      .links.filter((link) => link.removedAt === null && [link.sessionId, link.relatedId].includes(ids[0])).length;
    console.log(`hub world: ${run.steps.length} changes, hub degree ${degree}`);
  } finally {
    driver.close();
  }
}
