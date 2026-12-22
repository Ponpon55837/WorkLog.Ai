import { createDriver } from "./reference-driver.mjs";
import { World } from "./harness.mjs";

// node mixed-versions.mjs
// An observation about the design itself, not a scenario a driver has to pass. Two live processes carry different code
// versions. "stored_version differs from mine, so restart the build" is true for both, each restart sets build_cursor to
// NULL, and each commit changes the other's data_version, so there is always a next attempt.
const ROUNDS = 200;

const driver = createDriver({});
const cases = [
  { name: "one slice is enough (U = B)", owners: driver.batch },
  { name: "one slice is not enough (U = B + 1)", owners: driver.batch + 1 },
];
let reproduced = true;
for (const { name, owners } of cases) {
  const world = new World({ driver });
  try {
    const facts = Array.from({ length: owners }, (_, index) => ({ id: index + 1, owner: `o${index}`, value: 1 }));
    world.settle([facts]);
    const sessions = [1, 2].map((codeVersion) => ({ codeVersion, session: world.open({ codeVersion }), current: 0 }));
    let commits = 0;
    for (let round = 0; round < ROUNDS; round += 1)
      for (const entry of sessions) {
        if (world.tick(entry.session).outcome === "committed") commits += 1;
        if (entry.session.readState().current) entry.current += 1;
      }
    console.log(`${name}: ${ROUNDS} rounds with no fact written, ${commits} slices committed`);
    for (const { codeVersion, current } of sessions)
      console.log(`  version ${codeVersion} was current after ${current} of its ${ROUNDS} ticks`);
    reproduced &&= commits >= 2 * ROUNDS - 1;
  } finally {
    await world.dispose();
  }
}
console.log(reproduced ? "reproduced: the pair never goes idle" : "not reproduced: this observation is out of date");
process.exitCode = reproduced ? 0 : 1;
