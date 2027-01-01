// wi-owed.mjs <finalize payload>: the open items this work has to answer for, before it may be saved (12-26, #737).
//   owed(s) = newest 8 { i pending | source(i) in related(s), or source(i) names an issue number that s's title names, in the last 14 days }
//   answered(i) <=> i in resolvedOutstandingItemIds, or wi-open.tsv says where i is done, or "<id prefix> still" in <payload>.open
// v2 (01-01): .open was copied from the last record each time, so it answered for items nobody looked at, and a tested one stayed open.
//   own(s) = { i pending | the row of i in wi-open.tsv names a branch claude/<x> that the payload names }
//   answered(i in own) <=> resolved, or "<id prefix> still：<reason, 4 letters or more>" in <payload>.open
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
const p = process.argv[2];
const x = JSON.parse(readFileSync(p, "utf8")).arguments?.arguments ?? {};
const d = new DatabaseSync(new URL("real/work.sqlite", import.meta.url).pathname, { readOnly: true });
if (d.prepare("SELECT 1 FROM sessions WHERE idempotency_key=?").get(x.idempotencyKey ?? "")) process.exit(0);
const nums = new Set(String(x.title).match(/#\d+/g) ?? []);
nums.delete("#659"); // the umbrella issue names nearly all work
const from = new Date(Date.now() - 14 * 864e5).toISOString();
const related = new Set(x.relatedSessionIds ?? []);
const done = new Set(x.resolvedOutstandingItemIds ?? []);
const side = p.replace(/json$/, "open");
const still = existsSync(side) ? readFileSync(side, "utf8").split("\n").filter((l) => / still\b/.test(l)).map((l) => l.split(" ")[0]) : [];
const table = new URL("wi-open.tsv", import.meta.url).pathname;
const rows = existsSync(table) ? readFileSync(table, "utf8").split("\n").map((l) => l.split("\t")).filter((r) => r.length > 2) : [];
const placed = new Map(rows.map((r) => [r[0], r.slice(2).join(" ")]));
const said = JSON.stringify(x);
const named = new Set(said.match(/claude\/[a-z0-9][a-z0-9-]*[a-z0-9]/g) ?? []);
const reasons = existsSync(side) ? readFileSync(side, "utf8").split("\n").filter((l) => / still：.{4,}/.test(l)).map((l) => l.split(" ")[0]) : [];
const own = d.prepare("SELECT id, text FROM outstanding_items WHERE status='pending'").all()
  .filter((r) => (placed.get(r.id.slice(0, 8))?.match(/claude\/[a-z0-9][a-z0-9-]*[a-z0-9]/g) ?? []).some((b) => named.has(b)))
  .filter((r) => !done.has(r.id) && !reasons.includes(r.id.slice(0, 8)));
if (own.length) {
  console.error(`擋：這條分支名下的 ${own.length} 個待辦還沒交代。做完的放進 resolvedOutstandingItemIds；沒做完寫進 ${side}：「<id 前 8 碼> still：<原因>」`);
  for (const r of own) console.error(`${r.id} | ${r.text.slice(0, 90)}`);
  process.exit(1);
}
const owed = d
  .prepare("SELECT i.id, i.text, s.id sid, s.title FROM outstanding_items i JOIN sessions s ON s.id=i.source_session_id WHERE i.status='pending' AND s.voided_at IS NULL AND s.completed_at>=? ORDER BY s.completed_at DESC, i.position")
  .all(from)
  .filter((r) => related.has(r.sid) || (r.title.match(/#\d+/g) ?? []).some((n) => nums.has(n)))
  .slice(0, 8)
  .filter((r) => !done.has(r.id) && !placed.has(r.id.slice(0, 8)) && !still.some((q) => q.length >= 8 && r.id.startsWith(q)));
if (!owed.length) process.exit(0);
console.error(`擋：這筆工作延續的 ${owed.length} 個待辦還沒表態。做完的放進 resolvedOutstandingItemIds；還在的寫進 ${side}，一行「<id 前 8 碼> still」`);
for (const r of owed) console.error(`${r.id} | ${r.title.slice(0, 28)} | ${r.text.slice(0, 80)}`);
process.exit(1);
