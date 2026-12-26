// A wrong press for all, and the way back: by hand on every kind of change, and from the backup before the import.
//   node run-undo.mjs [hand|backup|later]
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { bulk, content, inQuestion, lib, questionsOf, rowOf } from "./bulk.mjs";
import * as lab from "./bulk.mjs";
import { apart, dump, fork, open, unlike } from "./apart.mjs";
import { fileOf, on, pair, take } from "./use.mjs";

const { restoreDatabase, initializeWorkIntelligenceDatabase } = { ...(await import("../../../packages/storage/dist/backup.js")), ...(await import("../../../packages/storage/dist/database-initialization.js")) };
const { check, finish } = lib;
const apply = (machine, file, choices) => (on(machine), lab.apply(machine, file, choices));
const preview = (machine, file, choices) => (on(machine), lab.preview(machine, file, choices));
/** What is asked. A held row is a notice, not a question, and may be told again. */
const asked = ({ listed }) => inQuestion(listed).length;
const contents = (machine) => JSON.stringify([...lab.versions.contentsOf(machine.store.db)].sort());

const unlikeRows = (x, y) => {
  const [p, q] = [x, y].map(({ store }) => lab.versions.contentsOf(store.db));
  return [...q].filter(([key, text]) => p.get(key) !== text).map(([key, text]) => `${key}: ${p.get(key)} | ${text}`).join("; ");
};

