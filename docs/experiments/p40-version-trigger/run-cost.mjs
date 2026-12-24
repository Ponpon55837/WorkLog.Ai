// A. What each design adds to a write: SQLite virtual-machine steps (triggers included) and pages written to the WAL,
// against the same write on the unchanged schema. On the repository's synthetic S database (5,000 Sessions).
import { copyFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { generateScaleDatabase } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { DESIGNS, VERSION, trigger } from "./designs.mjs";
import { ROOT, check, finish, open, scratch } from "./lib.mjs";

const made = await generateScaleDatabase({ tier: "S", directory: join(scratch, "scale"), repositoryRoot: ROOT });
made.store.close();

const LATER = "'2031-01-01T00:00:00.000Z'";
const FILE_VERSION = { v: [41, "B"], prev: [40, "A"] };
const TEXT = { sessions: "title", knowledge: "title", session_decisions: "text", outstanding_items: "text", knowledge_pages: "title" };

/** One file per design; `null` is the unchanged schema. */
function prepare(design, index) {
  const file = join(scratch, `cost-${index}.sqlite`);
  copyFileSync(made.databasePath, file);
  const db = open(file);
  design?.install(db, "A");
  // Marks that are already there cost less than new ones, so every write starts from none, as after a sync.
  db.exec("DELETE FROM search_dirty; DELETE FROM related_work_dirty; ANALYZE");
  db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA cache_size = -200000");
  return { db, file };
}

/** Steps and pages of `run(db)` in one transaction. Statements prepared inside are counted when they are finished. */
function measure({ db, file }, run) {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const statements = [];
  const counted = new Proxy(db, {
    get: (target, name) => {
      if (name === "prepare")
        return (sql) => {
          const statement = target.prepare(sql);
          statements.push(statement);
          return statement;
        };
      const value = target[name];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  db.exec("BEGIN IMMEDIATE");
  run(counted);
  const steps = statements.reduce((sum, statement) => sum + statement.stat("vmStep"), 0);
  db.exec("COMMIT");
  const pageSize = db.prepare("PRAGMA page_size").get().page_size;
  const pages = (statSync(`${file}-wal`).size - 32) / (pageSize + 24);
  return { steps, pages: Math.max(0, Math.round(pages)) };
}

const base = { ...trigger, name: "baseline", importInsert: trigger.insert, read: undefined };
base.importUpdate = (db, table, id, row) =>
  db.prepare(`UPDATE ${table} SET ${Object.keys(row).map((c) => `${c} = ?`)} WHERE id = ?`).run(...Object.values(row), id);

const CASES = [];
for (const [table, column] of Object.entries(TEXT)) {
  const pick = (db) => db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1 OFFSET 40`).get().id;
  CASES.push([`${table}: one row, content`, 1, (d, db, id) => d.update(db, table, { [column]: "'changed'" }, "id = :id", { id }), pick]);
}
CASES.push(
  ["sessions: one row, timestamp alone", 1, (d, db, id) => d.update(db, "sessions", { updated_at: LATER }, "id = :id", { id }), (db) => db.prepare("SELECT id FROM sessions LIMIT 1").get().id],
  ["outstanding_items: 1,000 rows, one statement", 1000, (d, db) => d.update(db, "outstanding_items", { text: "text || ' more'" }, "rowid IN (SELECT rowid FROM outstanding_items LIMIT 1000)")],
  ["knowledge: 300 new rows", 300, (d, db, rows) => rows.forEach((row) => d.insert(db, "knowledge", row)), (db) => rowsToCopy(db, "local")],
  ["import: 300 new Knowledge rows", 300, (d, db, rows) => { d.begin(db); rows.forEach((row) => d.importInsert(db, "knowledge", row, FILE_VERSION)); d.end(db); }, (db) => rowsToCopy(db, "file")],
  ["import: 300 Knowledge rows replaced", 300, (d, db, ids) => { d.begin(db); ids.forEach((id) => d.importUpdate(db, "knowledge", id, { body: "from the file" }, FILE_VERSION)); d.end(db); }, (db) => db.prepare("SELECT id FROM knowledge LIMIT 300").all().map(({ id }) => id)],
  ["cascade: 200 Sessions deleted", 200, (d, db, ids) => db.prepare("DELETE FROM sessions WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(ids)),
    // Sessions nothing cites, as the product deletes one only after it has emptied the citations.
    (db) => db.prepare("SELECT id FROM sessions WHERE id NOT IN (SELECT session_id FROM knowledge WHERE session_id IS NOT NULL) AND id NOT IN (SELECT source_session_id FROM outstanding_items) AND id NOT IN (SELECT checked_through_session_id FROM knowledge_pages WHERE checked_through_session_id IS NOT NULL) ORDER BY id LIMIT 200").all().map(({ id }) => id)],
);
function rowsToCopy(db, prefix) {
  return db.prepare("SELECT * FROM knowledge LIMIT 300").all().map((row, index) => {
    const copy = Object.fromEntries(Object.entries(row).filter(([c]) => !VERSION.includes(c) && c !== "walk_seq" && c !== "change_seq"));
    return { ...copy, id: `${prefix}-${index}`, idempotency_key: `${prefix}-${index}` };
  });
}

const machines = [base, ...DESIGNS].map((design, index) => ({ design, ...prepare(design === base ? null : design, index) }));
const results = {};
console.log("steps per row (added to the baseline) | pages of the transaction (added)\n");
console.log(["write".padEnd(46), "baseline", ...DESIGNS.map(({ name }) => name)].join(" | "));
for (const [name, rows, run, pick] of CASES) {
  const measured = machines.map(({ design, db, file }) => {
    const picked = pick?.(db);
    const { steps, pages } = measure({ db, file }, (counted) => run(design, counted, picked));
    return { steps: steps / rows, pages };
  });
  const [plain, ...others] = measured;
  results[name] = Object.fromEntries(others.map((each, index) => [DESIGNS[index].name, { steps: each.steps - plain.steps, pages: each.pages - plain.pages }]));
  const cell = ({ steps, pages }) => `+${Math.round(steps - plain.steps)}, +${pages - plain.pages}`;
  console.log([name.padEnd(46), `${Math.round(plain.steps)}, ${plain.pages}`, ...others.map(cell)].join(" | "));
}
const size = machines.map(({ db }) => {
  db.exec("VACUUM");
  return (db.prepare("PRAGMA page_count").get().page_count * 4096) / 1e6;
});
console.log(["file, MB".padEnd(46), size[0].toFixed(1), ...size.slice(1).map((each) => `+${(each - size[0]).toFixed(2)}`)].join(" | "));

// The file holds versions of 0 for old rows, so its size is that of an upgraded database, not of a much edited one.
const of = (name, design) => results[name][design];
console.log("");
check("a single edit costs at most 2 more pages in every design", Object.keys(TEXT).every((table) => DESIGNS.every(({ name }) => of(`${table}: one row, content`, name).pages <= 2)));
check("a timestamp alone writes no more pages in any design", DESIGNS.every(({ name }) => of("sessions: one row, timestamp alone", name).pages === 0));
check("an import row costs fewer steps with the flag than with the trigger alone", of("import: 300 Knowledge rows replaced", "flag").steps < of("import: 300 Knowledge rows replaced", "trigger").steps);
check("only the side table adds steps to a cascade", DESIGNS.every(({ name }) => of("cascade: 200 Sessions deleted", name).steps > 5 === (name === "side table")));
for (const { db } of machines) db.close();
finish();
