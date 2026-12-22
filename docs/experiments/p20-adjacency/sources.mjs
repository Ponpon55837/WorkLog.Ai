// One link touched by several triggers of one change: the rows are the same in every order of the triggers, with a
// trigger handled twice, and as touched once (rebuilt from nothing): `node docs/experiments/p20-adjacency/sources.mjs`.
import assert from "node:assert/strict";
import { guarded } from "./guard.mjs";
import { AdjacencyModel, ModelDriver, SOURCES } from "./model.mjs";
import { applyStep, seedsOf, sequence } from "./run.mjs";
import { truth } from "./truth.mjs";

const SEEDS = Array.from({ length: 30 }, (_, index) => index + 1);
const [L, S, P] = SOURCES;
/** Every order of the three triggers, and three in which a trigger is handled again. */
const ORDERS = [
  [L, S, P],
  [L, P, S],
  [S, L, P],
  [S, P, L],
  [P, L, S],
  [P, S, L],
  [S, P, S, L],
  [P, S, P, L],
  [L, S, P, L, S, P],
];

const contents = (model) => JSON.stringify([...model.rows].sort(([a], [b]) => (a < b ? -1 : 1)));
const table = (model) => model.page({ reader: "table" }, undefined, Infinity).items;

/** B's project is resumed and B is voided in one change, so two triggers touch the one link. */
function byHand() {
  for (const order of ORDERS) {
    const driver = new ModelDriver();
    driver.apply([
      { type: "addProject", id: "p" },
      { type: "addProject", id: "q" },
      { type: "addSession", id: "A", projectId: "p", completedAt: "2026-03-01T00:00:00.000Z" },
      { type: "addSession", id: "B", projectId: "q", completedAt: "2026-03-02T00:00:00.000Z" },
      { type: "link", from: "A", to: "B", relation: "continues" },
      { type: "project", id: "q", status: "paused" },
    ]);
    // Arrival numbers: A 1, B 2, the link 3. Only the row about A is left: B's project is paused.
    assert.deepEqual(table(driver.model), ["B|continued_by|3|A|0"]);
    driver.apply(
      [
        { type: "project", id: "q", status: "tracked" },
        { type: "void", id: "B", voided: true },
      ],
      order,
    );
    assert.deepEqual(table(driver.model), ["A|continues|3|B|1", "B|continued_by|3|A|0"], order.join(" "));
  }
  console.log(`pass by hand in ${ORDERS.length} orders`);
}

await guarded(({ stage }) => {
  byHand();
  let changes = 0;
  let shared = 0;
  for (const seed of seedsOf(SEEDS)) {
    const { start, steps } = sequence(seed, { sessions: 16, count: 60 });
    const drivers = ORDERS.map(() => new ModelDriver());
    for (const [index, step] of [...start, ...steps].entries()) {
      stage(`seed ${seed}, step ${index + 1}: ${JSON.stringify(step).slice(0, 200)}`);
      const before = drivers[0].facts();
      drivers.forEach((driver, place) => applyStep(driver, step, ORDERS[place]));
      const after = drivers[0].facts();
      const seen = SOURCES.map((source) => drivers[0].model.touched(source, before, after));
      const touched = new Set(seen.flatMap((ids) => [...ids]));
      shared += [...touched].filter((id) => seen.filter((ids) => ids.has(id)).length > 1).length;
      const once = new AdjacencyModel();
      once.absorb(after, ["links"]);
      const expected = contents(once);
      drivers.forEach(({ model }, place) =>
        assert.equal(contents(model), expected, `seed ${seed}, step ${index + 1}, order ${ORDERS[place].join(" ")}`),
      );
      assert.deepEqual(table(once), truth(after, { reader: "table" }));
      changes += 1;
    }
  }
  assert.ok(shared > 0, "no link was touched by two triggers");
  console.log(
    `${changes} changes in ${ORDERS.length} orders; ${shared} times a link was touched by more than one trigger`,
  );
});
