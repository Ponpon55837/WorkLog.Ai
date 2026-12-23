import { driverOf, flagsOf, runScenario } from "./harness.mjs";
import { scenarios } from "./scenarios.mjs";

// node verify.mjs [--driver=path/to/driver.mjs] [--without=ability]
// Exit code: 0 every scenario passed, 1 something failed, 2 nothing failed but something is not covered.
const flags = flagsOf();
const driver = await driverOf(flags);
driver.abilities.delete(flags.get("without"));
console.log(`driver: ${driver.name}`);
const counts = { pass: 0, fail: 0, uncovered: 0 };
for (const scenario of scenarios) {
  const { status, detail } = runScenario(scenario, driver);
  counts[status] += 1;
  console.log(`${status.toUpperCase().padEnd(9)} ${scenario.id.padEnd(17)} ${scenario.title}`);
  if (detail) console.log(`          ${detail}`);
}
console.log(`${counts.pass} passed, ${counts.fail} failed, ${counts.uncovered} not covered`);
process.exitCode = counts.fail > 0 ? 1 : counts.uncovered > 0 ? 2 : 0;
