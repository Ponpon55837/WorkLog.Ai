// node run-mutants.mjs: question F. Every wrong squash in mutants.mjs must be told from the right one, and the two
// comparisons must notice every single cell, index, trigger and table that changes.
import console from "node:console";
import { join } from "node:path";
import { buildHard } from "./hard.mjs";
import { MUTANTS } from "./mutants.mjs";
import { differences, releasedLedger, setDifferences, tablesOf } from "./normal.mjs";
import { ROOT, squashOf, STEPWISE } from "./product.mjs";
import { args, check, copyDatabase, finish, folder, inWorkers, option, withDatabase } from "./report.mjs";
import { lineage, upgrade } from "./upgrade.mjs";

const WORKERS = 4;
const fixture = (...path) => (to) => copyDatabase(join(ROOT, "tests", "fixtures", ...path), to);
const FILES = [
  ["seed 1", (to) => buildHard(to, 1)],
  ["seed 2", (to) => buildHard(to, 2)],
  ["time-hashes", fixture("time-hashes", "schema-46.sqlite")],
  ...[3, 4, 5, 6, 7, 8].map((seed) => [`seed ${seed}`, (to) => buildHard(to, seed)]),
];

async function mutants(share) {
  const place = folder();
  const ready = [];
  for (const [name, make] of FILES) {
    const [start, right] = [join(place, `${ready.length}.start`), join(place, `${ready.length}.right`)];
    make(start);
    await upgrade(STEPWISE, copyDatabase(start, right));
    ready.push({ name, start, right, ledger: withDatabase(start, releasedLedger).join(), owner: withDatabase(start, lineage) });
  }
  /** What tells this squash from the stepwise upgrade, at the first file that does. */
  async function caught(variant) {
    for (const { name, start, right, ledger, owner } of ready) {
      const path = copyDatabase(start, join(place, "tried"));
      try {
        const { restored } = await upgrade(variant, path);
        const signs = withDatabase(path, (db) => {
          const { found } = withDatabase(right, (expected) => differences(expected, db));
          if (releasedLedger(db).join() !== ledger) found.push("a released ledger row changed");
          if (lineage(db) !== owner) found.push("the owner of the backups changed");
          return found;
        });
        if (restored.length > 0) signs.push(`the product had to put ${restored} back`);
        if (signs.length > 0) return { file: name, sign: signs[0], signs: signs.length };
      } catch (error) {
        return { file: name, sign: `fails: ${error.cause?.message ?? error.message}`, signs: 1 };
      }
    }
    return null;
  }
  if (share === 0) console.log(JSON.stringify({ name: "no mutant", question: "control", caught: await caught(squashOf()) }));
  for (const [index, [name, { question }]] of Object.entries(MUTANTS).entries())
    if (index % WORKERS === share)
      console.log(JSON.stringify({ name, question, caught: await caught(squashOf(undefined, name)) }));
}

/** Changes one thing at a time in a copy of an upgraded file and asks both comparisons. */
async function sensitivity(share) {
  const place = folder();
  const [left, right] = [join(place, "left"), join(place, "right")];
  buildHard(left, 1);
  await upgrade(STEPWISE, left);
  const asked = (name) =>
    withDatabase(left, (first) =>
      withDatabase(right, (second) => {
        const missed = [];
        if (differences(first, second).found.length === 0) missed.push("differences");
        if (setDifferences(first, right).length === 0) missed.push("setDifferences");
        console.log(JSON.stringify({ sensitivity: name, missed }));
      }),
    );
  const { objects, cells } = withDatabase(left, (db) => ({
    objects: db.prepare("SELECT type, name FROM sqlite_master WHERE sql IS NOT NULL AND type IN ('index', 'trigger')").all(),
    cells: tablesOf(db)
      .filter(({ name, type }) => type === "table" && name !== "sqlite_sequence")
      .flatMap(({ name: table }) => {
        const rows = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n;
        return rows === 0
          ? [{ table, empty: true }]
          : db.prepare("SELECT name FROM pragma_table_xinfo(?) WHERE hidden = 0").all(table).map(({ name: column }) => ({ table, column }));
      }),
  }));
  for (const [index, { type, name }] of objects.entries()) {
    if (index % WORKERS !== share) continue;
    copyDatabase(left, right);
    withDatabase(right, (db) => db.exec(`DROP ${type} "${name}"`));
    asked(`${type} ${name}`);
  }
  // Without triggers and constraints a cell can be changed alone.
  withDatabase(left, (db) => {
    for (const { type, name } of objects) if (type === "trigger") db.exec(`DROP TRIGGER "${name}"`);
  });
  for (const [index, { table, column, empty }] of cells.entries()) {
    if (index % WORKERS !== share) continue;
    if (empty) {
      console.log(JSON.stringify({ sensitivity: `cell of ${table}`, missed: [], empty }));
      continue;
    }
    copyDatabase(left, right);
    withDatabase(right, (db) => {
      db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
      db.exec(
        `UPDATE "${table}" SET "${column}" = CASE typeof("${column}") WHEN 'integer' THEN "${column}" + 1000003
           WHEN 'null' THEN 'x' ELSE "${column}" || 'x' END
         WHERE rowid = (SELECT MIN(rowid) FROM "${table}")`.replace(
          /WHERE rowid.*$/s,
          (where) => (tablesOf(db).find(({ name }) => name === table).keyed ? firstByKey(db, table) : where),
        ),
      );
    });
    asked(`cell ${table}.${column}`);
  }
}
function firstByKey(db, table) {
  const keys = db.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk").all(table);
  const list = keys.map(({ name }) => `"${name}"`).join(", ");
  return `WHERE (${list}) = (SELECT ${list} FROM "${table}" ORDER BY ${list} LIMIT 1)`;
}

if (args.includes("--worker")) {
  const share = Number(option("share"));
  await mutants(share);
  await sensitivity(share);
} else {
  const results = await inWorkers(
    import.meta.url,
    Array.from({ length: WORKERS }, (_, share) => ({ argv: ["--worker", `--share=${share}`] })),
  );
  const tried = results.filter(({ question }) => question);
  const control = tried.find(({ question }) => question === "control");
  check("the squash itself passes the same questions", control.caught ? [JSON.stringify(control.caught)] : [], `${FILES.length} files`);
  for (const [question, group] of Map.groupBy(tried.filter((one) => one !== control), (one) => one.question)) {
    check(
      `F: wrong versions caught, ${question}`,
      group.filter((one) => !one.caught).map(({ name }) => `not caught: ${name}`),
      `${group.filter((one) => one.caught).length} of ${group.length}`,
    );
    if (group.length < 12 || args.includes("--all"))
      for (const { name, caught } of group.filter((one) => one.caught))
        console.log(`       ${name}\n         ${caught.file}: ${caught.sign.slice(0, 170)}`);
  }
  const changes = results.filter(({ sensitivity: name }) => name);
  const empty = changes.filter((one) => one.empty);
  check(
    "both comparisons notice every single change",
    changes.filter(({ missed }) => missed.length > 0).map(({ sensitivity: name, missed }) => `${name}: ${missed}`),
    `${changes.length - empty.length} changes; ${empty.length} tables without rows: ${empty.map(({ sensitivity: name }) => name.slice(8))}`,
  );
  finish();
}
