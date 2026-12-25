// node docs/experiments/w2-saved-views/run-check.mjs [histories]
import * as model from "./model.mjs";
import { CASES, runHistory, sweepDays } from "./check.mjs";

const histories = Number(process.argv[2] ?? 20_000);
for (const [name, run] of CASES) {
  run(model);
  console.log(`ok   ${name}`);
}
const { compared, skippedDays } = sweepDays(model);
console.log(`ok   ${compared} days (6 zones), 0 differences; ${skippedDays} start on a day the zone skipped`);
let steps = 0;
for (let seed = 1; seed <= histories; seed += 1) steps += runHistory(model, seed);
console.log(`ok   ${histories} random histories, ${steps} steps, 0 differences`);
