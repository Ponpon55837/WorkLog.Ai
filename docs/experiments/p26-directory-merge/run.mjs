// Reruns everything, one script at a time, and keeps each output under results/. `node run.mjs` (Node 26.8 or newer);
// `node run.mjs --large` adds the 10-million-row cells.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const runs = [
  ["correct", "run-correct.mjs"],
  ...["10", "100", "1000", "10000", "extra", "checks"].map((what) => [what, "run-measure.mjs", what]),
  ...(process.argv.includes("--large") ? [["large", "run-measure.mjs", "large"]] : []),
];
mkdirSync(here("results/"), { recursive: true });
for (const [name, script, ...rest] of runs) {
  const start = Date.now();
  const run = spawnSync(process.execPath, [here(script), ...rest], { encoding: "utf8", maxBuffer: 1 << 26 });
  writeFileSync(here(`results/${name}.txt`), run.stdout + run.stderr);
  console.log(`${name}: exit ${run.status}, ${((Date.now() - start) / 1000).toFixed(1)} s`);
  if (run.status !== 0) process.exitCode = 1;
}
