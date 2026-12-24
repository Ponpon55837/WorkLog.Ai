// C. Deletes a project for good with the baseline product, imports a file, and records what the product adds. For each
// case the candidate rule says whether it would block the file:
//   F.id = record.project_id  or  rootKey(the file's path after the mapping) = record.root_key
//
// The truth is read from the databases, not from the rule: the primary keys the deletion removed, and the primary keys
// the import added. A row in both sets came back; a row only in the second was never deleted here.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { check, expect, finalize, finish, knowledge, open, PROJECT_DATA_TABLES, scratch, WorkIntelligenceStore } from "./lib.mjs";
import { side } from "./designs.mjs";

/** Same text as `projectRootKey` (project-data-transfer.ts), which is not exported. */
function rootKey(value) {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("//") ? normalized.toLowerCase() : normalized;
}

function computer(name, root = join(scratch, name, "work")) {
  mkdirSync(join(scratch, name), { recursive: true });
  mkdirSync(root, { recursive: true });
  const file = join(scratch, name, "data.sqlite");
  return { name, file, root, store: new WorkIntelligenceStore(file) };
}
function register(machine, root = machine.root, name = "Fictional") {
  mkdirSync(root, { recursive: true });
  const projectId = machine.store.addProject(name, root).id;
  machine.store.updateProject(projectId, { status: "tracked" });
  return Object.assign(machine, { root, projectId });
}
function record(machine, key) {
  finalize(machine, `${key} session`);
  knowledge(machine, `${key} knowledge`);
  return machine;
}
const exported = (machine) => machine.store.exportProjectData({ type: "all" });
const imported = (machine, bundle, remap) =>
  expect(machine.store.importProjectData({ bundle, ...(remap ? { remap } : {}) }), "project_data_imported");

/** The primary key of every row of every table a file carries. */
function rowKeys(machine) {
  const db = open(machine.file);
  const keys = new Set();
  for (const table of PROJECT_DATA_TABLES) {
    const columns = db.prepare(`SELECT name FROM pragma_table_info('${table}') WHERE pk > 0 ORDER BY pk`).all();
    for (const row of db.prepare(`SELECT ${columns.map((c) => c.name).join(", ")} FROM ${table}`).all())
      keys.add(`${table} ${Object.values(row).join("|")}`);
  }
  db.close();
  return keys;
}
const minus = (left, right) => new Set([...left].filter((key) => !right.has(key)));
const both = (left, right) => new Set([...left].filter((key) => right.has(key)));
function perTable(keys) {
  const counts = new Map();
  for (const key of keys) counts.set(key.split(" ")[0], (counts.get(key.split(" ")[0]) ?? 0) + 1);
  return [...counts].map(([table, count]) => `${table} ${count}`).join(", ") || "nothing";
}

/** Deletes the project of `machine`; returns what a deletion record would have to keep. */
function deleteProject(machine) {
  const before = rowKeys(machine);
  expect(machine.store.deleteProject(machine.projectId, "Fictional"), "project_deleted");
  return { projectId: machine.projectId, rootKey: rootKey(machine.root), rows: minus(before, rowKeys(machine)) };
}

const RULES = {
  "id or root": (project, path, kept) => project.id === kept.projectId || rootKey(path) === kept.rootKey,
  "id only": (project, _path, kept) => project.id === kept.projectId,
  "root only": (_project, path, kept) => rootKey(path) === kept.rootKey,
};

const results = [];
function scenario(name, machine, kept, bundle, remap) {
  const project = bundle.tables.projects[0];
  const mapped = remap ? project.root_path.replace(remap[0].from, remap[0].to) : project.root_path;
  const blocks = Object.fromEntries(Object.entries(RULES).map(([rule, holds]) => [rule, holds(project, mapped, kept)]));
  const before = rowKeys(machine);
  imported(machine, bundle, remap);
  const added = minus(rowKeys(machine), before);
  const back = both(added, kept.rows);
  const others = minus(added, kept.rows);
  const status = machine.store.listProjects().find((item) => item.id === project.id)?.status ?? "(its rows join the local project)";
  console.log(`\n${name}\n  now: ${kept.rows.size} rows were deleted; ${back.size} come back (${perTable(back)})`);
  console.log(`       ${others.size} rows never deleted here are added (${perTable(others)}); project status: ${status}`);
  console.log(`  blocks: ${Object.entries(blocks).map(([rule, value]) => `${rule} ${value ? "yes" : "no"}`).join("; ")}`);
  const result = { name, back: back.size, others: others.size, blocks };
  results.push(result);
  return result;
}

const one = record(register(computer("one")), "one");
const oneFile = exported(one);
const oneKept = deleteProject(one);
const s1 = scenario("1. the file exported before the deletion", one, oneKept, oneFile);
check("1: every deleted row comes back today, and the rule blocks it", s1.back === oneKept.rows.size && s1.blocks["id or root"]);

// Another computer with the same path: its own database file, the same folder.
const two = record(register(computer("two")), "two");
const twin = record(register(computer("twin", two.root)), "twin");
const twoKept = deleteProject(two);
const s2a = scenario("2a. another computer, same path, other project ID, records of its own", two, twoKept, exported(twin));
check("2a: nothing deleted comes back, and the rule blocks the file all the same", s2a.back === 0 && s2a.others > 0 && s2a.blocks["id or root"]);

