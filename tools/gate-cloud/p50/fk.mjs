// 哪些漏判可由外鍵解釋：寫入 T 時 SQLite 會讀父表（檢查）或改子表（CASCADE／SET NULL）。
import { DatabaseSync } from "node:sqlite"; import { readFileSync } from "node:fs";
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const truth = new Map(JSON.parse(readFileSync("truth.json", "utf8")));
const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map((r) => r.name);
const parents = new Map(), children = new Map();
for (const t of names) for (const fk of db.prepare(`PRAGMA foreign_key_list("${t}")`).all()) { (parents.get(t) ?? parents.set(t, new Set()).get(t)).add(fk.table); (children.get(fk.table) ?? children.set(fk.table, new Set()).get(fk.table)).add(t); }
const closure = (t, m, seen = new Set()) => { for (const c of m.get(t) ?? []) if (!seen.has(c)) { seen.add(c); closure(c, m, seen); } return seen; };
const missed = readFileSync("oracle.out", "utf8").split("\n").filter((l) => /^[a-z-]+\.ts\t/.test(l)).map((l) => l.split("\t"));
let explained = 0; const left = [];
for (const [file, table] of missed) {
  // 該檔案 plain 語句直接寫入的表
  const direct = new Set(); for (const [at, uses] of truth) if (at.startsWith(file + ":")) for (const [v, tb] of uses) if (v === "write") direct.add(tb);
  const viaFk = [...direct].some((d) => parents.get(d)?.has(table) || closure(d, children).has(table) || [...closure(d, children)].some((c) => parents.get(c)?.has(table)));
  if (viaFk) explained++; else left.push(`${file}\t${table}`);
}
console.log("missed", missed.length, "explained by foreign keys", explained, "left", left.length); console.log(left.join("\n"));
const cascade = closure("projects", children); console.log("DELETE FROM projects reaches", cascade.size, "tables by FK; sessions reaches", closure("sessions", children).size);
