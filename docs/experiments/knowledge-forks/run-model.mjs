// The decided rule of #722 (active branches), explored exhaustively; every wrong version is a change of that same rule.
import * as fork from "./fork-model.mjs";
const depth = Number(process.argv[2] ?? 6);
const runs = [fork.explore(fork.BRANCH_RULE, depth), fork.explore(fork.BRANCH_RULE, depth - 1, false, fork.TWO_DECISIONS), fork.explore(fork.BRANCH_RULE, depth - 1, false, fork.LOOKED)];
for (const r of runs) for (const [p, way] of r.failures) console.log(`FAIL ${p}: ${way.join(" ; ")}`);
let red = 0; const green = [];
for (const [name, change] of [["direct replacements only (the earlier rule)", null], ...Object.entries(fork.WRONG)]) {
  if (change === null) { const r = fork.explore(fork.RULE, depth); console.log(`${name}: ${r.hidden} states hide a fork that is still there`); if (r.hidden) red += 1; else green.push(name); continue; }
  const rule = { ...fork.BRANCH_RULE, ...change };
  const a = fork.explore(rule, depth, true); const r = a.failures.size ? a : fork.explore(rule, depth - 1, true, fork.TWO_DECISIONS);
  const [first] = r.failures; if (first) red += 1; else green.push(name);
  console.log(`${first ? "red  " : "GREEN"} ${name}${first ? ` -> ${first[0]} [${first[1].join(" ; ")}]` : ""}`);
}
if (green.length) console.log(`沒有變紅：${green.join("、")}`);
console.log(`窮舉結果：反例 ${runs.reduce((n, r) => n + r.failures.size, 0)}｜狀態 ${runs.reduce((n, r) => n + r.states, 0)}`);
console.log(`錯版：紅 ${red}`);
