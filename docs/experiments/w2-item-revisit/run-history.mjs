// node docs/experiments/w2-item-revisit/run-history.mjs [histories] [steps] [first seed]
import { runHistory } from "./history.mjs";

const [histories = 60, steps = 80, first = 1] = process.argv.slice(2).map(Number);
const seen = {};
let bad = 0;
for (let seed = first; seed < first + histories; seed += 1) {
  const differences = runHistory(seed, steps, {}, seen);
  bad += differences.length;
  for (const line of differences.slice(0, 3)) console.log(line);
}
console.log(JSON.stringify({ histories, steps, differences: bad, seen }));
if (bad > 0) process.exitCode = 1;