// 1. By hand. `edit(value)` is what a person can do; "none" is the row before anyone gave it that value.
const base = { root: undefined };
const meta = (fields) => (store, id) => store.updateSessionMetadata({ sessionId: id, ...fields });
const review = (reviewStatus) => (store, id) => store.reviewSessionDecision({ projectRoot: base.root, decisionId: id, reviewStatus });
const item = (status) => (store, id) => store.updateOutstandingItemStatus(id, status);
const note = (fields) => (store, id) => store.updateKnowledge({ projectRoot: base.root, knowledgeId: id, ...fields });
const page = (title, text) => (store, id) => store.updateKnowledgePage({ pageId: id, title, sections: [{ heading: "Fictional", content: text, sourceSessionIds: [store.db.prepare("SELECT id FROM sessions LIMIT 1").get().id] }] });
const CHANGES = {
  "sessions title": [(s, id) => s.updateSessionTitle({ sessionId: id, title: "Theirs" }), (s, id) => s.updateSessionTitle({ sessionId: id, title: "Mine" })],
  "sessions summary": [(s, id) => s.updateSessionSummary({ sessionId: id, idempotencyKey: "t", summary: "Theirs." }), (s, id, n) => s.updateSessionSummary({ sessionId: id, idempotencyKey: `m${n}`, summary: "Mine." })],
  "sessions work summary": [(s, id) => s.updateSessionWorkSummary({ sessionId: id, idempotencyKey: "wt", mode: "patch", workSummary: { outcomes: ["Theirs."] } }), (s, id, n) => s.updateSessionWorkSummary({ sessionId: id, idempotencyKey: `wm${n}`, mode: "patch", workSummary: { outcomes: ["Mine."] } })],
  "sessions files": [meta({ changedFiles: ["src/theirs.ts"] }), meta({ changedFiles: ["src/mine.ts"] })],
  "sessions verification": [meta({ verification: { status: "failed" } }), meta({ verification: { status: "partial" } })],
  "sessions commit": [meta({ git: { branch: "theirs", commitSha: "a".repeat(40) } }), meta({ git: { branch: "mine", commitSha: "b".repeat(40) } })],
  "sessions times": [meta({ startedAt: "2029-12-01T00:00:00.000Z", completedAt: "2029-12-01T01:00:00.000Z" }), meta({ startedAt: "2029-12-02T00:00:00.000Z", completedAt: "2029-12-02T01:00:00.000Z" })],
  "sessions void": [(s, id) => s.setSessionVoid({ sessionId: id, voided: true, reason: "Theirs." }), (s, id) => (s.setSessionVoid({ sessionId: id, voided: false }), s.setSessionVoid({ sessionId: id, voided: true, reason: "Mine." }))],
  "knowledge text": [note({ title: "Theirs", body: "Theirs." }), note({ title: "Mine", body: "Mine." })],
  "knowledge kind, tags, references, applies to": [note({ kind: "decision", tags: ["theirs"], references: ["theirs"], appliesTo: ["src/theirs.ts"] }), note({ kind: "pattern", tags: ["mine"], references: ["mine"], appliesTo: ["src/mine.ts"] })],
  "knowledge status": [note({ status: "archived" }), note({ status: "active", body: "Mine." })],
  "session_decisions answer": [review("rejected"), review("confirmed")],
  "outstanding_items status": [item("not_needed"), item("completed")],
  "knowledge_pages title": [page("Theirs", "Text of theirs."), page("Mine", "Text of mine.")],
};
const columnsApart = (table, x, y) => content.contentColumns(table).filter((column) => x[column] !== y[column]);
// Confirmations follow from the reports, and when something was done is not what it says.
const NOT_VERSIONS = new Set(["last_confirmed_at", "last_confirmed_session_id", "review_json", "voided_at", "reviewed_at"]);
const only = process.argv[2];
const parts = (name) => !only || only === name;
if (parts("hand")) {
console.log("1. By hand, after the wrong side was pressed. `both`: both had changed it. `only theirs`: here it had never been given (the row was in question for another reason)");
const left = {};
for (const [name, [theirs, mine]] of Object.entries(CHANGES)) {
  const table = name.split(" ")[0];
  const told = {};
  for (const kind of ["both", "only theirs"]) {
    const [a, b] = pair({ sessions: 2 });
    base.root = b.root;
    const { id } = b.store.db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1`).get();
    const plain = rowOf(b.store.db, `${table} ${id}`);
    on(a), theirs(a.store, id);
    if (kind === "both") on(b), mine(b.store, id, 1);
    // As at the upgrade: no order between the two.
    else for (const { store, name: author } of [a, b]) store.db.prepare("UPDATE row_versions SET vv = json_object(?, 1)").run(author);
    const file = fileOf(a);
    const was = rowOf(b.store.db, `${table} ${id}`);
    const keys = inQuestion(preview(b, file).listed);
    apply(b, file, bulk(keys, "file"));
    if (columnsApart(table, was, rowOf(b.store.db, `${table} ${id}`)).length === 0) throw new Error(`${name}, ${kind}: nothing was replaced`);
    // The nearest a person can do: give the old value again.
    const BACK = { "sessions title": (s) => s.updateSessionTitle({ sessionId: id, title: plain.title }), "sessions summary": (s) => s.updateSessionSummary({ sessionId: id, idempotencyKey: "p", summary: plain.summary }), "sessions work summary": (s) => s.updateSessionWorkSummary({ sessionId: id, idempotencyKey: "wp", mode: "patch", workSummary: { outcomes: JSON.parse(plain.work_summary_json).outcomes } }), "sessions files": meta({ changedFiles: JSON.parse(plain.changed_files_json ?? "[]") }), "sessions verification": meta({ verification: JSON.parse(plain.verification_json ?? "null") }), "sessions void": (s) => s.setSessionVoid({ sessionId: id, voided: false }), "knowledge text": note({ title: plain.title, body: plain.body }), "knowledge kind, tags, references, applies to": note({ kind: plain.kind, tags: [], references: [], appliesTo: [] }), "knowledge status": note({ status: "active" }), "outstanding_items status": item("pending"), "knowledge_pages title": page(plain.title, "Text.") };
    on(b);
    let refused = "";
    try {
      const result = kind === "both" ? mine(b.store, id, 2) : BACK[name] ? BACK[name](b.store, id) : "no operation gives it";
      if (typeof result === "string") refused = result;
    } catch (error) {
      refused = error.message.slice(0, 80);
    }
    const rest = columnsApart(table, was, rowOf(b.store.db, `${table} ${id}`)).filter((column) => !NOT_VERSIONS.has(column));
    told[kind] = rest.length === 0 ? "back" : `NOT back: ${rest.join(", ")}${refused ? ` (${refused})` : ""}`;
    a.store.close(), b.store.close();
  }
  left[name] = told;
  console.log(`  ${name}: both: ${told.both} | only theirs: ${told["only theirs"]}`);
}
check("where both had changed it, every value can be given again by hand", Object.entries(left).every(([, { both }]) => both === "back"), Object.entries(left).filter(([, { both }]) => both !== "back").map(([name]) => name).join(", "));
}

// 2. From the backup made before the import, with the product's own restore.
let taken = 0;
const backupOf = (machine) => {
  const file = join(lib.scratch, `backup-${(taken += 1)}.sqlite`);
  machine.store.db.prepare("VACUUM INTO ?").run(file);
  return file;
};
const restore = (machine, source, author) => {
  machine.store.close();
  restoreDatabase({ source, databasePath: machine.file, initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"), backupDirectory: join(lib.scratch, "safety") });
  return Object.assign(machine, open(machine, author));
};
if (parts("backup")) {
console.log("\n2. From the backup before the import (30 days apart, just upgraded)");
for (const wrong of ["file", "local"]) {
  const right = wrong === "file" ? "local" : "file";
  const { a, b, file } = apart(11, { upgrade: true });
  const before = dump(b.store.db);
  const copy = backupOf(b);
  const keys = inQuestion(preview(b, file).listed);
  const good = fork(b);
  apply(good, file, bulk(keys, right));
  const wanted = contents(good);
  console.log(` wrong side "${wrong}", ${questionsOf(b.store.db, file, keys).length} questions`);
  apply(b, file, bulk(keys, wrong));
  const pressed = backupOf(b);

  restore(b, copy);
  // `change_revisions` numbers the database for the pages that are open: a restore gives it a new id on purpose.
  const rows = Object.entries(unlike(before, dump(b.store.db))).filter(([name]) => !name.startsWith("change_revisions."));
  check("  restored: every row of every table is what it was", rows.length === 0, JSON.stringify(rows));
  Object.assign(b, (b.store.close(), open(b, "B2")));
  check("  the same file asks the same again", JSON.stringify(inQuestion(preview(b, file).listed).sort()) === JSON.stringify([...keys].sort()));
  apply(b, file, bulk(keys, right));
  check("  and the other side gives what a right first press gives", contents(b) === wanted);
  const other = fork(a);
  const back = take(other, b);
  check("  the other computer follows without a question", asked(back) === 0 && contents(other) === contents(b), `${asked(back)} asked, ${unlikeRows(other, b)}`);
  b.store.close(), other.store.close();

  // The other computer had already taken the wrong answers.
  const spread = fork(a);
  const wrongly = open({ ...b, name: "B", file: pressed });
  take(spread, wrongly);
  wrongly.store.close();
  const plainly = join(lib.scratch, `only-${wrong}.sqlite`);
  copyFileSync(copy, plainly);
  const silent = open({ ...b, file: plainly }, "B3");
  const listed = asked(take(silent, spread));
  const lost = keys.filter((key) => JSON.stringify(rowOf(silent.store.db, key)) !== JSON.stringify(rowOf(good.store.db, key)) && lab.versions.contentsOf(silent.store.db).get(key) !== lab.versions.contentsOf(good.store.db).get(key)).length;
  console.log(`  after both had it: restore, then the other computer's new file: ${listed} asked, ${lost} of ${keys.length} rows wrong again without a question`);
  silent.store.close();
  const again = join(lib.scratch, `again-${wrong}.sqlite`);
  copyFileSync(copy, again);
  const kept = open({ ...b, file: again }, "B4");
  apply(kept, file, bulk(keys, right));
  const sent = fileOf(spread);
  const asks = inQuestion(preview(kept, sent).listed);
  check("  restore, the old file again with the right side, then the new file: every wrong row is asked", asks.length === keys.length, `${asks.length} of ${keys.length}`);
  apply(kept, sent, bulk(asks, "local"));
  check("  and one press more ends it", contents(kept) === wanted);
  const end = take(spread, kept);
  check("  on both", asked(end) === 0 && contents(spread) === wanted, `${asked(end)} asked, ${unlikeRows(spread, good)}`);
  for (const machine of [kept, spread, good, a]) machine.store.close();
}
}

// 3. Work done here after the wrong press is not lost: export it first, and take that file last.
if (parts("later")) {
console.log("\n3. Found out a day later");
  const { a, b, file } = apart(12, { upgrade: true });
  const copy = backupOf(b);
  const keys = inQuestion(preview(b, file).listed);
  apply(b, file, bulk(keys, "file"));
  const { id } = lib.finalize(b, "later");
  const noted = lib.knowledge(b, "later note").id;
  const later = fileOf(b);
  restore(b, copy, "B2");
  apply(b, file, bulk(keys, "local"));
  const asks = inQuestion(preview(b, later).listed);
  apply(b, later, bulk(asks, "local"));
  const good = open({ ...b, file: copy }, "C");
  apply(good, file, bulk(keys, "local"));
  const [now, wanted] = [b, good].map(({ store }) => lab.versions.contentsOf(store.db));
  check("the later work is there, every answer is the right one", Boolean(b.store.getSessionById(id)) && rowOf(b.store.db, `knowledge ${noted}`)?.status === "active" && [...wanted].every(([key, text]) => now.get(key) === text), unlikeRows(b, good));
  console.log(`  asked again by the own file: ${asks.length} of ${keys.length}`);
  for (const machine of [a, b, good]) machine.store.close();
}
finish();
