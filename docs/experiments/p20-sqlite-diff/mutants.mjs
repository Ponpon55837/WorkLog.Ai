import { runScenario } from "./harness.mjs";
import { createDriver, FAULTS } from "./reference-driver.mjs";
import { scenarios } from "./scenarios.mjs";

// node mutants.mjs
// Each wrong version must fail its scenario, and for the property it breaks: another failure does not count.
const EXPECTED = [
  ["1-rebuild", "cursor-at-lookahead", "cursor-past-work"],
  ["1-walk", "cursor-at-lookahead", "cursor-past-work"],
  ["1-walk", "current-ignores-walk", "false-current"],
  ["2-rebuild-passed", "walked-is-done", "false-current"],
  ["2-rebuild-next", "stale-lookahead", "cursor-past-work"],
  ["2-rebuild-unread", "facts-at-start", "cursor-past-work"],
  ["2-walk-passed", "walked-is-done", "false-current"],
  ["2-walk-next", "stale-lookahead", "cursor-past-work"],
  ["2-walk-unread", "facts-at-start", "cursor-past-work"],
  ["3-rebuild", "ready-without-catch-up", "false-current"],
  ["3-rebuild", "ready-before-catch-up", "early-ready"],
  ["3-walk", "walked-is-done", "false-current"],
  ["4-below", "facts-only", "cursor-past-work"],
  ["4-at", "facts-only", "cursor-past-work"],
  ["4-above", "facts-only", "cursor-past-work"],
  ["5a", "keys-only", "false-current"],
  ["5b", "keys-only", "false-current"],
  ["5c", "rewrite-all", "needless-write"],
  ["6-added", "delete-by-path", "false-current"],
  ["7a", "walk-not-reset", "false-current"],
  ["7b", "walk-not-reset", "false-current"],
  ["7c", "walk-not-reset", "false-current"],
  ["8a", "oversize-unmarked", "false-current"],
  ["8b", "limit-on-raw-items", "false-current"],
  ["8c", "rows-only", "false-current"],
];
const ELSEWHERE = {
  "invalid-is-free": "work.mjs",
  "group-scan": "work.mjs",
};

const byId = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
const unproven = new Set(Object.keys(FAULTS).filter((fault) => !(fault in ELSEWHERE)));
let wrong = 0;
for (const [id, fault, code] of EXPECTED) {
  const result = runScenario(byId.get(id), createDriver({ fault }));
  const red = result.status === "fail" && result.code === code;
  if (red) unproven.delete(fault);
  else wrong += 1;
  console.log(`${red ? "RED  " : "WRONG"} ${id.padEnd(17)} ${fault}: ${FAULTS[fault]}`);
  console.log(`      ${result.detail ?? result.status}`);
}
console.log(`${EXPECTED.length - wrong} of ${EXPECTED.length} pairs fail as expected`);
console.log(`wrong versions never caught here: ${[...unproven].join(", ") || "none"}`);
for (const [fault, script] of Object.entries(ELSEWHERE)) console.log(`${fault} changes cost, not rows: see ${script}`);
process.exitCode = wrong > 0 || unproven.size > 0 ? 1 : 0;
