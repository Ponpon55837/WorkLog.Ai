// A2: every source of "a column without a report row", and a backfill whose ids two computers agree on.
import { randomUUID } from "node:crypto";
import { check, Computer, day, finish, mutant } from "./lib.mjs";
import { backfill, backfillId, columns, derived } from "./derive.mjs";

const count = (c, k) => c.db.prepare("SELECT COUNT(*) AS n FROM knowledge_feedback WHERE knowledge_id = ?").get(k).n;
const live = (c, k) =>
  c.db.prepare("SELECT COUNT(*) AS n FROM knowledge_feedback WHERE knowledge_id = ? AND reversed_at IS NULL").get(k).n;

/** A file whose reports are missing, as one made before they were stored or cut by hand; `audit` drops the audit too. */
function withoutReports(bundle, { audit = true } = {}) {
  bundle.tables.knowledge_feedback = [];
  if (audit) bundle.tables.knowledge_audit = [];
  return bundle;
}

// Source 1: deleting the contradicting Session takes the report and leaves the review.
{
  const c = new Computer().track();
  const k = c.knowledge();
  const [s, t] = [c.session(day(2)), c.session(day(4))];
  c.report(s, "applied", k);
  c.report(t, "contradicted", k);
  check("before the deletion both reports are stored", count(c, k) === 2);
  c.remove(t);
  check("permanent deletion takes the Session's report with it", count(c, k) === 1);
  check("source 1, deletion: the review stays without a report", columns(c.db, k).review);
  const { written, orphaned } = backfill(c.db);
  check("  no row can stand for it (its Session is gone)", written === 0 && orphaned === 1);
  check("  so the rule drops the review", derived(c.db, k).review === false);
}

// Source 2: this computer deleted the Session for good; a file brings the item with its review but not the report.
{
  const a = new Computer().track();
  const k = a.knowledge();
  const t = a.session(day(4));
  const b = new Computer(a.root);
  b.import(a.export());
  b.remove(t);
  a.report(t, "contradicted", k);
  b.import(a.export(), "newer-wins");
  check("source 2, import of a Session deleted here: review without a report", columns(b.db, k).review && !count(b, k));
}

// Source 3: a file without report rows (accepted by the importer).
const twoComputers = (write) => {
  const origin = new Computer().track();
  const k = origin.knowledge();
  const sessions = [origin.session(day(2)), origin.session(day(4))];
  write(origin, k, sessions);
  const bundle = withoutReports(origin.export());
  const pair = [new Computer(origin.root), new Computer(origin.root)];
  for (const c of pair) c.import(JSON.parse(JSON.stringify(bundle)));
  return { k, sessions, pair, origin };
};
const worlds = {
  applied: (c, k, [s]) => c.report(s, "applied", k),
  "applied and contradicted": (c, k, [s, t]) => {
    c.report(s, "applied", k);
    c.report(t, "contradicted", k);
  },
  manual: (c, k) => c.confirm(k),
};
/** Backfills both, imports each into the other, and answers what is wrong. */
function converge(idOf, write, rows, withdraw = false) {
  const { k, pair } = twoComputers(write);
  const [a, b] = pair;
  const problems = [];
  if (count(a, k) !== 0) problems.push("the file brought reports");
  const before = [columns(a.db, k), columns(b.db, k)].map((each) => JSON.stringify(each));
  for (const c of pair) if (backfill(c.db, idOf).written !== rows) problems.push("rows written");
  if (backfill(a.db, idOf).written !== 0) problems.push("a second run wrote again");
  if (JSON.stringify(derived(a.db, k)) !== before[0]) problems.push("the answer changed");
  if (withdraw) a.db.prepare("UPDATE knowledge_feedback SET reversed_at = ?").run(day(20));
  const [fromA, fromB] = [a.export(), b.export()];
  for (const [c, file] of [
    [a, fromB],
    [b, fromA],
  ]) {
    c.import(file);
    if (count(c, k) !== rows) problems.push(`${count(c, k)} rows, not ${rows}`);
    if (withdraw && live(c, k) !== 0) problems.push("a reversed confirmation came back");
  }
  const ids = (c) => JSON.stringify(c.db.prepare("SELECT id FROM knowledge_feedback ORDER BY id").all());
  if (ids(a) !== ids(b)) problems.push("ids differ");
  return problems;
}
check("source 3, a file without reports: columns alone, both computers", true);
const scenarios = [
  ["applied", 1],
  ["applied and contradicted", 2],
  ["manual", 1],
  ["manual", 1, true],
];
const run = (idOf) =>
  scenarios.flatMap(([name, rows, withdraw]) =>
    converge(idOf, worlds[name], rows, withdraw).map((p) => `${name}${withdraw ? ", then reversed" : ""}: ${p}`),
  );
const problems = run(backfillId);
check(
  "two computers backfill, then import each other: same ids, no second row",
  problems.length === 0,
  problems.join(),
);
mutant(
  "random ids",
  run(() => randomUUID()),
);
mutant(
  "the machine is part of the id",
  run((fact) => backfillId({ ...fact, kind: `${fact.kind}${Math.random()}` })),
);

// Source 4: the two computers know different amounts: the origin has the real report (random id), the other a backfill.
for (const [name, rows] of [
  ["applied", 1],
  ["manual", 2],
]) {
  const { k, pair, origin } = twoComputers(worlds[name]);
  backfill(pair[0].db);
  pair[0].import(origin.export());
  const n = count(pair[0], k);
  check(
    `backfilled here, the real report imported later (${name}): ${n} row(s)`,
    n === rows,
    rows === 1 ? "the unique index makes it one" : "LIMIT: no natural key for a person's report, so the count doubles",
  );
}
// The audit row of a person's confirmation has the report's id: with it, the backfill can take that id.
{
  const origin = new Computer().track();
  const k = origin.knowledge();
  origin.confirm(k);
  const b = new Computer(origin.root);
  b.import(withoutReports(origin.export(), { audit: false }));
  const fromAudit = b.db.prepare(`SELECT id FROM knowledge_audit WHERE knowledge_id = ? AND occurred_at = ?
    AND json_extract(after_json, '$.lastConfirmedAt') = occurred_at
    AND EXISTS (SELECT 1 FROM json_each(changed_fields_json) WHERE value = 'lastConfirmedAt')`);
  const audited = (fact) => fromAudit.get(fact.knowledge, fact.at)?.id ?? backfillId(fact);
  backfill(b.db, audited);
  b.import(origin.export());
  check("the same, taking the audit row's id when there is one: 1 row", count(b, k) === 1, `${count(b, k)}`);
}
finish();
