import path from "node:path";
import { pathToFileURL, URL } from "node:url";
import { crashScenarios, wakeScenarios } from "./scenarios.mjs";
import { runScenario } from "./harness.mjs";

// node verify.mjs [--only=wake|crash] [--driver=path/to/driver.mjs] [--without=step]
// Exit code: 0 every scenario passed, 1 something failed, 2 nothing failed but something is not covered.
const flags = new Map(process.argv.slice(2).map((flag) => flag.replace(/^--/, "").split("=")));
const suites = { wake: wakeScenarios, crash: crashScenarios };
const selected = flags.has("only") ? suites[flags.get("only")] : [...wakeScenarios, ...crashScenarios];
if (!selected) throw new Error(`--only takes ${Object.keys(suites).join(" or ")}`);
const module = flags.has("driver")
  ? pathToFileURL(path.resolve(flags.get("driver"))).href
  : new URL("reference-driver.mjs", import.meta.url).href;

const { createDriver } = await import(module);
const driver = createDriver({});
driver.steps.delete(flags.get("without"));
console.log(`driver: ${driver.name}, batch ${driver.batch}`);
const counts = { pass: 0, fail: 0, uncovered: 0 };
for (const scenario of selected) {
  const { status, code, detail } = await runScenario(scenario, { driver, module });
  counts[status] += 1;
  console.log(`${status.toUpperCase().padEnd(9)} ${scenario.id.padEnd(3)} ${scenario.title}`);
  if (detail) console.log(`              ${detail}`);
  if (code === "timeout") break; // whatever hangs once hangs again; do not wait for every scenario
}
console.log(`${counts.pass} passed, ${counts.fail} failed, ${counts.uncovered} not covered`);
process.exitCode = counts.fail > 0 ? 1 : counts.uncovered > 0 ? 2 : 0;
