// node docs/experiments/p40-issue-repro/run.mjs [--expect-fixed <issue>]... [--seeds 25]      (`pnpm build` first)
// Every case on the built product with its controls and wrong answers, random histories against the truth, then the
// three recorded observations. Exit code: 0 as expected; 1 an issue named fixed is not green, a control is red or a
// wrong answer passes; 2 the material itself is at fault (a truth differs from the hand-written answer, or a throw).
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { case604 } from "./cases/604.mjs";
import { case605 } from "./cases/605.mjs";
import { case608 } from "./cases/608.mjs";
import { case609 } from "./cases/609.mjs";
import { case613 } from "./cases/613.mjs";
import { case614 } from "./cases/614.mjs";
import { case615 } from "./cases/615.mjs";
import { observations } from "./cases/extra.mjs";
import { compareRandomly, runCase } from "./harness.mjs";

const CASES = [case604, case605, case608, case609, case613, case614, case615];
const { values } = parseArgs({
  options: {
    "expect-fixed": { type: "string", multiple: true, default: [] },
    seeds: { type: "string", default: "25" },
  },
});
const fixed = new Set(values["expect-fixed"]);
const seeds = Number(values.seeds);
const unknown = [...fixed].filter((issue) => !CASES.some((each) => String(each.issue) === issue));
if (unknown.length > 0 || !Number.isInteger(seeds) || seeds < 1) {
  console.error(`--expect-fixed takes one of ${CASES.map((each) => each.issue).join(", ")}; --seeds a whole number.`);
  process.exit(2);
}

const started = performance.now();
const line = (value) => JSON.stringify(value);
let faults = 0;
let unexpected = 0;

for (const each of CASES) {
  const { status, faults: broken, results, wrong, red, repros } = runCase(each);
  console.log(`\n#${each.issue} ${status}（重現情境 ${red}/${repros} 紅）`);
  console.log(`  契約：${each.contract}`);
  const label = { repro: "重現　", control: "控制組", gone: "舊症狀" };
  for (const { kind, name, answer, expected, red: isRed } of results) {
    console.log(`  ${isRed ? "紅" : "綠"} ${label[kind]} ${name} ${line(answer)}`);
    if (isRed) console.log(`       應為 ${line(expected)}`);
  }
  for (const { name, caughtBy } of wrong)
    console.log(`  錯版「${name}」：${caughtBy.length > 0 ? `仍紅（${caughtBy.join("、")}）` : "沒有被抓到"}`);
  for (const fault of broken) console.log(`  素材有錯：${fault}`);
  const redControls = results.filter((result) => result.kind !== "repro" && result.red).length;
  faults += broken.length;
  unexpected += redControls + wrong.filter((version) => version.caughtBy.length === 0).length;
  if (fixed.has(String(each.issue)) && (red > 0 || redControls > 0 || broken.length > 0)) {
    console.log(`  --expect-fixed ${each.issue}：還沒有全綠`);
    unexpected += 1;
  }
}

console.log(`\n隨機比對，種子 1–${seeds}`);
const deadline = started + 48_000;
for (const [index, each] of CASES.entries()) {
  // Each case gets an equal share of what is left, so a slow one cannot starve the rest.
  const share = performance.now() + Math.max(0, deadline - performance.now()) / (CASES.length - index);
  const { asked, differ, first } = compareRandomly(each, seeds, share);
  console.log(`#${each.issue} 問 ${asked} 次，與真值不同 ${differ} 次`);
  if (first) {
    console.log(`  最短資料（種子 ${first.seed}）${line(first.history)}`);
    console.log(`    得到 ${line(each.play(first.history))}\n    應為 ${line(each.truth(first.history))}`);
  }
  if (fixed.has(String(each.issue)) && differ > 0) unexpected += 1;
}

console.log("\n額外核對（只記錄，不判對錯）");
for (const [name, seen] of Object.entries(observations())) console.log(`${name}：${line(seen)}`);

console.log(`\n${((performance.now() - started) / 1000).toFixed(1)}s；素材錯誤 ${faults}，不符預期 ${unexpected}`);
process.exitCode = faults > 0 ? 2 : unexpected > 0 ? 1 : 0;
