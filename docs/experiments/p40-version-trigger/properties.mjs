// The four requirements on one design, on rows the product wrote. Expected values come from two places that know nothing
// of the design: the rows before and after each write, compared column by column here, and an untouched copy of the same
// file that runs the same writes (its counter, stamps and search marks are what the design must leave).
import { copyFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { TABLES, VERSION, contentColumns } from "./designs.mjs";
import { WorkIntelligenceStore, expect, finalize, knowledge, newMachine, open } from "./lib.mjs";

const LATER = "2031-01-01T00:00:00.000Z";

/** One Session that will be deleted and is cited everywhere, one that stays, and rows of all five tables. */
export function seed(name) {
  const machine = newMachine(name);
  const { store, root, file } = machine;
  const doomed = finalize(machine, "doomed");
  const kept = finalize(machine, "kept");
  const cited = [1, 2, 3].map((n) => knowledge(machine, `cites-${n}`, { sessionId: doomed.id }));
  finalize(machine, "applies", { appliedKnowledgeIds: [cited[2].id] });
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
  const sections = [{ heading: "Fictional", content: "Fictional text.", sourceSessionIds: [kept.id] }];
  const page = { projectRoot: root, slug: "architecture", idempotencyKey: "page", sections };
  expect(store.saveKnowledgePage(page), "knowledge_page_saved");
  store.close();
  const db = open(file);
  // Citations the product makes on other paths, written the way those paths write them.
  db.prepare("UPDATE knowledge SET last_confirmed_session_id = ?, last_confirmed_at = ? WHERE id = ?").run(
    doomed.id,
    LATER,
    cited[1].id,
  );
  db.prepare("UPDATE knowledge SET last_confirmed_at = ? WHERE id = ?").run(LATER, cited[0].id);
  db.prepare("UPDATE knowledge_pages SET checked_through_session_id = ?").run(doomed.id);
  db.prepare("UPDATE session_decisions SET knowledge_id = ? WHERE session_id = ?").run(cited[1].id, kept.id);
  db.exec("DELETE FROM search_dirty");
  const first = (table) => db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1`).get().id;
  const own = (table, column) => db.prepare(`SELECT id FROM ${table} WHERE ${column} = ?`).get(kept.id).id;
  const ids = {
    sessions: kept.id,
    knowledge: cited[0].id,
    session_decisions: own("session_decisions", "session_id"),
    outstanding_items: own("outstanding_items", "source_session_id"),
    knowledge_pages: first("knowledge_pages"),
  };
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return { file, ids, doomed: doomed.id, citedDecision: cited[1].id };
}

const quoted = (value) => (value === null ? "NULL" : `'${value}'`);
const EDITS = {
  sessions: { text: "title", nullable: "external_session_id", time: "updated_at", local: { receipt_revision: "receipt_revision + 1", redaction_count: "5" } },
  knowledge: { text: "body", nullable: "supersedes_id", time: "updated_at", local: { convention_confirmed_at: quoted(LATER) } },
  session_decisions: { text: "text", nullable: "review_reason" },
  outstanding_items: { text: "text", nullable: "retired_at", time: "updated_at" },
  knowledge_pages: { text: "title", nullable: "covered_through_session_id", time: "updated_at", local: { reviewed_through_revision: "9" } },
};

/** The writes: `run(write, db)` where `write.update(table, set, where)`. `deletes`: the write is a permanent deletion. */
function operations({ ids, doomed, citedDecision }) {
  const list = [];
  const add = (name, run, deletes = false) => list.push({ name, run, deletes });
  for (const table of TABLES) {
    const { text, nullable, time, local } = EDITS[table];
    const one = `id = '${ids[table]}'`;
    add(`${table}: text changes`, (w) => w.update(table, { [text]: "'changed'" }, one));
    add(`${table}: NULL to a value`, (w) => w.update(table, { [nullable]: quoted(LATER) }, one));
    add(`${table}: a value to NULL`, (w) => w.update(table, { [nullable]: "NULL" }, one));
    add(`${table}: the same value again`, (w) => w.update(table, { [text]: text }, one));
    if (time) add(`${table}: timestamp alone`, (w) => w.update(table, { [time]: quoted(LATER) }, one));
    if (local) add(`${table}: local columns alone`, (w) => w.update(table, local, one));
    add(`${table}: one statement, some rows change`, (w) =>
      w.update(table, { [text]: `CASE WHEN rowid % 2 = 0 THEN ${text} || ' more' ELSE ${text} END` }, "1"),
    );
    add(`${table}: UPDATE OR IGNORE`, (w) => w.update(table, { [text]: "'once more'" }, one, "OR IGNORE "));
  }
  add("knowledge: a person withdraws a manual confirmation", (w) =>
    w.update("knowledge", { last_confirmed_at: "NULL" }, `id = '${ids.knowledge}'`),
  );
  add("knowledge: another Session confirms", (w) =>
    w.update("knowledge", { last_confirmed_session_id: quoted(ids.sessions), last_confirmed_at: quoted(LATER) }, `id = '${ids.knowledge}'`),
  );
  add("foreign key: ON DELETE SET NULL from a Session", (w, db) => {
    // The pair has no foreign key, and the baseline refuses a row that still names a Session that is gone.
    db.prepare(
      "UPDATE knowledge SET last_confirmed_session_id = NULL, last_confirmed_at = NULL WHERE last_confirmed_session_id = ?",
    ).run(doomed);
    // Inside a foreign key action SQLite drops the marks' OR IGNORE, so a row already marked would stop the delete.
    db.exec("DELETE FROM search_dirty");
    db.prepare("DELETE FROM outstanding_items WHERE source_session_id = ?").run(doomed);
    db.prepare("DELETE FROM sessions WHERE id = ?").run(doomed);
  }, true);
  add("foreign key: ON DELETE SET NULL from Knowledge", (w, db) => {
    db.exec("DELETE FROM search_dirty");
    db.prepare("DELETE FROM knowledge WHERE id = ?").run(citedDecision);
  }, true);
  return list;
}

const rowsOf = (db) =>
  new Map(
    TABLES.flatMap((table) =>
      db.prepare(`SELECT * FROM ${table}`).all().map((row) => [`${table} ${row.id}`, { table, row }]),
    ),
  );
const counterOf = (db) => db.prepare("SELECT data_revision AS n FROM change_revisions").get().n;
/** What the baseline's own triggers leave: the counter, the row stamps and the search and related-work marks. */
function traces(db) {
  const all = (sql) => JSON.stringify(db.prepare(sql).all());
  return [
    counterOf(db),
    all("SELECT id, walk_seq, change_seq FROM sessions ORDER BY id"),
    all("SELECT id, walk_seq, change_seq FROM knowledge ORDER BY id"),
    all("SELECT id, walk_seq FROM outstanding_items ORDER BY id"),
    all("SELECT * FROM search_dirty ORDER BY 1, 2"),
    all("SELECT * FROM related_work_dirty ORDER BY 1"),
  ].join("\n");
}
const project = (table, row) => JSON.stringify(contentColumns(table).map((column) => row[column]));
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function copyOf(world, name) {
  const file = `${world.file}.${name}`;
  copyFileSync(world.file, file);
  return open(file);
}

let runs = 0;
/** Runs every write on `design` and on an untouched copy; returns the requirement and the write of each failure. */
export function broken(world, design, { options = {}, recursive = false, rawWrites = false, forgetVersion = false } = {}) {
  runs += 1;
  const plain = copyOf(world, `plain-${runs}`);
  const db = copyOf(world, `design-${runs}`);
  if (recursive) for (const each of [plain, db]) each.exec("PRAGMA recursive_triggers = ON");
  design.install(db, "A", options);
  const failures = [];
  const fail = (requirement, name) => failures.push(`${requirement}: ${name}`);
  const raw = (target) => ({
    update: (table, set, where, or = "") =>
      target.exec(`UPDATE ${or}${table} SET ${Object.entries(set).map(([c, sql]) => `${c} = ${sql}`).join(", ")} WHERE ${where}`),
  });
  const own = rawWrites
    ? raw(db)
    : { update: (table, set, where, or) => (or && design.name !== "write function" ? raw(db).update(table, set, where, or) : design.update(db, table, set, where, {}, options)) };

  // A write that moves the counter once too often leaves it ahead for good: only the write that did it is reported.
  let ahead = 0;
  const compareTraces = (name) => {
    const now = counterOf(db) - counterOf(plain);
    if (now !== ahead) fail("4 stamps", `${name} (counter ${now - ahead > 0 ? "+" : ""}${now - ahead})`);
    else if (now === 0 && traces(db) !== traces(plain)) fail("4 stamps", name);
    ahead = now;
  };

  let updates = 0;
  for (const { name, run, deletes } of operations(world)) {
    const before = rowsOf(db);
    const versions = new Map([...before].map(([key, { table, row }]) => [key, design.read(db, table, row.id)]));
    run(raw(plain), plain);
    run(own, db);
    for (const [key, { table, row }] of rowsOf(db)) {
      const old = before.get(key);
      const was = versions.get(key);
      const is = design.read(db, table, row.id);
      const moved = !deletes && project(table, old.row) !== project(table, row);
      const expected = moved ? { v: [was.v[0] + 1, "A"], prev: was.v } : was;
      if (moved) updates += 1;
      if (!same(is, expected)) fail(deletes ? "3 deletion" : "1 allocation", name);
    }
    compareTraces(name);
  }

  // Imports: the file's version is what the row holds afterwards, whether its content differs or not.
  const given = { v: [41, "B"], prev: [40, "A"] };
  for (const table of TABLES) {
    const id = world.ids[table];
    const { row } = rowsOf(db).get(`${table} ${id}`) ?? {};
    if (!row) continue;
    const { text } = EDITS[table];
    for (const [name, value, version] of [
      ["content and version", "from the file", given],
      ["version alone", "from the file", { v: [42, "B"], prev: given.v }],
    ]) {
      design.begin(db);
      design.importUpdate(db, table, id, { [text]: value }, version);
      design.end(db);
      raw(plain).update(table, { [text]: quoted(value) }, `id = '${id}'`);
      if (forgetVersion) design.setVersion(db, table, id, { v: [7, "A"], prev: [6, "A"] });
      if (!same(design.read(db, table, id), version)) fail("2 import", `${table}: ${name}`);
      compareTraces(`import into ${table}: ${name}`);
    }
    if (table === "sessions" || table === "knowledge" || table === "outstanding_items") {
      const copy = Object.fromEntries(
        Object.entries(row).filter(([c]) => !VERSION.includes(c) && c !== "walk_seq" && c !== "change_seq"),
      );
      const added = { ...copy, id: "added", ...(copy.idempotency_key ? { idempotency_key: "added" } : { position: 7 }) };
      design.begin(db);
      design.importInsert(db, table, added, given);
      design.end(db);
      plain
        .prepare(`INSERT INTO ${table} (${Object.keys(added)}) VALUES (${Object.keys(added).map(() => "?")})`)
        .run(...Object.values(added));
      if (!same(design.read(db, table, "added"), given)) fail("2 import", `${table}: a new row`);
      compareTraces(`import into ${table}: a new row`);
      const local = { ...added, id: "local", ...(copy.idempotency_key ? { idempotency_key: "local" } : { position: 8 }) };
      design.insert(db, table, local);
      if (!same(design.read(db, table, "local"), { v: [1, "A"], prev: [0, null] })) fail("1 allocation", `${table}: a new row`);
      plain.prepare(`INSERT INTO ${table} (${Object.keys(local)}) VALUES (${Object.keys(local).map(() => "?")})`).run(...Object.values(local));
    }
  }
  // After an import the next local write counts on from the file's version.
  const { sessions } = world.ids;
  const last = design.read(db, "sessions", sessions).v;
  own.update("sessions", { title: "'after the import'" }, `id = '${sessions}'`);
  if (!same(design.read(db, "sessions", sessions), { v: [last[0] + 1, "A"], prev: last })) fail("1 allocation", "after an import");
  plain.close();
  db.close();
  return { failures: [...new Set(failures)], updates };
}

/** The product's own permanent deletion of the cited Session, by the built store, on a file that has the design. */
export function brokenByProductDeletion(world, design, options = {}) {
  runs += 1;
  const file = `${world.file}.product-${runs}`;
  copyFileSync(world.file, file);
  let db = open(file);
  design.install(db, "A", options);
  db.close();
  const store = new WorkIntelligenceStore(file);
  expect(store.setSessionVoid({ sessionId: world.doomed, voided: true, reason: "Fictional reason." }), "session_void_updated");
  const read = () => {
    const reader = new DatabaseSync(file, { readOnly: true });
    const found = new Map([...rowsOf(reader)].map(([key, { table, row }]) => [key, { row, version: design.read(reader, table, row.id) }]));
    reader.close();
    return found;
  };
  const before = read();
  store.deleteSession(world.doomed);
  const after = read();
  store.close();
  const emptied = [...after].filter(([key, { row }]) => {
    const old = before.get(key).row;
    return ["session_id", "last_confirmed_session_id", "checked_through_session_id"].some((c) => old[c] === world.doomed && row[c] === null);
  });
  const moved = [...after].filter(([key, { version }]) => !same(version, before.get(key).version)).map(([key]) => key.split(" ")[0]);
  return { emptied: emptied.length, moved };
}
