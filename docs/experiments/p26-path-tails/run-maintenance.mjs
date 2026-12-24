// node docs/experiments/p26-path-tails/run-maintenance.mjs [--seeds=10] [--steps=50] [--from=1]
import { flag } from "./flags.mjs";
import { performance } from "node:perf_hooks";
import console from "node:console";
import process from "node:process";
import { attach, settings } from "./tails.mjs";
import { runSequence } from "./maintenance.mjs";

const number = (name, otherwise) => Number(flag(name, otherwise));
const [seeds, steps, from] = [number("seeds", 10), number("steps", 50), number("from", 1)];
attach();
let failed = false;
for (const mode of ["code", "trigger"]) {
  settings.mode = mode;
  const started = performance.now();
  const ran = {};
  let rows = 0;
  for (let seed = from; seed < from + seeds; seed += 1) {
    const result = runSequence({ seed, steps, mode });
    for (const [name, count] of Object.entries(result.ran)) ran[name] = (ran[name] ?? 0) + count;
    rows += result.rows ?? 0;
    if (result.failure) {
      failed = true;
      console.log(`${mode}: FAILED ${result.failure}`);
    }
  }
  console.log(`${mode}: ${seeds} sequences of ${steps}, ${rows} table rows at the ends; ${JSON.stringify(ran)}`);
  console.log(`  time ${((performance.now() - started) / 1000).toFixed(1)} s`);
}
process.exitCode = failed ? 1 : 0;
