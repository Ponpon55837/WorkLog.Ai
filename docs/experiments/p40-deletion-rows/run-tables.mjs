// E. Every table of the schema in one class, and every id column of project data explained. A new table that nobody
// classified, or a new id column without a foreign key, turns the check red.
//
//   node docs/experiments/p40-deletion-rows/run-tables.mjs
import { DatabaseSync } from "node:sqlite";
import { check, finish, newMachine, PROJECT_DATA_TABLES } from "../p40-version-trigger/lib.mjs";
import { classify, EXPLAINED_IDS, foreignKeys, recordedTables, SOFT_PARENTS } from "./schema-classes.mjs";

const { store, file } = newMachine("tables");
store.close();
const db = new DatabaseSync(file);
const classes = classify(db);
const titles = {
  project: "the root, recorded",
  direct: "belongs to a project directly, recorded",
  parent: "blocked by its parent",
  "not data": "no project data, never in a file",
  unclassified: "UNCLASSIFIED",
};
for (const [kind, title] of Object.entries(titles)) {
  const list = classes.filter((c) => c.kind === kind);
  if (list.length === 0) continue;
  console.log(`${title}: ${list.length}`);
  for (const { table, why } of list) console.log(`  ${table}${why ? `: ${why}` : ""}`);
}
console.log("id columns without a foreign key that make no parent:");
for (const [column, why] of Object.entries(EXPLAINED_IDS)) console.log(`  ${column}: ${why}`);

console.log("");
const open = (list) => list.filter((c) => c.kind === "unclassified").map((c) => `${c.table} (${c.why})`);
check(`all ${classes.length} tables are classified`, open(classes).length === 0, open(classes).join("; "));
check(
  `the ${PROJECT_DATA_TABLES.length} project-data tables are all recorded or below a recorded one`,
  PROJECT_DATA_TABLES.every((table) =>
    ["project", "direct", "parent"].includes(classes.find((c) => c.table === table)?.kind),
  ),
);
const columnsOf = (table) =>
  new Set(
    db
      .prepare(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .map(({ name }) => name),
  );
const stale = Object.keys(EXPLAINED_IDS).filter(
  (key) =>
    !columnsOf(key.split(".")[0]).has(key.split(".")[1]) ||
    foreignKeys(db, key.split(".")[0]).some((k) => k.column === key.split(".")[1]),
);
check("every explained column exists and has no foreign key", stale.length === 0, stale.join(", "));
check(
  "every listed soft parent is a table of project data",
  Object.keys(SOFT_PARENTS).every((table) => PROJECT_DATA_TABLES.includes(table)),
);

/** Changes the schema in a transaction that is taken back. */
function changed(sql) {
  db.exec(`BEGIN; ${sql}`);
  const result = open(classify(db));
  db.exec("ROLLBACK");
  return result;
}
console.log("");
const cases = {
  "a new table without a way to a project": "CREATE TABLE fictional_notes (id TEXT PRIMARY KEY, body TEXT)",
  "a new table that names a Session without a foreign key":
    "CREATE TABLE fictional_marks (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, session_id TEXT)",
  "a new id column without a foreign key": "ALTER TABLE knowledge_feedback ADD COLUMN fictional_page_id TEXT",
};
for (const [what, sql] of Object.entries(cases)) {
  const found = changed(sql);
  check(`wrong: ${what}: ${found.join("; ") || "not shown"}`, found.length === 1);
}
const without = open(classify(db, { soft: {} }));
check(`wrong: the soft parents left out of the list: ${without.length} tables`, without.length > 0);
db.exec(
  "BEGIN; CREATE TABLE fictional_plans (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE)",
);
const direct = classify(db).find((c) => c.table === "fictional_plans").kind;
const recorded = recordedTables(db).includes("fictional_plans");
db.exec("ROLLBACK");
check("a new table with a foreign key to projects alone is recorded without a list", direct === "direct" && recorded);
db.close();
finish();