const shared = record(register(computer("shared")), "shared");
const sharedTwin = record(register(computer("shared-twin", shared.root)), "shared twin");
imported(sharedTwin, exported(shared));
const sharedKept = deleteProject(shared);
const s2b = scenario("2b. the same, but that computer had imported this project's file before", shared, sharedKept, exported(sharedTwin));
check("2b: deleted rows come back under another project ID; only the root part of the rule sees it", s2b.back > 0 && s2b.blocks["id or root"] && !s2b.blocks["id only"]);

const elsewhere = (key) => {
  const machine = record(register(computer(key)), key);
  const other = computer(`${key}-other`, join(scratch, `${key}-other`, "another-folder"));
  return { machine, other };
};
const three = elsewhere("three");
imported(three.other, exported(three.machine), [{ from: three.machine.root, to: three.other.root }]);
const threeKept = deleteProject(three.machine);
const s3a = scenario("3a. a path not mapped to this computer, same project ID", three.machine, threeKept, exported(three.other));
check("3a: the rows come back; only the ID part of the rule sees it", s3a.back > 0 && s3a.blocks["id or root"] && !s3a.blocks["root only"]);

function otherIdOtherPath(key) {
  const { machine, other } = elsewhere(key);
  record(register(other), `${key} other`);
  imported(other, exported(machine), [{ from: machine.root, to: other.root }]);
  return { machine, other, kept: deleteProject(machine) };
}
const third = otherIdOtherPath("third");
const s3b = scenario("3b. a path not mapped, another project ID, that computer had imported this project's file", third.machine, third.kept, exported(third.other));
check("3b: deleted rows come back and the rule does not see it", s3b.back > 0 && !s3b.blocks["id or root"]);
const fourth = otherIdOtherPath("fourth");
const s3c = scenario("3c. the same file, its path mapped at the import", fourth.machine, fourth.kept, exported(fourth.other), [{ from: fourth.other.root, to: fourth.machine.root }]);
check("3c: with the mapping the rule sees it", s3c.back > 0 && s3c.blocks["id or root"]);

const again = record(register(computer("again")), "again");
const againFile = exported(again);
const againKept = deleteProject(again);
register(again);
const s4a = scenario("4a. deleted, the folder registered again, then the old file", again, againKept, againFile);
check("4a: every deleted row but the project comes back, and the rule blocks it", s4a.back === againKept.rows.size - 1 && s4a.blocks["id or root"]);

const fresh = record(register(computer("fresh")), "fresh");
const freshKept = deleteProject(fresh);
register(fresh);
record(fresh, "second life");
const freshFile = exported(fresh);
const s4b = scenario("4b. deleted, registered again, then the new project's own file", fresh, freshKept, freshFile);
check("4b: the file has nothing deleted, and the rule blocks it: the root part has to end at a new registration", s4b.back === 0 && !s4b.blocks["id only"] && s4b.blocks["id or root"]);

console.log("\ncase: deleted rows back, other rows added | id or root | id only | root only | by the deleted rows");
for (const { name, back, others, blocks } of results)
  console.log(`  ${name.slice(0, 3)} ${back}, ${others} | ${Object.values(blocks).map((value) => (value ? "blocks" : "passes")).join(" | ")} | ${back > 0 ? `refuses ${back} rows` : "passes"}`);
const misses = (rule) => results.filter((r) => r.back > 0 && !r.blocks[rule]).map((r) => r.name.slice(0, 2));
const needless = (rule) => results.filter((r) => r.back === 0 && r.blocks[rule]).map((r) => r.name.slice(0, 2));
for (const rule of Object.keys(RULES)) console.log(`${rule}: lets deleted rows back in ${misses(rule).join(", ") || "none"}; blocks a file without any in ${needless(rule).join(", ") || "none"}`);
check("wrong: ID only lets back what the rule stops (2b, 3c)", misses("id only").includes("2b") && misses("id only").includes("3c"));
check("wrong: root only lets back what the rule stops (3a)", misses("root only").includes("3a") && !misses("id or root").includes("3a"));

console.log("\n== a deleted row that comes back from an older file can take a version again");
{
  const machine = record(register(computer("reuse")), "reuse");
  const db = open(machine.file);
  side.install(db, "A");
  const row = db.prepare("SELECT id FROM knowledge").get();
  const edit = (text) => side.update(db, "knowledge", { body: "@body" }, "id = @id", { body: text, id: row.id });
  const now = () => ({ ...side.read(db, "knowledge", row.id), body: db.prepare("SELECT body FROM knowledge WHERE id = ?").get(row.id).body });
  const stored = { ...db.prepare("SELECT * FROM knowledge WHERE id = ?").get(row.id) };
  // Stamps are given by the computer that writes.
  delete stored.walk_seq;
  delete stored.change_seq;
  const older = { row: stored, ...now() };
  edit("The text another computer imported.");
  const sent = now();
  db.exec("DELETE FROM search_dirty");
  db.prepare("DELETE FROM knowledge WHERE id = ?").run(row.id);
  side.importInsert(db, "knowledge", older.row, older);
  edit("Another text.");
  const local = now();
  db.close();
  console.log(`  sent: v (${sent.v}) "${sent.body}"\n  here: v (${local.v}) "${local.body}"`);
  check("counterexample: equal versions, different contents, so `F.v = L.v` says same", String(sent.v) === String(local.v) && sent.body !== local.body);
}
finish();
