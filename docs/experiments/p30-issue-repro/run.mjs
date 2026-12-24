// node docs/experiments/p30-issue-repro/run.mjs [--expect-fixed <issue>]... [--no-random]      (`pnpm build` first)
// Every case on the built product, its controls and wrong answers, then random data with fixed seeds.
// Exit code: 0 as expected, 1 an issue named fixed is not, a control is red or a wrong answer passes, 2 the material
// itself is at fault (the truth is not the hand-written answer, or something threw).
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { case603 } from "./cases/603.mjs";
import { case612 } from "./cases/612.mjs";
import { case620 } from "./cases/620.mjs";
import { case623 } from "./cases/623.mjs";
import { case654 } from "./cases/654.mjs";
import { case725 } from "./cases/725.mjs";
import { runCase } from "./harness.mjs";

const CASES = [case612, case654, case603, case623, case620, case725];
const { values } = parseArgs({
  options: {
    "expect-fixed": { type: "string", multiple: true, default: [] },
    "no-random": { type: "boolean", default: false },
  },
});
const fixed = new Set(values["expect-fixed"]);
const unknown = [...fixed].filter((issue) => !CASES.some((each) => String(each.issue) === issue));
if (unknown.length > 0) {
  console.error(`--expect-fixed takes one of ${CASES.map((each) => each.issue).join(", ")}.`);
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
  console.log(`\n#${each.issue} ${status}（${seconds()}）`);
  console.log(`  契約：${each.contract}`);
  for (const { kind, name, failure, seen, expected } of results) {
    if (kind === "record") {
      console.log(`  記錄 ${name}：${line(seen.answer)}`);
      continue;
    }
    console.log(`  ${failure ? "紅" : "綠"} ${kind === "repro" ? "重現　" : "控制組"} ${name}`);
    if (seen.ask?.disclosed) console.log(`       各入口的完整性 ${line(seen.ask.disclosed)}`);
    if (seen.ask?.coverage) console.log(`       覆蓋 ${line(seen.ask.coverage)}`);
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

if (!values["no-random"]) {
  console.log(`\n固定種子的隨機資料（${seconds()}）`);
  for (const each of CASES) {
    const { asked, differ, first } = each.random();
    console.log(`#${each.issue} 種子 1–${asked}，與真值不同 ${differ} 次（${seconds()}）`);
    if (first) {
      console.log(`  最短資料（種子 ${first.seed}）${line(first.steps)}`);
      console.log(`    得到 ${line(first.answer)}\n    應為 ${line(first.right)}`);
    }
    if (fixed.has(String(each.issue)) && differ > 0) unexpected += 1;
  }
}
console.log(`\n${seconds()}；素材錯誤 ${faults}，不符預期 ${unexpected}`);
process.exitCode = faults > 0 ? 2 : unexpected > 0 ? 1 : 0;
