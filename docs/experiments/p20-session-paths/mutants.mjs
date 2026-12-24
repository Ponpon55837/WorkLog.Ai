/* Every wrong version must make `run.mjs` exit 1. */
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { fileURLToPath, URL } from "node:url";
import { FAULTS } from "./reference.mjs";

const run = fileURLToPath(new URL("./run.mjs", import.meta.url));
const started = performance.now();
let green = 0;
for (const fault of FAULTS) {
  const result = spawnSync(process.execPath, [run, "--fault", fault, "--rounds", "40"], {
    encoding: "utf8",
    timeout: 8_000,
  });
  const first = result.stdout.split("\n").find((line) => line.startsWith("FAIL "));
  const red = result.status === 1 && first !== undefined;
  if (!red) green += 1;
  console.log(`${red ? "red  " : "GREEN"} ${fault}: ${(first ?? `status ${result.status}`).slice(0, 150)}`);
}
console.log(`${FAULTS.length - green}/${FAULTS.length} red in ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(green === 0 ? 0 : 1);
