import { ABILITIES } from "./contract.mjs";

const { REBUILD, WALK, LIMIT } = ABILITIES;

/** items({ a: 1 }) is what a source lists. */
const items = (paths) => Object.entries(paths).map(([path, value]) => ({ path, value }));
export const source = (id, paths, more = {}) => ({ source: id, group: "g", voided: false, items: items(paths), ...more });

const OWNERS = ["s1", "s2", "s3", "s4", "s5", "s6"];

function settled(world, ...changes) {
  world.write({ group: "g", label: "X" }, ...changes);
  world.settle();
}

/** Six owners and one slice of either long job done: s1 passed. */
function begin(world, job) {
  settled(world, ...OWNERS.map((id) => source(id, { a: 1 })));
  if (job === "rebuild") world.worker.startRebuild();
  else {
    world.write({ group: "g", label: "Y" });
    world.step(); // covers the queue row: the walk stands before its first owner
  }
  world.step();
}

const position = (world, job) => (job === "rebuild" ? world.state().buildCursor : world.state().walks[0]?.position);

const long = [
  ["rebuild", [REBUILD]],
  ["walk", [WALK]],
];

const eachJob = (build) => long.flatMap(([job, needs]) => build(job).map((scenario) => ({ needs, ...scenario })));

export const scenarios = [
  ...eachJob((job) => [
    {
      id: `1-${job}`,
      title: `${job}: one owner per slice, two read ahead`,
      run(world) {
        settled(world, ...OWNERS.map((id) => source(id, { a: 1 })));
        if (job === "rebuild") {
          world.write(...OWNERS.map((id) => source(id, { a: 2, b: 1 })));
          world.worker.startRebuild(); // what was queued is dropped: only the enumeration can repair these owners
        } else world.write({ group: "g", label: "Y" });
      },
    },
    ...[
      ["passed", "s1"],
      ["next", "s3"],
      ["unread", "s6"],
    ].map(([where, id]) => ({
      id: `2-${job}-${where}`,
      title: `${job}: another connection changes an owner that is ${where}`,
      run(world) {
        begin(world, job);
        world.step();
        world.premise(position(world, job) === "s2", "the cursor stands at s2");
        world.write(source(id, { a: 9, z: 1 }));
      },
    })),
    {
      id: `3-${job}`,
      title: `${job}: a new owner below the cursor`,
      run(world) {
        begin(world, job);
        world.premise(position(world, job) === "s1", "the cursor stands at s1");
        world.write(source("s0", { n: 1 }));
      },
    },
  ]),
  ...[
    ["below", "a"],
    ["at", "c"],
    ["above", "e"],
  ].map(([where, owner]) => ({
    id: `4-${where}`,
    title: `a projected owner without facts, ${where} the first cursor`,
    limits: { units: 2 },
    needs: [REBUILD],
    run(world) {
      settled(world, ...["b", "d", "f"].map((id) => source(id, { a: 1 })));
      world.worker.startRebuild([{ owner, path: "gone", value: 1, label: "X" }]);
      world.step();
      const { buildCursor: cursor } = world.state();
      world.premise({ below: owner < cursor, at: owner === cursor, above: owner > cursor }[where], `cursor ${cursor}`);
    },
  })),
  {
    id: "5a",
    title: "one owner: same keys, one content changed among three",
    run(world) {
      settled(world, source("s1", { a: 1, b: 1, c: 1 }));
      world.write(source("s1", { a: 1, b: 2, c: 1 }));
    },
  },
  {
    id: "5b",
    title: "one owner: delete, insert, update and keep in one merge",
    run(world) {
      settled(world, source("s1", { a: 1, c: 1, e: 1, g: 1 }));
      world.write(source("s1", { b: 1, c: 2, e: 1, h: 1 }));
    },
  },
  {
    id: "5c",
    title: "one owner: written again unchanged",
    run(world) {
      settled(world, source("s1", { a: 1, b: 1 }));
      world.write(source("s1", { a: 1, b: 1 }));
    },
  },
  ...[
    ["added first", "s1", "s2"],
    ["removed first", "s2", "s1"],
  ].map(([order, to, from]) => ({
    id: `6-${order.split(" ")[0]}`,
    title: `a path moves between two sources in different slices, ${order}`,
    run(world) {
      settled(world, source(from, { x: 1, k: 1 }), source(to, { k: 1 }));
      world.write(source(from, { k: 1 }), source(to, { k: 1, x: 1 }));
      world.step();
      world.premise(world.state().queued === 1, "one of the two is still queued");
    },
  })),
  ...[
    ["X -> Y -> X", "X"],
    ["X -> Y -> Z", "Z"],
    ["X -> Y -> paused", null],
  ].map(([title, label], index) => ({
    id: `7${"abc"[index]}`,
    title: `the group changes again half way through its walk, ${title}`,
    needs: [WALK],
    run(world) {
      begin(world, "walk");
      world.step();
      world.step();
      world.premise(position(world, "walk") === "s3", "the walk stands at s3");
      world.write({ group: "g", label });
    },
  })),
  {
    id: "8a",
    title: "a source over K leaves its group incomplete and another group alone, then fits again",
    limits: { maxRows: 3 },
    needs: [LIMIT],
    run(world) {
      settled(world, { group: "h", label: "H" }, source("s1", { a: 1 }), source("s2", { a: 1 }, { group: "h" }));
      world.write(source("s1", { a: 1, b: 1, c: 1, d: 1 }));
      world.settle();
      world.premise(world.writer.snapshot().rows.every((row) => row.owner === "s2"), "only s2 has rows");
      world.write(source("s1", { a: 1, b: 1, c: 1 }));
    },
  },
  {
    id: "8b",
    title: "K counts distinct paths: six listed spellings of three paths fit K = 3",
    limits: { maxRows: 3 },
    needs: [LIMIT],
    run(world) {
      settled(world);
      world.write(source("s1", { a: 1, "./a": 2, "b/c": 1, "b//c": 1, "b\\c": 1, d: 1 }));
    },
  },
  {
    id: "8c",
    title: "an incompleteness mark whose source is gone",
    needs: [LIMIT, REBUILD],
    run(world) {
      settled(world, source("s1", { a: 1 }));
      world.worker.startRebuild([{ owner: "s2", marker: "g" }]);
    },
  },
  {
    id: "8d",
    title: "a voided source over K does not make its group incomplete",
    limits: { maxRows: 1 },
    needs: [LIMIT],
    run(world) {
      settled(world, source("s1", { a: 1, b: 1 }));
      world.write(source("s1", { a: 1, b: 1 }, { voided: true }));
    },
  },
];
