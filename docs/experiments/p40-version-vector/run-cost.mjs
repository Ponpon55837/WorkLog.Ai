// C. What the vector adds to a write: SQLite virtual-machine steps (triggers included) and pages written to the WAL,
// against the same write on the unchanged schema, beside last round's side table. On the synthetic S database.
//   node run-cost.mjs
import { copyFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { generateScaleDatabase } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { content, lib, versions } from "./lab.mjs";

const { side } = await import("../p40-version-trigger/designs.mjs");
const { ROOT, check, finish, open, scratch } = lib;
const { TABLES } = content;
const made = await generateScaleDatabase({ tier: "S", directory: join(scratch, "scale"), repositoryRoot: ROOT });
made.store.close();

const id36 = (n) => `6f9619ff-8b86-4d01-b42d-${String(n).padStart(12, "0")}`;
const vectorOf = (authors) => Object.fromEntries(Array.from({ length: authors }, (_, n) => [id36(n), 7]));
/** `authors`: how many computers every row and every file already names. */
const vector = (authors) => ({
  name: `vector, ${authors} author${authors === 1 ? "" : "s"}`,
  authors,
  install: (db) => versions.install(db, id36(0), { base: () => vectorOf(authors) }),
  took: (db, table, id) => db.prepare("UPDATE row_versions SET vv = ? WHERE tbl = ? AND id = ?").run(JSON.stringify(vectorOf(authors)), table, id),
});
const DESIGNS = [
  { name: "baseline", install() {}, took() {} },
  { name: "side table (last round)", install: (db) => side.install(db, "A"), took: (db, table, id) => side.setVersion(db, table, id, { v: [41, "B"], prev: [40, "A"] }) },
  ...[1, 2, 5, 20].map(vector),
];
const machines = DESIGNS.map((design, index) => {
  const file = join(scratch, `cost-${index}.sqlite`);
  copyFileSync(made.databasePath, file);
  const db = open(file);
  design.install(db);
  // Marks that are already there cost less than new ones, so every write starts from none, as after a sync.
  db.exec("DELETE FROM search_dirty; DELETE FROM related_work_dirty; ANALYZE");
  db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA cache_size = -200000");
  return { design, db, file };
});

function measure({ db, file }, run) {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const statements = [];
  const counted = { prepare: (sql) => (statements.push(db.prepare(sql)), statements.at(-1)) };
  db.exec("BEGIN IMMEDIATE");
  run(counted);
  const steps = statements.reduce((sum, statement) => sum + statement.stat("vmStep"), 0);
  db.exec("COMMIT");
  const { page_size: size } = db.prepare("PRAGMA page_size").get();
  return { steps, pages: Math.max(0, Math.round((statSync(`${file}-wal`).size - 32) / (size + 24))) };
}
const update = (db, table, set, where, ...values) => db.prepare(`UPDATE ${table} SET ${set} WHERE ${where}`).run(...values);
const copies = (db, prefix) =>
  db.prepare("SELECT * FROM knowledge LIMIT 300").all().map((row, index) => {
    const copy = Object.fromEntries(Object.entries(row).filter(([column]) => column !== "walk_seq" && column !== "change_seq"));
    return { ...copy, id: `${prefix}-${index}`, idempotency_key: `${prefix}-${index}` };
  });
const insert = (db, row) => db.prepare(`INSERT INTO knowledge (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));

const SET = { sessions: "title = 'changed'", knowledge: "title = 'changed'", session_decisions: "review_reason = 'changed'", outstanding_items: "status = CASE status WHEN 'completed' THEN 'pending' ELSE 'completed' END", knowledge_pages: "title = 'changed'" };
const CASES = [
  ...TABLES.map((table) => [`${table}: one row, content`, 1, (_design, db, id) => update(db, table, SET[table], "id = ?", id), (db) => db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1 OFFSET 40`).get().id]),
  ["sessions: one row, timestamp alone", 1, (_design, db, id) => update(db, "sessions", "updated_at = '2031-01-01T00:00:00.000Z'", "id = ?", id), (db) => db.prepare("SELECT id FROM sessions LIMIT 1").get().id],
  ["outstanding_items: 1,000 rows, one statement", 1000, (_design, db) => update(db, "outstanding_items", SET.outstanding_items, "rowid IN (SELECT rowid FROM outstanding_items LIMIT 1000)")],
  ["knowledge: 300 new rows", 300, (_design, db, rows) => rows.forEach((row) => insert(db, row)), (db) => copies(db, "local")],
  ["import: 300 new Knowledge rows", 300, (design, db, rows) => rows.forEach((row) => { insert(db, row); design.took(db, "knowledge", row.id); }), (db) => copies(db, "file")],
  ["import: 300 Knowledge rows replaced", 300, (design, db, ids) => ids.forEach((id) => { update(db, "knowledge", "body = 'from the file'", "id = ?", id); design.took(db, "knowledge", id); }), (db) => db.prepare("SELECT id FROM knowledge LIMIT 300").all().map(({ id }) => id)],
  ["cascade: 200 Sessions deleted", 200, (_design, db, ids) => db.prepare("DELETE FROM sessions WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(ids)),
    // Sessions nothing cites, as the product deletes one only after it has emptied the citations.
    (db) => db.prepare("SELECT id FROM sessions WHERE id NOT IN (SELECT session_id FROM knowledge WHERE session_id IS NOT NULL) AND id NOT IN (SELECT source_session_id FROM outstanding_items) AND id NOT IN (SELECT checked_through_session_id FROM knowledge_pages WHERE checked_through_session_id IS NOT NULL) ORDER BY id LIMIT 200").all().map(({ id }) => id)],
];

