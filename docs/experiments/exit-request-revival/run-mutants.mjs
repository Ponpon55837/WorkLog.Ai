// node docs/experiments/exit-request-revival/run-mutants.mjs
// Each mutant breaks one rule of the merge on one table and must turn the property that rule protects red.
import { shrink, show } from "../exit-open-requests/sequences.mjs";
import { ModelWorld, RULES } from "./model.mjs";
import { at, Report } from "./report.mjs";
import { breachesOf, generate } from "./sequences.mjs";
import { STATUS_ORDER, TABLES } from "./tables.mjs";
import { isOpen, rankOf } from "./truth.mjs";

const byRank = { ...RULES, levelOf: () => 0 };
const levels = (...sets) => ({ ...RULES, levelOf: (_table, status) => sets.findIndex((set) => set.includes(status)) });

/** [name, table, the rules, the property that must turn red (none for a control)] */
const MUTANTS = [
  ...Object.keys(TABLES).map((name) => ["(control) no change", name, RULES]),
  ...["agent_review", "knowledge_candidate", "report_synthesis"].map((name) => [
    "the table is left out: rank before closed",
    name,
    byRank,
    "closed-stays-closed",
  ]),
  ...["agent_review", "knowledge_candidate"].map((name) => [
    "failed, which can be read again, counts as closed",
    name,
    levels(["pending", "processing"], ["failed", "cancelled", "completed"]),
    "reopening-kept",
  ]),
  [
    "two closings at one time have no order",
    "agent_review",
    { ...RULES, key: (table, row) => [RULES.levelOf(table, row.status), rankOf(row)] },
    "settles-closed",
  ],
  [
    "one time and one status, but no order of the contents",
    "agent_review",
    {
      ...RULES,
      key: (table, row) => [RULES.levelOf(table, row.status), rankOf(row), STATUS_ORDER.indexOf(row.status)],
    },
    "settles-closed",
  ],
  [
    "only the bundle entry is guarded",
    "agent_review",
    {
      ...RULES,
      merge: (table, ours, theirs, how) => (how.entry === "bundle" ? RULES : byRank).merge(table, ours, theirs, how),
    },
    "closed-stays-closed",
  ],
  [
    "a closed row keeps its status and takes the rest from a later open one",
    "agent_review",
    {
      ...RULES,
      merge(table, ours, theirs, how) {
        const later = !isOpen(table, ours) && isOpen(table, theirs) && rankOf(theirs) > rankOf(ours);
        return later ? { ...theirs, status: ours.status } : RULES.merge(table, ours, theirs, how);
      },
    },
    "closed-content-kept",
  ],
  [
    "a completed report is only one more closed state",
    "report_synthesis",
    levels(["pending", "processing"], ["failed", "cancelled", "completed"]),
    "published-is-completed",
  ],
  [
    "the table has no guard of its scope",
    "knowledge_candidate",
    { ...RULES, guardsScope: () => false },
    "one-open-per-scope",
  ],
  [
    "requests that take a scope come before those that free it",
    "agent_review",
    { ...RULES, turn: (table, row, ours) => -RULES.turn(table, row, ours) },
    "repeat-writes-nothing",
  ],
  [
    "the requests a summary completes are not in the plan",
    "report_synthesis",
    { ...RULES, plansPublished: false },
    "preview-equals-writes",
  ],
];

const report = new Report("mutants");
for (const [name, tableName, rules, property] of MUTANTS) {
  const table = TABLES[tableName];
  const run = (steps, only) => breachesOf(table, new ModelWorld(table, rules), steps, only);
  const broken = new Set();
  let example = "";
  for (let seed = 1; seed <= 1000; seed += 1) {
    at(`${name}, ${tableName}, seed ${seed}`);
    const sequence = generate(table, { seed, steps: 40 });
    for (const key of run(sequence).keys()) {
      broken.add(key);
      if (key === property && !example) example = show(shrink(sequence, (steps) => run(steps, property).size > 0));
    }
  }
  console.log(`\n${name} [${tableName}]\n  red: ${[...broken].join(", ") || "nothing"}${example && `\n${example}`}`);
  report.check(`${name} [${tableName}]`, property ? broken.has(property) : broken.size === 0, [...broken]);
}
report.finish();
