// node docs/experiments/exit-request-revival/run-mutants.mjs
// Each mutant breaks one rule of the merge on one table and must turn the property that rule protects red.
import { consolidate, keyOf, levelOf, merge } from "../exit-open-requests/merge.mjs";
import { shrink, show } from "../exit-open-requests/sequences.mjs";
import { ModelWorld, RULES } from "./model.mjs";
import { at, Report } from "./report.mjs";
import { breachesOf, generate } from "./sequences.mjs";
import { TABLES } from "./tables.mjs";
import { holdsPlace, rankOf } from "./truth.mjs";

const NAMES = Object.keys(TABLES);
const WITH_START = NAMES.filter((name) => !TABLES[name].noAgentState);
const REOPENED = NAMES.filter((name) => TABLES[name].rereads);
const CONSOLIDATED = NAMES.filter((name) => TABLES[name].consolidated);
const keyed = (key) => ({ ...RULES, key });
const orderOf = (table, row) => keyOf(table.open, row);
const NARROW = ["pending", "processing"];

/**
 * [name, the tables, the rules, the property that must turn red (none for a control), from old databases, the statuses
 * that hold a place instead of the table's]
 */
const MUTANTS = [
  ["(control) no change", NAMES, RULES],
  ["(control) no change, old databases", CONSOLIDATED, RULES, undefined, true],
  [
    "completed and cancelled are of one level",
    NAMES,
    keyed((table, row) => [Math.min(levelOf(table.open, row.status), 1), ...orderOf(table, row).slice(1)]),
    "completed-stays-completed",
  ],
  [
    "only the rank is compared, not the level",
    NAMES,
    keyed((table, row) => orderOf(table, row).slice(1)),
    "completed-stays-completed",
  ],
  [
    "failed, which can be read again, counts as closed",
    REOPENED,
    {
      ...keyed((_table, row) => keyOf(NARROW, row)),
      carries: (_table, row) => !NARROW.includes(row.status),
    },
    "reopening-kept",
  ],
  ["failed, which can be read again, holds no place", REOPENED, RULES, "one-open-after-a-retry", false, NARROW],
  [
    "two completed copies are mixed into one row",
    NAMES,
    {
      ...RULES,
      merge(table, ours, theirs) {
        const kept = merge(table.open, ours, theirs);
        const both = ours.status === "completed" && theirs.status === "completed";
        const startedAt = [ours.startedAt, theirs.startedAt].toSorted()[0];
        return both ? { ...kept, startedAt, completedAt: [ours.completedAt, theirs.completedAt].toSorted()[0] } : kept;
      },
    },
    "two-completed-one-by-key",
  ],
  [
    "the number of results stays that of the copy that was kept",
    NAMES.filter((name) => TABLES[name].counts),
    { ...RULES, recounts: false },
    "count-is-its-results",
  ],
  [
    "two closings at one time have no order",
    WITH_START,
    keyed((table, row) => orderOf(table, row).slice(0, 2)),
    "settles-closed",
  ],
  [
    "one time and one status, but no order of the texts",
    WITH_START,
    keyed((table, row) => orderOf(table, row).slice(0, 3)),
    "settles-closed",
  ],
  ["an import carries open requests", NAMES, { ...RULES, carries: () => true }, "no-open-one-carried"],
  [
    "an import carries open requests past a held scope",
    NAMES.filter((name) => TABLES[name].oneOpen),
    { ...RULES, carries: () => true },
    "one-open-per-scope",
  ],
  [
    "only the bundle entry is guarded",
    NAMES,
    { ...RULES, carries: (table, row, how) => how.entry === "stream" || !holdsPlace(table, row) },
    "no-open-one-carried",
  ],
  [
    "a closed row keeps its status and takes the rest from a later open one",
    ["agent_review"],
    {
      ...RULES,
      carries: () => true,
      merge(table, ours, theirs) {
        const later = !holdsPlace(table, ours) && holdsPlace(table, theirs) && rankOf(theirs) > rankOf(ours);
        return later ? { ...theirs, status: ours.status } : merge(table.open, ours, theirs);
      },
    },
    "closed-content-kept",
  ],
  [
    "the requests a new result completes are not in the plan",
    NAMES.filter((name) => TABLES[name].publishes),
    { ...RULES, plansPublished: false },
    "preview-equals-writes",
  ],
  [
    "merge does not let a new result complete its request",
    NAMES.filter((name) => TABLES[name].publishes),
    { ...RULES, publishes: (_table, { strategy }) => strategy !== "merge" },
    "published-is-completed",
  ],
  [
    "the upgrade keeps the one created first",
    CONSOLIDATED,
    {
      ...RULES,
      // The larger key is kept: the digits of the time and of the id, counted down.
      consolidate(table, rows) {
        const down = (text) => text.replaceAll(/\d/g, (digit) => String(9 - Number(digit)));
        return consolidate(table.open, table.consolidated, rows, (row) => [down(row.requestedAt), down(row.id)]);
      },
    },
    "upgrade-keeps-the-newest",
    true,
  ],
  [
    "the upgrade of candidates writes failed, which is open there",
    ["knowledge_candidate"],
    { ...RULES, consolidate: (table, rows) => consolidate(table.open, "failed", rows) },
    "one-open-per-scope",
    true,
  ],
];

const report = new Report("mutants");
for (const [name, tables, rules, property, legacy = false, open] of MUTANTS) {
  for (const tableName of tables) judge(name, tableName, rules, property, legacy, open);
}
report.finish();

function judge(name, tableName, rules, property, legacy, open = TABLES[tableName].open) {
  const table = { ...TABLES[tableName], open };
  const run = (steps, only) => breachesOf(table, new ModelWorld(table, rules, legacy), steps, only);
  const broken = new Set();
  let example = "";
  for (let seed = 1; seed <= 1000; seed += 1) {
    at(`${name}, ${tableName}, seed ${seed}`);
    const sequence = generate(table, { seed, steps: 40, legacy });
    for (const key of run(sequence).keys()) {
      broken.add(key);
      if (key === property && !example) example = show(shrink(sequence, (steps) => run(steps, property).size > 0));
    }
  }
  console.log(`\n${name} [${tableName}]\n  red: ${[...broken].join(", ") || "nothing"}${example && `\n${example}`}`);
  report.check(`${name} [${tableName}]`, property ? broken.has(property) : broken.size === 0, [...broken]);
}
