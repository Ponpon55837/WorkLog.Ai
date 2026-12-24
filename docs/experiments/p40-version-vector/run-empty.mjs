// D. Rows from before the upgrade have an empty vector. First every pair of vectors with equal and with other content,
// through the product's import, for each of the five tables; then every short history around an upgrade.
//   node run-empty.mjs
import { URL } from "node:url";
import { Worker } from "node:worker_threads";
import { content, lib, versions } from "./lab.mjs";

const { check, finish } = lib;
const { TABLES } = content;
const json = (value) => JSON.stringify(value);

const [a, b] = ["empty-a", "empty-b"].map((name) => lib.newMachine(name, "Fictional"));
for (const machine of [a, b]) versions.install(machine.store.db, machine === a ? "A" : "B");
const session = lib.finalize(a, "one");
lib.knowledge(a, "note", { sessionId: session.id });
a.store.requestKnowledgePageUpdate({ projectRoot: a.root, slug: "architecture" });
lib.expect(a.store.saveKnowledgePage({ projectRoot: a.root, slug: "architecture", idempotencyKey: "page", sections: [{ heading: "Fictional", content: "Fictional text.", sourceSessionIds: [session.id] }] }), "knowledge_page_saved");
const remap = [{ from: a.root, to: b.root }];
versions.importFile(b, versions.exported(a), "compared", { remap });

const COLUMN = { sessions: "title", knowledge: "body", session_decisions: "review_reason", outstanding_items: "status", knowledge_pages: "title" };
const TIME = { sessions: "content_updated_at", session_decisions: "reviewed_at" };
const VECTORS = [{}, { A: 1 }, { B: 1 }, { A: 1, B: 1 }];
/** One import; the row on either side is set to its content, its vector and its write time first. */
function one(table, file, local, same, newer, rule) {
  const { id } = a.store.db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1`).get();
  const words = table === "outstanding_items" ? ["completed", "not_needed"] : ["From the file.", "From here."];
  for (const { store } of [a, b]) {
    const here = store === b.store;
    const value = here && !same ? words[1] : words[0];
    const at = `2031-01-0${here === (newer === "local") ? 2 : 1}T00:00:00.000Z`;
    if (table === "session_decisions") store.db.prepare("UPDATE session_decisions SET review_status = 'rejected', reviewed_by = 'user' WHERE id = ?").run(id);
    store.db.prepare(`UPDATE ${table} SET ${COLUMN[table]} = ?, ${TIME[table] ?? "updated_at"} = ? WHERE id = ?`).run(value, at, id);
    versions.write(store.db, table, id, here ? local : file);
  }
  const key = `${table} ${id}`;
  const before = versions.contentsOf(b.store.db).get(key);
  const { listed } = versions.importFile(b, versions.exported(a), "compared", { remap, rule });
  return { changed: versions.contentsOf(b.store.db).get(key) !== before, listed: listed.has(key), vv: versions.read(b.store.db, table, id) };
}
/** What the import may not do, said without the rule: the words of this computer, the list and the vector. */
function faults(rule) {
  const found = [];
  let cases = 0;
  for (const table of TABLES)
    for (const file of VECTORS)
      for (const local of VECTORS)
        for (const same of [true, false])
          for (const newer of ["file", "local"]) {
            cases += 1;
            const { changed, listed, vv } = one(table, file, local, same, newer, rule);
            const name = `${table} file ${json(file)} here ${json(local)} ${same ? "same" : "other"} content, ${newer} newer`;
            const unordered = json(file) === "{}" || json(local) === "{}";
            if (same && (listed || changed)) found.push(`${name}: listed or changed`);
            if (same && ["A", "B"].some((author) => (vv[author] ?? 0) !== Math.max(file[author] ?? 0, local[author] ?? 0))) found.push(`${name}: vector ${json(vv)}`);
            if (!same && unordered && changed) found.push(`${name}: overwritten`);
            if (!same && unordered && !listed) found.push(`${name}: not listed`);
          }
  return { found, cases };
}
const right = faults();
check(`${right.cases} pairs (5 tables, 4 × 4 vectors, same or other content, file or here newer by time): an empty vector never decides`, right.found.length === 0, right.found.slice(0, 4).join("\n      "));
const wrong = faults({ emptyIsUnknown: false }).found;
const of = (what) => wrong.filter((each) => each.endsWith(what)).length;
check(`wrong rule, an empty vector compared like any other: ${of("overwritten")} overwritten, ${of("not listed")} not listed; e.g. ${wrong.find((each) => each.endsWith("overwritten"))}`, of("overwritten") > 0 && of("not listed") > 0);
for (const { store } of [a, b]) store.close();

const words = (letters, most) => {
  const all = [""];
  for (let from = 0, length = 1; length <= most; length += 1) {
    const end = all.length;
    for (; from < end; from += 1) for (const letter of letters) all.push(all[from] + letter);
  }
  return all;
};
// Up to one edit on each side and one exchange: every way two copies can stand to each other at the upgrade.
const PAST = ["", "a", "b", "ab", "a>", "b<", "ab>", "ab<"];
const NEXT = words("ab<>o", 2);
const upgrades = [["empty"], ["content"], ["empty", { emptyIsUnknown: false }]].flatMap(([start, rule]) => (rule ? ["", "a", "ab"] : PAST).flatMap((past) => NEXT.map((next) => ({ past, next, start, rule }))));
const results = [];
await Promise.all(
  [0, 1, 2, 3].map(
    (index) =>
      new Promise((done, fail) => {
        const worker = new Worker(new URL("./moments-worker.mjs", import.meta.url), { workerData: { upgrades: upgrades.filter((_, at) => at % 4 === index) } });
        worker.on("message", (message) => results.push(message)).on("error", fail).on("exit", done);
      }),
  ),
);
console.log(`\nhistories around an upgrade: ${PAST.length} before × ${NEXT.length} after (the wrong rule: 3 before)`);
const LOST = ["overwritten", "missed", "silent"];
for (const [name, start, bad] of [["rows start empty", "empty", false], ["rows start with an author named by their content", "content", false], ["wrong rule, empty compared like any other", "empty", true]]) {
  const own = results.filter((each) => each.start === start && each.wrong === bad);
  const total = (kind) => own.reduce((n, each) => n + (each.found[kind] ?? each.end[kind]), 0);
  const failing = own.filter((each) => LOST.some((kind) => each.found[kind] > 0) || each.end["other content, not listed"] > 0).sort((x, y) => (x.past + x.next).length - (y.past + y.next).length);
  const needless = own.filter((each) => each.found["false divergence"] > 0).sort((x, y) => (x.past + x.next).length - (y.past + y.next).length);
  console.log(`  ${name}: ${own.length} histories, ${own.filter(({ listed }) => listed).length} end with a listed row; ${needless.length} list a row one side had seen${needless[0] ? ` (shortest: "${needless[0].past}" upgrade "${needless[0].next}")` : ""}; overwritten ${total("overwritten")}, missed ${total("missed")}, silent ${total("silent")}, apart and not listed ${total("other content, not listed")}`);
  if (bad) check(`it loses words: ${failing.length} histories, shortest "${failing[0]?.past}" upgrade "${failing[0]?.next}"`, failing.length > 0);
  else check(`${name}: nothing overwritten, missed or silent; every history stops`, failing.length === 0 && own.every(({ rounds }) => Number.isFinite(rounds)), failing.slice(0, 3).map(({ past, next, found }) => `"${past}" upgrade "${next}" ${json(found)}`).join("; "));
}
finish();
