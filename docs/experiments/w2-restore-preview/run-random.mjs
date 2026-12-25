// node docs/experiments/w2-restore-preview/run-random.mjs [--from=1] [--count=150]
// Each history is one whole restore; run several ranges side by side.
import process from "node:process";
import { option } from "./options.mjs";
import { play } from "./histories.mjs";

const from = Number(option("from") ?? 1);
const count = Number(option("count") ?? 150);
const outcomes = {};
let bad = 0;
let nonzero = 0;
for (let seed = from; seed < from + count; seed += 1) {
  const { problems, outcome, truth } = play(seed);
  outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  if (truth.onlyCurrent || truth.onlyBackup || truth.stateChanged) nonzero += 1;
  if (problems.length) {
    bad += 1;
    console.log(`seed ${seed}: ${problems.join("; ")}`);
  }
}
console.log(`${count} histories from ${from}, ${nonzero} with a difference, ${bad} wrong`, JSON.stringify(outcomes));
process.exitCode = bad ? 1 : 0;
