import { URL } from "node:url";
import { createDriver, FAULTS } from "./reference-driver.mjs";
import { runScenario } from "./harness.mjs";
import { crashScenarios, wakeScenarios } from "./scenarios.mjs";

// node mutants.mjs
// Each wrong version must fail its scenario, and for the property it breaks: another failure does not count.
const EXPECTED = [
  ["1", "baseline-after-check", "stalled"],
  ["2a", "busy-not-pending", "stalled"],
  ["2b", "failure-not-pending", "stalled"],
  ["3a", "commit-clears-pending", "stalled"],
  ["3b", "own-write-not-pending", "stalled"],
  ["4a", "stale-worklist", "unsound"],
  ["4b", "baseline-after-commit", "stalled"],
  ["5a", "next-group-ignored", "stalled"],
  ["5a", "always-pending", "over-bound"],
  ["5b", "next-group-ignored", "stalled"],
  ["6a", "progress-first", "not-atomic"],
  ["6b", "split-commit", "not-atomic"],
  ["7", "lazy-progress", "not-atomic"],
  ["7", "asleep-on-open", "stalled"],
  ["8", "checkpoint-past-group", "unsound"],
  ["8", "cursor-in-memory", "lost-cursor"],
  ["9a", "rebuild-facts-only", "diverged"],
  ["9b", "cursor-survives-upgrade", "unsound"],
  ["9c", "build-cursor-in-memory", "over-bound"],
  ["10a", "busy-not-pending", "stalled"],
  ["10b", "defer-to-other", "stalled"],
  ["11", "wal-removed-on-open", "facts-lost"],
];

const module = new URL("reference-driver.mjs", import.meta.url).href;
const scenarios = new Map([...wakeScenarios, ...crashScenarios].map((scenario) => [scenario.id, scenario]));
const unproven = new Set([...scenarios.keys(), ...Object.keys(FAULTS)]);
let wrong = 0;
for (const [id, fault, code] of EXPECTED) {
  const result = await runScenario(scenarios.get(id), { driver: createDriver({ fault }), module, fault });
  const red = result.status === "fail" && result.code === code;
  if (red) for (const key of [id, fault]) unproven.delete(key);
  else wrong += 1;
  console.log(`${red ? "RED  " : "WRONG"} ${id.padEnd(3)} ${fault}: ${FAULTS[fault]}`);
  console.log(`          ${result.detail ?? result.status}`);
}
console.log(`${EXPECTED.length - wrong} of ${EXPECTED.length} pairs fail as expected`);
console.log(`scenarios never red, or wrong versions never caught: ${[...unproven].join(", ") || "none"}`);
process.exitCode = wrong > 0 || unproven.size > 0 ? 1 : 0;