console.log("steps per row, pages of the transaction; every design as added to the baseline\n");
console.log(["write", ...DESIGNS.map(({ name }) => name)].join(" | "));
const added = {};
for (const [name, rows, run, pick] of CASES) {
  const [plain, ...others] = machines.map(({ design, db, file }) => {
    const picked = pick?.(db);
    const { steps, pages } = measure({ db, file }, (counted) => run(design, counted, picked));
    return { steps: Math.round(steps / rows), pages };
  });
  added[name] = others.map(({ steps, pages }) => ({ steps: steps - plain.steps, pages: pages - plain.pages }));
  console.log([name, `${plain.steps}, ${plain.pages}`, ...added[name].map(({ steps, pages }) => `+${steps}, ${pages < 0 ? "" : "+"}${pages}`)].join(" | "));
}
const megabytes = machines.map(({ db }) => {
  db.exec("VACUUM");
  return (db.prepare("PRAGMA page_count").get().page_count * db.prepare("PRAGMA page_size").get().page_size) / 1e6;
});
console.log(["file, MB", megabytes[0].toFixed(1), ...megabytes.slice(1).map((size) => `+${(size - megabytes[0]).toFixed(2)}`)].join(" | "));

console.log("");
const SINGLE = TABLES.map((table) => `${table}: one row, content`);
check("one edit writes at most 1 page more, up to 20 authors", SINGLE.every((name) => added[name].every(({ pages }) => pages <= 1)));
check("the steps do not depend on how many authors a row names", SINGLE.every((name) => new Set(added[name].slice(1).map(({ steps }) => steps)).size === 1));
check("a timestamp alone adds nothing", added["sessions: one row, timestamp alone"].every(({ steps, pages }) => steps === 0 && pages === 0));
// The wrong version: a trigger without the column list and the condition writes for a timestamp too.
const { db: wrong, file: wrongFile } = machines[2];
wrong.exec(`DROP TRIGGER trg_version_sessions_update; CREATE TRIGGER trg_version_sessions_update AFTER UPDATE ON sessions BEGIN
  UPDATE row_versions SET vv = ${versions.ALLOCATE} WHERE tbl = 'sessions' AND id = NEW.id; END`);
const one = wrong.prepare("SELECT id FROM sessions LIMIT 1").get().id;
const bad = measure({ db: wrong, file: wrongFile }, (db) => update(db, "sessions", "updated_at = '2032-01-01T00:00:00.000Z'", "id = ?", one));
const good = measure(machines[3], (db) => update(db, "sessions", "updated_at = '2032-01-01T00:00:00.000Z'", "id = ?", one));
check(`wrong version, a trigger without the condition: a timestamp alone costs ${bad.steps - good.steps} steps and ${bad.pages - good.pages} page(s) more`, bad.pages > good.pages && bad.steps > good.steps);
for (const { db } of machines) db.close();
finish();
