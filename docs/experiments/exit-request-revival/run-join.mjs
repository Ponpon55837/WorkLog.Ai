// node docs/experiments/exit-request-revival/run-join.mjs
// The merge alone. Over every combination of small rows of each table: it is a join, it never opens a closed request nor
// undoes a completion, and every local step of the table goes up in its order. Over random rows with every column: the
// order in which copies arrive does not matter.
import { compareKeys } from "../exit-open-requests/merge.mjs";
import { randomOf } from "../exit-open-requests/sequences.mjs";
import { RULES } from "./model.mjs";
import { at, Report } from "./report.mjs";
import { TABLES } from "./tables.mjs";
import { canRetry, holdsPlace, same } from "./truth.mjs";

const TIMES = ["1", "2", "3"];
const row = (status, rank, content) => ({ status, requestedAt: rank, content });
const text = (entry) => `${entry.status}@${entry.requestedAt}${entry.content}`;
const statusesOf = (table) => [...new Set([...table.open, ...table.transitions.flatMap(([from, to]) => [from, to])])];

function judge(table) {
  const all = statusesOf(table).flatMap((s) => TIMES.flatMap((t) => ["x", "y"].map((c) => row(s, t, c))));
  const merge = (ours, theirs) => RULES.merge(table, ours, theirs);
  const pairs = all.flatMap((left) => all.map((right) => [left, right]));
  const moves = (rank, l, r) =>
    rank === "any" || (rank === "same" ? l.requestedAt === r.requestedAt : l.requestedAt < r.requestedAt);
  const examples = {
    "the order of two copies does not matter": pairs.find(([l, r]) => !same(merge(l, r), merge(r, l))),
    "a repeat changes nothing": pairs.find(([l, r]) => !same(merge(merge(l, r), r), merge(l, r))),
    "the grouping of three copies does not matter": pairs
      .flatMap(([l, r]) => all.map((third) => [l, r, third]))
      .find(([l, r, third]) => !same(merge(merge(l, r), third), merge(l, merge(r, third)))),
    "a closed copy stays closed": pairs.find(([l, r]) => !holdsPlace(table, l) && holdsPlace(table, merge(l, r))),
    "a completed copy that meets another state stays, whole": pairs.find(
      ([l, r]) =>
        l.status === "completed" && r.status !== "completed" && !(same(merge(l, r), l) && same(merge(r, l), l)),
    ),
    "of two completed copies one stays, the one of the larger key": pairs.find(([l, r]) => {
      if (l.status !== "completed" || r.status !== "completed") return false;
      const larger = compareKeys(RULES.key(table, l), RULES.key(table, r)) >= 0 ? l : r;
      return !same(merge(l, r), larger);
    }),
    "every local step goes up": table.transitions
      .filter(([from, to]) => from !== to)
      .flatMap(([from, to, rank]) => TIMES.flatMap((t) => TIMES.map((u) => [rank, row(from, t, "x"), row(to, u, "x")])))
      .filter(([rank, l, r]) => moves(rank, l, r))
      .map(([, l, r]) => [l, r])
      .find(([l, r]) => compareKeys(RULES.key(table, l), RULES.key(table, r)) >= 0),
  };
  return Object.entries(examples).map(([question, found]) => [question, found?.map(text).join(", ")]);
}

/** Random copies of one request, folded in two random orders and with repeats: the first difference. */
function anyOrder(table, tables = 5000) {
  const random = randomOf(659);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const shuffled = (list) =>
    list
      .map((entry) => [random(), entry])
      .sort(([left], [right]) => left - right)
      .map(([, entry]) => entry);
  const fold = (rows) => rows.reduce((ours, theirs) => RULES.merge(table, ours, theirs));
  const statuses = statusesOf(table);
  for (let index = 0; index < tables; index += 1) {
    const copies = Array.from({ length: 5 }, () => ({
      id: "r",
      status: pick(statuses),
      requestedAt: "1",
      startedAt: pick([null, ...TIMES]),
      completedAt: pick([null, ...TIMES]),
      content: pick([null, "x", "y"]),
    }));
    if (!same(fold(shuffled(copies)), fold(shuffled([...copies, ...copies])))) return copies;
  }
  return undefined;
}

const report = new Report("join");
for (const [name, table] of Object.entries(TABLES)) {
  at(name);
  for (const [question, example] of judge(table)) report.check(`${name}: ${question}`, !example, example);
  const example = anyOrder(table);
  report.check(`${name}: 5000 times five random copies, in any order and repeated`, !example, example);
  const states = statusesOf(table).map((status) => ({ status }));
  const free = states.filter((state) => canRetry(table, state) && !holdsPlace(table, state));
  report.check(`${name}: what can be retried under its id holds the place`, free.length === 0, free);
  const { consolidated } = table;
  if (consolidated)
    report.check(
      `${name}: what the upgrade closes holds no place and cannot be retried`,
      !holdsPlace(table, { status: consolidated }) && !canRetry(table, { status: consolidated }),
    );
}
report.finish();
