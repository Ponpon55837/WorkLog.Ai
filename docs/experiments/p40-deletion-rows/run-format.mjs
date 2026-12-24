// D. The export format: which columns change, old files in the new version, new files in the old one.
//
//   node docs/experiments/p40-deletion-rows/run-format.mjs
//
// "Old version" is the product as it is, "new version" the product with the two rules. The new file has the same tables
// and columns: a column of the list holds the logical value, so it may name a row the file does not have.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  check,
  expect,
  finish,
  LATEST_SCHEMA_VERSION,
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_TABLES,
  ROOT,
} from "../p40-version-trigger/lib.mjs";
import { History, bundleKeys, exported, minus, perTable, rowKeys } from "./history.mjs";
import { deleteSession, everyReference } from "./refs-lib.mjs";
import { rules } from "./rules.mjs";
import { clearedGroups } from "./schema-classes.mjs";

const { structuredClone } = globalThis;
const now = new History("now");
const next = new History("rules");
const load = (machine, bundle, strategy = "newer-wins") => {
  try {
    return expect(machine.store.importProjectData({ bundle, strategy }), "project_data_imported");
  } catch (error) {
    return { refused: error.code ?? error.name, message: error.message.slice(0, 160) };
  }
};
const refusedRows = (result) => (result.conflictDetails ?? []).map((c) => `${c.table}: ${c.reason}`);
// A project that is new to a computer comes in paused, whatever the file says; that is not the format's.
const text = (tables) =>
  JSON.stringify({ ...tables, projects: tables.projects.map((row) => ({ ...row, status: "" })) });
const tablesOf = (machine) => text(exported(machine).tables);

// 1. Files of the oldest versions the import takes.
console.log("old files in the new version");
for (const version of [31, 32]) {
  const bundle = JSON.parse(
    readFileSync(join(ROOT, `tests/fixtures/project-data-export-schema-${version}.json`), "utf8"),
  );
  const [a, b] = [now.computer(`old-${version}`), next.computer(`new-${version}`)];
  const [before, after] = [load(a, structuredClone(bundle)), load(b, structuredClone(bundle))];
  const rows = Object.values(bundle.tables).reduce((n, list) => n + list.length, 0);
  const cleared = b.store.db.prepare("SELECT count(*) AS n FROM cleared_refs").get().n;
  console.log(
    `  schema ${version}: ${rows} rows in the file; old version ${rowKeys(a).size} rows, ${before.refused ?? refusedRows(before).length + " refused"}; new version ${rowKeys(b).size} rows, ${after.refused ?? refusedRows(after).length + " refused"}, ${cleared} references recorded`,
  );
  check(
    `a file of schema ${version}: both versions hold the same data`,
    !after.refused && rowKeys(b).size > 0 && tablesOf(a) === tablesOf(b),
  );
}

// 2. A file of today's version, written after a deletion emptied its columns.
{
  const { machine, rows } = everyReference(now);
  deleteSession(machine, rows["knowledge.session_id"].names);
  const file = exported(machine);
  const z = next.computer("today");
  const result = load(z, file);
  const missing = minus(bundleKeys(file), rowKeys(z));
  check(
    `a file of schema ${LATEST_SCHEMA_VERSION} with emptied columns: every row in, nothing recorded`,
    !result.refused && missing.size === 0 && z.store.db.prepare("SELECT count(*) AS n FROM cleared_refs").get().n === 0,
    perTable(missing),
  );
}

// 3. A new file, with logical values of rows that are gone.
const { machine, rows } = everyReference(next);
for (const column of [
  "knowledge.session_id",
  "knowledge.last_confirmed_session_id",
  "knowledge_pages.checked_through_session_id",
])
  deleteSession(machine, rows[column].names);
const file = exported(machine);
const held = new Set(PROJECT_DATA_TABLES.flatMap((table) => file.tables[table].map((row) => `${table} ${row.id}`)));
const groups = clearedGroups(machine.store.db);
const dangling = groups.flatMap(({ table, columns, target }) =>
  file.tables[table]
    .filter((row) => row[columns[0]] && !held.has(`${target} ${row[columns[0]]}`))
    .map(() => `${table}.${columns[0]}`),
);
console.log(
  `\na new file: ${held.size} rows, of them with a reference to a row that is not in it: ${dangling.join(", ")}`,
);
const columnsSame = PROJECT_DATA_TABLES.every((table) =>
  file.tables[table].every(
    (row) => Object.keys(row).sort().join() === [...PROJECT_DATA_EXPORT_COLUMNS[table]].sort().join(),
  ),
);
check("the new file has the tables and columns of today, no more", columnsSame && dangling.length >= 4);
{
  const z = next.computer("new-new");
  const result = load(z, file);
  const missing = minus(held, rowKeys(z));
  check(
    "in the new version: every row in, and the same file comes out",
    !result.refused && missing.size === 0 && tablesOf(z) === text(file.tables),
    result.message ?? perTable(missing),
  );
}
console.log("\nthe new file in the old version");
{
  const z = now.computer("same-number");
  const result = load(z, file);
  const missing = minus(held, rowKeys(z));
  console.log(
    `  with schemaVersion ${LATEST_SCHEMA_VERSION}: ${result.refused ?? "taken"}; rows not taken: ${perTable(missing)}`,
  );
  for (const reason of new Set(refusedRows(result))) console.log(`    ${reason}`);
  check(
    `the same schema version: the old version leaves ${missing.size} rows out`,
    !result.refused && missing.size > 0,
  );
  const later = load(now.computer("next-number"), { ...file, schemaVersion: LATEST_SCHEMA_VERSION + 1 });
  console.log(`  with schemaVersion ${LATEST_SCHEMA_VERSION + 1}: ${later.refused}: ${later.message}`);
  check(
    "the next schema version: the old version refuses the whole file and says to update",
    later.refused === "unsupported_schema",
  );
}
// 4. The other format, with the records in columns or a list of their own.
{
  const column = structuredClone(file);
  for (const row of column.tables.knowledge) row.cleared_session_id = null;
  const list = { ...structuredClone(file), clearedReferences: [] };
  for (const [what, bundle] of [
    ["a column of its own", column],
    ["a list of its own", list],
  ]) {
    const result = load(now.computer(what.replaceAll(" ", "-")), bundle);
    console.log(`  with ${what} and schemaVersion ${LATEST_SCHEMA_VERSION}: ${result.refused}: ${result.message}`);
    check(`${what}: the old version refuses the whole file`, result.refused !== undefined);
  }
}

console.log("\nthe columns whose value may name a row the file does not have");
for (const { table, columns } of groups) console.log(`  ${table}.${columns.join(" + ")}`);

console.log("");
for (const [version, what] of [
  ["refuse a missing reference", "the new version keeps the check of today"],
  ["no record", "the new version empties the column and records nothing"],
]) {
  rules.wrong = new Set([version]);
  const z = next.computer("wrong");
  const result = load(z, file);
  const missing = minus(held, rowKeys(z)).size;
  const same = tablesOf(z) === text(file.tables);
  rules.wrong = new Set();
  check(
    `wrong: ${what}: ${missing} rows left out, the file ${same ? "comes" : "does not come"} out again`,
    !result.refused && !same,
  );
}
now.close();
next.close();
finish();
