// node docs/experiments/p20-issue-repro/run.mjs [--expect-fixed <issue>]... [--seeds 25]      (`pnpm build` first)
// Every case on the built product, its controls and wrong answers, then random histories.
// Exit code: 0 as expected, 1 an issue named fixed is not, a control is red or a wrong answer passes, 2 the material
// itself is at fault (the truth is not the hand-written answer, or something threw).
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { case527 } from "./cases/527.mjs";
import { case567 } from "./cases/567.mjs";
import { case571 } from "./cases/571.mjs";
import { case582 } from "./cases/582.mjs";
import { case616 } from "./cases/616.mjs";
import { case637 } from "./cases/637.mjs";
import { case637Directory } from "./cases/637-directory.mjs";
import { case638 } from "./cases/638.mjs";
import { case658 } from "./cases/658.mjs";
import { runCase } from "./harness.mjs";
import { compareRandomly } from "./random.mjs";

const CASES = [case658, case637, case637Directory, case616, case571, case567, case527, case638, case582];
const { values } = parseArgs({
  options: { "expect-fixed": { type: "string", multiple: true, default: [] }, seeds: { type: "string", default: "25" } },
});
const fixed = new Set(values["expect-fixed"]);
const seeds = Number(values.seeds);
const unknown = [...fixed].filter((issue) => !CASES.some((each) => String(each.issue) === issue));
if (unknown.length > 0 || !Number.isInteger(seeds) || seeds < 1) {
  console.error(`--expect-fixed takes one of ${CASES.map((each) => each.issue).join(", ")}; --seeds a whole number.`);
  process.exit(2);
}

const started = performance.now();
const seconds = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;
let unexpected = 0;
let faults = 0;
const line = (value) => JSON.stringify(value);

for (const each of CASES) {
  const { status, faults: broken, results, wrong } = runCase(each);
  const controls = results.filter((result) => result.kind === "control");
  const redControls = controls.filter((result) => result.failure);
  const survived = wrong.filter((version) => version.caughtBy.length === 0);
  console.log(`\n#${each.issue} ${status}`);
  console.log(`  契約：${each.contract}`);
  for (const { kind, name, failure, seen, expected } of results) {
    if (kind === "record") {
      console.log(`  記錄 ${name}：${line(seen.answer)}`);
      continue;
    }
    console.log(`  ${failure ? "紅" : "綠"} ${kind === "repro" ? "重現　" : "控制組"} ${name}`);
    if (seen.measured) console.log(`       量到 ${line(seen.measured)}`);
    if (failure) console.log(`       得到 ${line(seen.answer)}\n       應為 ${line(expected)}`);
  }
  for (const { name, caughtBy } of wrong)
    console.log(`  錯版「${name}」：${caughtBy.length > 0 ? `仍紅（${caughtBy[0]}）` : "沒有被抓到"}`);
  console.log(
    `  控制組 ${controls.length - redControls.length}/${controls.length} 綠，錯版 ${wrong.length - survived.length}/${wrong.length} 仍紅`,
  );
  for (const fault of broken) console.log(`  素材有錯：${fault}`);
  faults += broken.length;
  unexpected += redControls.length + survived.length;
  if (fixed.has(String(each.issue)) && status !== "已不能重現") {
    console.log(`  --expect-fixed ${each.issue}：還沒有全綠`);
    unexpected += 1;
  }
}

console.log(`\n隨機資料，種子 1–${seeds}（${seconds()}）`);
for (const [issue, { asked, differ, faults: wrongTruth, first, firstFault }] of compareRandomly(CASES, seeds)) {
  console.log(`#${issue} 問 ${asked} 次，與真值不同 ${differ} 次；今天就該相同卻不同 ${wrongTruth} 次`);
  for (const shown of [first, firstFault].filter(Boolean)) {
    console.log(`  最短資料（種子 ${shown.seed}，${shown.steps.length} 步）問 ${line(shown.ask)}`);
    for (const step of shown.steps) console.log(`    ${line(step)}`);
    console.log(`    得到 ${line(shown.answer)}\n    應為 ${line(shown.right)}`);
  }
  faults += wrongTruth;
  if (fixed.has(String(issue)) && differ > 0) unexpected += 1;
}
console.log(`\n${seconds()}；素材錯誤 ${faults}，不符預期 ${unexpected}`);
process.exitCode = faults > 0 ? 2 : unexpected > 0 ? 1 : 0;
