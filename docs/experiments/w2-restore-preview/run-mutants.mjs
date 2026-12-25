// node docs/experiments/w2-restore-preview/run-mutants.mjs [--shard=1/4] [--seeds=12] [--only=TEXT]
// Every mutant must turn a fixed case red. The random histories are played too, to say which mutants they find alone.
import process from "node:process";
import { option } from "./options.mjs";
import { play } from "./histories.mjs";
import { MUTANTS } from "./mutants.mjs";
import { SCENARIOS } from "./scenarios.mjs";

const [shard, shards] = (option("shard") ?? "1/1").split("/").map(Number);
const seeds = Number(option("seeds") ?? 12);
const failing = (run) => {
  try {
    return run().length > 0;
  } catch {
    return true;
  }
};

let survived = 0;
for (const [index, [name, rules]] of Object.entries(MUTANTS).entries()) {
  if (index % shards !== shard - 1 || !name.includes(option("only") ?? "")) continue;
  const red = Object.keys(SCENARIOS).filter((key) => failing(() => SCENARIOS[key](rules)));
  let seed = 1;
  while (seed <= seeds && !failing(() => play(seed, rules).problems)) seed += 1;
  if (!red.length) survived += 1;
  const random = seed <= seeds ? `random: seed ${seed}` : `random: none in ${seeds}`;
  console.log(`${red.length ? "red     " : "SURVIVED"} ${name}\n    ${red.length} cases, first: ${red[0]}; ${random}`);
}
process.exitCode = survived ? 1 : 0;
