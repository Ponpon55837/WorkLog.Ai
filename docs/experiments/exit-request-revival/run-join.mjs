// node docs/experiments/exit-request-revival/run-join.mjs
// The merge alone, over every combination of small rows of each table: it is a join, it never opens a closed request, and
// every local step of the table goes up in its order. The same questions for the merge as the task proposes it.
import { PROPOSED, RULES, compareKeys } from "./model.mjs";
import { at, Report } from "./report.mjs";
import { TABLES } from "./tables.mjs";
import { isOpen, same } from "./truth.mjs";

const TIMES = ["1", "2", "3"];
const row = (status, rank, content) => ({ status, requestedAt: rank, content });
const text = (entry) => `${entry.status}@${entry.requestedAt}${entry.content}`;

function judge(table, rules) {
  const all = table.levels.flat().flatMap((s) => TIMES.flatMap((t) => ["x", "y"].map((c) => row(s, t, c))));
  const merge = (ours, theirs) => rules.merge(table, ours, theirs, {});
  const pairs = all.flatMap((left) => all.map((right) => [left, right]));
  const examples = {
    "the order of two copies does not matter": pairs.find(([l, r]) => !same(merge(l, r), merge(r, l))),
    "a repeat changes nothing": pairs.find(([l, r]) => !same(merge(merge(l, r), r), merge(l, r))),
    "the grouping of three copies does not matter": pairs
      .flatMap(([l, r]) => all.map((third) => [l, r, third]))
      .find(([l, r, third]) => !same(merge(merge(l, r), third), merge(l, merge(r, third)))),
    "a closed copy stays closed": pairs.find(([l, r]) => !isOpen(table, l) && isOpen(table, merge(l, r))),
    "every local step goes up": table.transitions
      .filter(([from, to]) => from !== to)
      .flatMap(([from, to, rank]) => TIMES.flatMap((t) => TIMES.map((u) => [rank, row(from, t, "x"), row(to, u, "x")])))
      .filter(([rank, l, r]) => (rank === "any" ? true : rank === "same" ? l.requestedAt === r.requestedAt : l.requestedAt < r.requestedAt))
      .map(([, l, r]) => [l, r])
      .find(([l, r]) => compareKeys(rules.key(table, l), rules.key(table, r)) >= 0),
  };
  return Object.entries(examples).map(([question, found]) => [question, found?.map(text).join(", ")]);
}

const report = new Report("join");
for (const [name, table] of Object.entries(TABLES)) {
  at(name);
  for (const [question, example] of judge(table, RULES)) report.check(`${name}: ${question}`, !example, example);
}
// What the proposal leaves open, as found: each line is a smallest pair or triple, and the check is that it is this list.
const TIE = ["the order of two copies does not matter"];
const EXPECTED = { report_synthesis: [...TIE, "every local step goes up"] };
console.log("\nthe merge as proposed: (closed, rank, order of statuses)");
for (const [name, table] of Object.entries(TABLES)) {
  const broken = judge(table, PROPOSED).filter(([, example]) => example);
  for (const [question, example] of broken) console.log(`  ${name}: NOT "${question}": ${example}`);
  const found = broken.map(([question]) => question);
  report.check(`proposed, ${name}: breaks exactly ${(EXPECTED[name] ?? TIE).length}`, same(found, EXPECTED[name] ?? TIE), found);
}
report.finish();
