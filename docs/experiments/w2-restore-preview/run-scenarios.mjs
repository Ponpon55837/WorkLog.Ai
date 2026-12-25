// node docs/experiments/w2-restore-preview/run-scenarios.mjs
import { SCENARIOS } from "./scenarios.mjs";

let bad = 0;
for (const [name, run] of Object.entries(SCENARIOS)) {
  let problems;
  try {
    problems = run();
  } catch (error) {
    problems = [String(error.stack ?? error)];
  }
  if (problems.length) bad += 1;
  console.log(`${problems.length ? "RED  " : "green"} ${name}${problems.length ? `: ${problems.join("; ")}` : ""}`);
}
console.log(`${Object.keys(SCENARIOS).length} cases, ${bad} red`);
process.exitCode = bad ? 1 : 0;
