// 5. What the list costs: one item with many contradictions, confirmed ten times.   node run-size.mjs <contradictions>
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Upgraded, scratch } from "./proto.mjs";
const count = Number(process.argv[2] ?? 200);
const one = new Upgraded("A", join(scratch, "size")).project();
const id = one.knowledge();
const other = one.session("s", { contradictedKnowledgeIds: [id] }).session.id;
// The rest are copies of that Session and its report: only their number matters here.
const copy = (table, from, change) => {
  const row = { ...one.db.prepare(`SELECT * FROM ${table} WHERE ${from}`).get(), ...change };
  for (const local of ["walk_seq", "change_seq", "receipt_revision"]) delete row[local]; // Numbered by the database.
  one.db.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
};
one.db.exec("BEGIN");
for (let i = 1; i < count; i += 1) {
  const s = crypto.randomUUID();
  copy("sessions", `id = '${other}'`, { id: s, idempotency_key: `k${i}` });
  copy("knowledge_feedback", `session_id = '${other}'`, { id: crypto.randomUUID(), session_id: s });
}
one.db.exec("COMMIT");
const size = () => { const text = JSON.stringify(one.export()); return [text.length, gzipSync(text).length]; };
const pages = () => one.db.prepare("PRAGMA page_count").get().page_count * one.db.prepare("PRAGMA page_size").get().page_size;
const [file, zipped, disk] = [...size(), pages()];
const times = [];
for (let i = 0; i < 10; i += 1) { const from = performance.now(); one.confirm(id); times.push(performance.now() - from); }
const [after, afterZipped] = size();
one.db.exec("UPDATE knowledge_feedback SET seen_json = NULL");
const [without] = size();
const kib = (bytes) => `${Math.round(bytes / 102.4) / 10} KiB`;
console.log(`${count} contradictions: one list ${kib(count * 39 + 1)}; ten confirmations add ${kib(after - without)} to the file of ${kib(file)}; gzip +${kib(afterZipped - zipped)} in all; database +${kib(pages() - disk)}; a confirmation ${times.sort((x, y) => x - y)[5].toFixed(1)} ms (median)`);
