// A. Old shapes, upgraded by the prototype migration in a copy of the product, against answers written by hand.
import { performance } from "node:perf_hooks";
import { replicaUrl, ruleUrl } from "./replica.mjs";
import { CASES, columnsOf, copyOf, files, named, same, session, uuid } from "./shapes.mjs";
import { check, Computer, finish, red } from "./world.mjs";

const startedAt = performance.now();
const { WorkIntelligenceStore: New } = await import(replicaUrl());
const { derivedOf } = await import(ruleUrl());
const brief = ({ at, session: by, review }) =>
  `${at ? `${at.slice(0, 10)}${by ? ` by ${by}` : ""}` : "-"}, doubt ${review ?? "-"}`;

/** Every expectation of every case on both eras; answers what broke. */
function verify(print = false) {
  const broken = [];
  const expect = (ok, text) => ok || broken.push(text);
  const table = [];
  for (const { era, path, cases, before } of files) {
    let computers;
    try {
      computers = [new Computer(New, copyOf(path)), new Computer(New, copyOf(path))];
    } catch (error) {
      expect(false, `from ${era}: the upgrade throws ${error.message.slice(0, 90)}`);
      continue;
    }
    const [one, two] = computers;
    for (const { id, index, name, want, why, note, ids, restored } of cases) {
      const got = named(derivedOf(one.db, id));
      const column = before.get(id);
      expect(same(got, want), `from ${era}, ${name}: ${JSON.stringify(got)}`);
      const agrees = same(column, { at: want.at, session: want.session, review: want.review });
      expect(
        agrees === (why === undefined),
        `from ${era}, ${name}: the difference is ${agrees ? "gone" : "unexplained"}`,
      );
      const rows = one.rows(id);
      expect(same(rows, two.rows(id)), `from ${era}, ${name}: two upgrades differ`);
      if (ids) {
        const last = rows.at(-1)?.id ?? "";
        const right =
          ids === "audit" ? last === uuid("e", index) : /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab]/.test(last);
        expect(right, `from ${era}, ${name}: the added row is called ${last}`);
      }
      if (restored) {
        one.void(session("V"), false);
        expect(same(named(derivedOf(one.db, id)), restored), `from ${era}, ${name}: restoring the Session`);
        one.void(session("V"), true);
      }
      expect(
        same(columnsOf(one.db, id), { at: null, session: null, review: null }),
        `from ${era}, ${name}: a column still speaks`,
      );
      table.push(
        `| ${era} | ${name} | ${brief(column)} | ${brief(got)} (${got.confirmed}/${got.contradicted}) | ${why ?? note ?? "same"} |`,
      );
    }
    const report = JSON.parse(one.db.prepare("SELECT report FROM schema_migrations WHERE version = 76").get().report);
    const lost = {};
    for (const entry of cases) if (entry.lost) lost[entry.lost] = (lost[entry.lost] ?? 0) + 1;
    const sorted = (value) => Object.entries(value).sort();
    expect(same(sorted(report.lost), sorted(lost)), `from ${era}: the report says ${JSON.stringify(report)}`);
    expect(one.db.prepare("PRAGMA foreign_key_check").all().length === 0, `from ${era}: dangling references`);
    table.push(`| ${era} | the migration's own report | | ${JSON.stringify(report)} | |`);
    for (const computer of computers) computer.close();
  }
  if (print) {
    console.log("| from schema | case | columns before | derived after (confirmed/contradicted) | difference |");
    console.log("|---|---|---|---|---|");
    for (const line of table) console.log(line);
  }
  return broken;
}

const broken = verify(true);
const count = files.reduce((sum, { cases }) => sum + cases.length, 0);
const differing = files.flatMap(({ cases }) => cases).filter(({ why }) => why);
check(
  `${count} upgrades of ${CASES.length} cases`,
  broken.length === 0,
  `${count - differing.length} as the columns said, ${differing.length} by the rule`,
);
for (const text of broken) console.log(`     ${text}`);
for (const mutant of [
  "the index before the merge",
  "random ids",
  "audit ids ignored",
  "times compared as text",
  "a reversed row is no row",
  "a deleted Session's time is a person's",
  "reversed counts",
  "voided counts",
  "no conflict rule",
  "a tie is a doubt",
]) {
  globalThis.p30Mutant = mutant;
  red(mutant, verify());
}
globalThis.p30Mutant = undefined;
finish(startedAt);
