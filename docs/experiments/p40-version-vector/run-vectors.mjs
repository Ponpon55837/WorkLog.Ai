// C. The vector triggers on the product's schema: last round's row changes and wrong versions, the path of an author's
// name, and how often one product operation allocates. The five tables, on rows the product wrote.
//   node run-vectors.mjs
import { content, lib, properties, versions } from "./lab.mjs";

const { check, expect, finalize, finish, knowledge, newMachine, open, WorkIntelligenceStore } = lib;
const { TABLES, contentOf, contentColumns, changedSql } = content;
const { rowsOf, counterOf, traces, copyOf, operations } = properties;
const json = (value) => JSON.stringify(value);
const quoted = (value) => (value === null ? "NULL" : `'${value}'`);

const vector = {
  name: "vector",
  install: (db, options) => versions.install(db, "A", options),
  read: versions.read,
  /** The import's write: the row, then the vector of the file. */
  take(db, write, table, id, vv) {
    write();
    versions.write(db, table, id, vv);
  },
};
/** A column on the row itself; the triggers that were there do not know it. */
const onTheRow = {
  name: "column",
  install(db) {
    for (const table of TABLES) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN vv TEXT NOT NULL DEFAULT '{}';
        CREATE TRIGGER trg_version_${table} AFTER UPDATE OF ${contentColumns(table).join(", ")} ON ${table} WHEN ${changedSql(table)} BEGIN
          UPDATE ${table} SET vv = json_set(vv, '$.A', COALESCE(json_extract(vv, '$.A'), 0) + 1) WHERE id = NEW.id; END`);
    }
  },
  read: (db, table, id) => JSON.parse(db.prepare(`SELECT vv FROM ${table} WHERE id = ?`).get(id)?.vv ?? "null"),
  take(db, write, table, id, vv) {
    write();
    db.prepare(`UPDATE ${table} SET vv = ? WHERE id = ?`).run(json(vv), id);
  },
};
/** A flag that turns allocation off while an import runs. */
const flagged = (leftOn) => ({
  ...vector,
  name: "flag",
  install(db) {
    vector.install(db);
    db.exec("CREATE TABLE importing (flag INTEGER)");
    for (const table of TABLES)
      db.exec(`DROP TRIGGER trg_version_${table}_update;
        CREATE TRIGGER trg_version_${table}_update AFTER UPDATE OF ${contentColumns(table).join(", ")} ON ${table}
          WHEN NOT EXISTS (SELECT 1 FROM importing) AND (${changedSql(table)}) BEGIN
          UPDATE row_versions SET vv = ${versions.ALLOCATE} WHERE tbl = '${table}' AND id = NEW.id; END`);
  },
  take(db, write, table, id, vv) {
    db.exec("INSERT INTO importing VALUES (1)");
    vector.take(db, write, table, id, vv);
    if (!leftOn) db.exec("DELETE FROM importing");
  },
});

/** The content of the last round, which still had the words, the places and the progress of a page. */
const LAST_ROUND = (table) =>
  lib.PROJECT_DATA_EXPORT_COLUMNS[table].filter((c) => !["id", "created_at", "updated_at", "content_updated_at", ...(lib.LOCAL_DERIVED_FIELDS[table] ?? [])].includes(c));
const TEXT = { sessions: "title", knowledge: "body", session_decisions: "review_reason", outstanding_items: "status", knowledge_pages: "title" };
const world = properties.seed("world");
let runs = 0;
/** Runs every row change on `design` and on an untouched copy; returns the requirement and the write of each failure. */
function broken(design, { options, recursive = false } = {}) {
  runs += 1;
  const [plain, db] = [copyOf(world, `vector-plain-${runs}`), copyOf(world, `vector-${runs}`)];
  if (recursive) for (const each of [plain, db]) each.exec("PRAGMA recursive_triggers = ON");
  design.install(db, options);
  const failures = [];
  let ahead = 0;
  const compare = (name) => {
    const now = counterOf(db) - counterOf(plain);
    if (now !== ahead || (now === 0 && traces(db) !== traces(plain))) failures.push(`4 stamps: ${name}`);
    ahead = now;
  };
  const writer = (target) => ({
    update: (table, set, where, or = "") =>
      target.exec(`UPDATE ${or}${table} SET ${Object.entries(set).map(([column, sql]) => `${column} = ${sql}`).join(", ")} WHERE ${where}`),
  });
  let changes = 0;
  let byLastRound = 0;
  let imported = false;
  const run = (name, deletes, write) => {
    const before = new Map([...rowsOf(db)].map(([key, { table, row }]) => [key, { row, content: contentOf(table, row), vv: design.read(db, table, row.id) }]));
    write(writer(plain), plain);
    write(writer(db), db);
    for (const [key, { table, row }] of rowsOf(db)) {
      const old = before.get(key);
      const moved = !deletes && old.content !== contentOf(table, row);
      if (moved && !imported) changes += 1;
      if (!deletes && !imported && LAST_ROUND(table).some((column) => old.row[column] !== row[column])) byLastRound += 1;
      const expected = moved ? { ...old.vv, A: (old.vv.A ?? 0) + 1 } : old.vv;
      if (json(design.read(db, table, row.id)) !== json(expected)) failures.push(`${deletes ? "3 deletion" : "1 allocation"}: ${name}`);
    }
    compare(name);
  };
  const list = operations(world);
  for (const { name, run: write, deletes } of list) run(name, deletes, write);

  imported = true;
  const file = { B: 41, "c.d": 3 };
  for (const table of TABLES) {
    const id = world.ids[table];
    if (!rowsOf(db).has(`${table} ${id}`)) continue;
    const value = table === "outstanding_items" ? "completed" : "from the file";
    const set = (target) => writer(target).update(table, { [TEXT[table]]: quoted(value) }, `id = '${id}'`);
    set(plain);
    design.take(db, () => set(db), table, id, file);
    if (json(design.read(db, table, id)) !== json(file)) failures.push(`2 import: ${table}`);
    compare(`import into ${table}`);
    const next = table === "outstanding_items" ? "'pending'" : "'after the import'";
    run(`${table}: a local write after the import`, false, (w) => w.update(table, { [TEXT[table]]: next }, `id = '${id}'`));
  }
  plain.close();
  db.close();
  return { failures: [...new Set(failures)], changes, byLastRound, kinds: list.length };
}
const show = (failures) => failures.slice(0, 3).join("; ") + (failures.length > 3 ? ` (+${failures.length - 3})` : "");

for (const recursive of [false, true]) {
  const { failures, changes, byLastRound, kinds } = broken(vector, { recursive });
  check(`${kinds} statements (${byLastRound} row changes by the content of the last round, ${changes} by this one) and an import per table, recursive_triggers ${recursive ? "on" : "off"}`, failures.length === 0, show(failures));
}
const { emptied, moved } = properties.brokenByProductDeletion(world, { install: (db) => vector.install(db), read: vector.read });
check(`the product's deleteSession empties ${emptied} rows and allocates nothing`, emptied >= 4 && moved.length === 0, moved.join());

console.log("\nwrong versions (each must fail, and says what caught it)");
const WRONG = [
  ["compares with <> instead of IS NOT", vector, { options: { op: "<>" } }, "1 allocation"],
  ["emptying a reference counts as a change", vector, { options: { clearing: "none" } }, "3 deletion"],
  ["any confirmation set to NULL is a clearing", vector, { options: { clearing: "null-is-clearing" } }, "1 allocation"],
  ["the vector is a column the present triggers do not know", onTheRow, {}, "4 stamps"],
  ["the import leaves the vector the trigger gave", { ...vector, take: (_db, write) => write() }, {}, "2 import"],
  ["the import writes the vector before the row", { ...vector, take(db, write, table, id, vv) { versions.write(db, table, id, vv); write(); } }, {}, "2 import"],
  ["the flag is left on after an import", flagged(true), {}, "1 allocation"],
  ["a write function instead of triggers, and a write that does not use it", { ...vector, install(db) { vector.install(db); for (const table of TABLES) db.exec(`DROP TRIGGER trg_version_${table}_update`); } }, {}, "1 allocation"],
];
for (const [name, design, setup, requirement] of WRONG) {
  const { failures } = broken(design, setup);
  check(`${name}: ${show(failures)}`, failures.some((failure) => failure.startsWith(requirement)));
}
check("the flag taken off again is right (the failure above is the flag's)", broken(flagged(false)).failures.length === 0);

console.log("\nthe path of an author (two edits after the upgrade: {author: 2} is right)");
const AUTHORS = ["A", "6f9619ff-8b86-4d01-b42d-00cf4fc964ff", "a.b", 'a"b', 'a"."b', "a[0]", "", "a\\b", "a\\", "a'b", "$", "a\nb", "電腦"];
const right = {};
for (const path of Object.keys(versions.PATHS)) {
  const wrong = [];
  for (const author of AUTHORS) {
    const db = copyOf(world, `path-${path}-${AUTHORS.indexOf(author)}`);
    let got;
    try {
      versions.install(db, author, { path });
      for (const title of ["one", "two"]) db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(title, world.ids.sessions);
      got = json(versions.read(db, "sessions", world.ids.sessions));
    } catch (error) {
      got = `refused: ${error.message}`;
    }
    db.close();
    if (got !== json({ [author]: 2 })) wrong.push(`${json(author)} ${got}`);
  }
  right[path] = AUTHORS.length - wrong.length;
  console.log(`  ${path}: ${right[path]} of ${AUTHORS.length} right${wrong.length ? `; wrong: ${wrong.join(", ")}` : ""}`);
}
check("json_quote is right for every author", right.json_quote === AUTHORS.length);
check("wrong paths: a bare name and a name between quotes each fail", right.bare < AUTHORS.length && right.quoted < AUTHORS.length);

console.log("\nallocations of one product operation (per table: rows, most for one row)");
const machine = newMachine("operations");
machine.store.requestKnowledgePageUpdate({ projectRoot: machine.root, slug: "architecture" });
machine.store.close();
const db = open(machine.file);
versions.install(db, "A");
db.exec(`CREATE TABLE allocated (tbl, id);
  CREATE TRIGGER log_update AFTER UPDATE ON row_versions WHEN NEW.vv <> OLD.vv BEGIN INSERT INTO allocated VALUES (NEW.tbl, NEW.id); END;
  CREATE TRIGGER log_insert AFTER INSERT ON row_versions BEGIN INSERT INTO allocated VALUES (NEW.tbl, NEW.id); END`);
machine.store = new WorkIntelligenceStore(machine.file);
const { store, root } = machine;
const at = (minutes) => new Date(Date.UTC(2030, 0, 1) + minutes * 60_000).toISOString();
const most = {};
function operation(name, run) {
  db.exec("DELETE FROM allocated");
  const before = new Map([...rowsOf(db)].map(([key, { table, row }]) => [key, contentOf(table, row)]));
  const result = run();
  if (/skipped|not_found|invalid|conflict|refused/.test(result?.outcome ?? "")) throw new Error(`${name}: ${json(result).slice(0, 300)}`);
  const rows = db.prepare("SELECT tbl, id, COUNT(*) AS n FROM allocated GROUP BY tbl, id").all();
  // Every row whose content is another one than before has an allocation, and no other row but one written to and fro.
  const after = rowsOf(db);
  const changed = [...after].filter(([key, { table, row }]) => before.get(key) !== contentOf(table, row)).map(([key]) => key);
  const without = changed.filter((key) => !rows.some(({ tbl, id }) => `${tbl} ${id}` === key));
  most[name] = { highest: Math.max(0, ...rows.map(({ n }) => n)), without };
  const tables = TABLES.flatMap((table) => {
    const own = rows.filter(({ tbl }) => tbl === table);
    return own.length ? [`${table} ${own.length}, ${Math.max(...own.map(({ n }) => n))}`] : [];
  });
  console.log(`  ${most[name].highest > 1 ? "**" : "  "} ${name.padEnd(46)} ${tables.join("; ") || "none"}`);
  return result;
}
const steps = { outcomes: ["Fictional."], scope: ["src"], verification: ["Checked."] };
const first = operation("finalizeSession, new record", () => finalize(machine, "one", { completedAt: at(1) }));
operation("finalizeSession, start record", () => finalize(machine, "two", { completedAt: undefined, verification: { status: "in_progress" }, workSummary: undefined }));
operation("finalizeSession, completes the start record", () => finalize(machine, "two", { completedAt: at(3) }));
const note = operation("recordKnowledge", () => knowledge(machine, "note", { sessionId: first.id }));
operation("finalizeSession that applies Knowledge", () => finalize(machine, "three", { completedAt: at(4), appliedKnowledgeIds: [note.id] }));
operation("updateSessionTitle", () => store.updateSessionTitle({ sessionId: first.id, title: "Another title" }));
operation("updateSessionSummary", () => store.updateSessionSummary({ sessionId: first.id, idempotencyKey: "s", summary: "Another summary." }));
operation("updateSessionWorkSummary", () => store.updateSessionWorkSummary({ sessionId: first.id, idempotencyKey: "w", workSummary: { ...steps, decisions: ["Keep it dry.", "Another."], nextSteps: ["Measure one.", "Another."] } }));
operation("updateSessionMetadata: files, commit and times", () =>
  store.updateSessionMetadata({ sessionId: first.id, changedFiles: ["src/a.ts"], git: { commitSha: "a".repeat(40), branch: "main" }, startedAt: at(0), completedAt: at(2), verification: { status: "failed" } }));
operation("saveSessionEdits: title, summary, work summary", () => {
  const { writeRevision } = store.getSessionDetail(first.id).session;
  return expect(store.saveSessionEdits({ sessionId: first.id, idempotencyKey: "e", title: "Third title", summary: "Third summary.", workSummary: { nextSteps: ["Third step."] }, verification: { status: "passed" }, baseVersion: writeRevision }), "session_edits_saved");
});
operation("updateKnowledge: text", () => expect(store.updateKnowledge({ projectRoot: root, knowledgeId: note.id, body: "Another body." }), "knowledge_updated"));
operation("updateKnowledge: confirm", () => store.updateKnowledge({ projectRoot: root, knowledgeId: note.id, confirm: true }));
operation("recordKnowledge that supersedes", () => knowledge(machine, "newer", { supersedesId: note.id }));
operation("reviewSessionDecision", () => store.reviewSessionDecision({ projectRoot: root, decisionId: store.listSessionDecisions({}).items[0].id, reviewStatus: "confirmed" }));
operation("updateOutstandingItemStatus", () => store.updateOutstandingItemStatus(store.listOutstandingItems({}).items[0].id, "completed"));
const sections = (text) => [{ heading: "Fictional", content: text, sourceSessionIds: [first.id] }];
operation("saveKnowledgePage, first text", () => expect(store.saveKnowledgePage({ projectRoot: root, slug: "architecture", idempotencyKey: "p", sections: sections("Fictional text.") }), "knowledge_page_saved"));
const { id: pageId } = db.prepare("SELECT id FROM knowledge_pages").get();
operation("updateKnowledgePage: another title", () => expect(store.updateKnowledgePage({ pageId, title: "Another title", sections: sections("Fictional text.") }), "knowledge_page_updated"));
operation("updateKnowledgePage: other sections alone", () => expect(store.updateKnowledgePage({ pageId, title: "Another title", sections: sections("Other text.") }), "knowledge_page_updated"));
finalize(machine, "later", { completedAt: at(9) });
const later = store.getKnowledgePageContext({ projectRoot: root, slug: "architecture" });
operation("markKnowledgePageChecked", () => store.markKnowledgePageChecked({ projectRoot: root, slug: "architecture", reviewToken: later.reviewToken, throughSessionId: later.sessions?.at(-1)?.id }));
operation("setSessionVoid", () => store.setSessionVoid({ sessionId: first.id, voided: true, reason: "Fictional." }));
const last = most.setSessionVoid;
operation("deleteSession", () => store.deleteSession(first.id));
store.close();
db.close();
const several = Object.entries(most).filter(([, { highest }]) => highest > 1).map(([name, { highest }]) => `${name} ${highest}`);
console.log(`  more than once for one row: ${several.join("; ") || "none"}`);
check("every row whose content an operation changed has an allocation (deleteSession: none)", Object.entries(most).every(([name, { without }]) => name === "deleteSession" || without.length === 0) && last.highest > 0 && most.deleteSession.highest === 0, json(Object.entries(most).filter(([, { without }]) => without.length)));
finish();
