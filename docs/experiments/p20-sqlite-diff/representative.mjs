import { ABILITIES } from "./contract.mjs";
import { driverOf, flagsOf, runIn } from "./harness.mjs";

// The smallest case worth reading. Start with O = {a:1, c:1} projected and D1 = {b:1, c:1} as the facts. The first
// slice deletes a and commits. Then another connection makes the facts D2 = {a:2, b:1}. At rest P must be D2.
//
// node representative.mjs [--driver=path] [--fault=name]     with a fault, e.g. --fault=walked-is-done, it shows how the case goes wrong
const O = { a: 1, c: 1 };
const D1 = { b: 1, c: 1 };
const D2 = { a: 2, b: 1 };

/** a, b and c are three sources with one path each, so they are three owners in three slices. */
const asOwners = {
  facts: (values) =>
    ["a", "b", "c"].map((id) =>
      id in values
        ? { source: id, group: "g", voided: false, items: [{ path: "p", value: values[id] }] }
        : { source: id, removed: true },
    ),
  read: (rows) => rows.map((row) => `${row.owner}:${row.value}`),
};

/** a, b and c are three paths of one source, so each derivation reads and writes all of them in one transaction. */
const asPaths = {
  facts: (values) => [
    {
      source: "s",
      group: "g",
      voided: false,
      items: Object.entries(values).map(([path, value]) => ({ path, value })),
    },
  ],
  read: (rows) => rows.map((row) => `${row.path}:${row.value}`),
};

const text = (values) => Object.entries(values).map(([key, value]) => `${key}:${value}`);

function play(world, { facts, read }, { rebuild, afterFirst }) {
  const show = (what) => {
    const projected = read(world.writer.snapshot().rows).join(" ");
    console.log(`  ${what.padEnd(44)} P = {${projected}}`);
    return projected;
  };
  world.write({ group: "g", label: "X" }, ...facts(O));
  world.settle();
  show("O projected");
  world.write(...facts(D1));
  if (rebuild) world.worker.startRebuild();
  show(`facts are D1 = {${text(D1).join(" ")}}`);
  world.step();
  const first = show("first slice committed");
  world.premise(first === afterFirst, `after the first slice P should be {${afterFirst}}`);
  world.write(...facts(D2));
  show(`other connection: facts are D2 = {${text(D2).join(" ")}}`);
  for (let slice = 2; world.step().outcome === "committed"; slice += 1) show(`slice ${slice} committed`);
  world.settle();
  if (show("at rest") !== text(D2).join(" ")) throw new Error("P is not D2");
}

const driver = await driverOf(flagsOf());
const cases = [
  ["owner keys, three slices of the queue", asOwners, { rebuild: false, afterFirst: "c:1" }],
  ["owner keys, a rebuild enumerating owners(F) ∪ owners(P)", asOwners, { rebuild: true, afterFirst: "c:1" }],
  ["path keys of one owner, two whole derivations", asPaths, { rebuild: false, afterFirst: "b:1 c:1" }],
];
let failed = false;
for (const [title, shape, expected] of cases) {
  console.log(title);
  const { status, detail } = runIn(driver, { units: 1 }, (world) => {
    if (expected.rebuild) world.need(ABILITIES.REBUILD);
    play(world, shape, expected);
  });
  console.log(`  ${status}${detail ? `: ${detail}` : ""}`);
  failed ||= status !== "pass";
}
process.exitCode = failed ? 1 : 0;
