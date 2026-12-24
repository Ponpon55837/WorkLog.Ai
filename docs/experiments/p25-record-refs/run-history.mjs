// node run-history.mjs [--part 1/4] [--seeds 100] [--steps 500] [--literal]
import console from "node:console";
import process from "node:process";
import { parseArgs } from "node:util";
import { runHistory } from "./history.mjs";
import { recordRefs } from "./projection.mjs";

const { values } = parseArgs({
  options: {
    part: { type: "string", default: "1/1" },
    seeds: { type: "string", default: "100" },
    steps: { type: "string", default: "500" },
    literal: { type: "boolean", default: false },
  },
});
const [part, parts] = values.part.split("/").map(Number);
const stats = {};
const failures = [];
const started = Date.now();
for (let seed = part; seed <= Number(values.seeds); seed += parts) {
  const definitionOf = (version) => recordRefs({ version, literal: values.literal });
  const failure = runHistory({ seed, steps: Number(values.steps), stats, definitionOf });
  if (failure) failures.push(failure);
}
console.log(JSON.stringify({ part: values.part, zone: process.env.TZ, ms: Date.now() - started, stats }));
for (const failure of failures) console.log("DIFFERENT", JSON.stringify(failure));
process.exitCode = failures.length ? 1 : 0;
