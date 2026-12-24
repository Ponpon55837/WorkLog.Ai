// 真值來源試作：(1) 欄位角色由真實 schema 算出；(2) 沒有洞的 SQL 字面值交給 SQLite 編譯，用 authorizer 取得它讀寫的表與欄位；
// 再和 boundaries.mjs 的掃描結果比。只讀，不寫產品。用法：node oracle.mjs <tree> <schema.db> <boundaries.mjs>
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { join, relative } from "node:path";
const [tree, dbPath, p5] = process.argv.slice(2);
const ts = createRequire(join(tree, "package.json"))("typescript");
const db = new DatabaseSync(dbPath, { readOnly: true });
// ---- (1) 欄位角色
const tables = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
const role = new Map(); // table.column -> role
for (const { name, sql } of tables) {
  let cols; try { cols = db.prepare(`PRAGMA table_xinfo("${name}")`).all(); } catch { continue; }
  const fks = new Set(db.prepare(`PRAGMA foreign_key_list("${name}")`).all().map((r) => r.from));
  for (const c of cols) {
    const type = (c.type || "").toUpperCase();
    const enumCheck = new RegExp(`\\b${c.name}\\b[^,\\n]*CHECK\\s*\\(\\s*${c.name}\\s+IN\\s*\\(`, "i").test(sql ?? "") || new RegExp(`CHECK\\s*\\(\\s*${c.name}\\s+IN\\s*\\(`, "i").test(sql ?? "");
    let r;
    if (/_json$/.test(c.name) || type === "BLOB") r = "content:json";
    else if (c.pk > 0) r = "key:pk";
    else if (fks.has(c.name)) r = "key:fk";
    else if (type === "INTEGER" || type === "REAL") r = "number";
    else if (enumCheck) r = "enum";
    else if (/_at$/.test(c.name)) r = "time(name)";
    else if (/(^|_)id$/.test(c.name)) r = "id(name)";
    else r = "content:text";
    role.set(`${name}.${c.name}`, r);
  }
}
const roleCount = {}; for (const r of role.values()) roleCount[r] = (roleCount[r] ?? 0) + 1;
console.log("schema tables", tables.length, "columns", role.size, JSON.stringify(roleCount));
writeFileSync("roles.tsv", [...role].map(([k, v]) => `${k}\t${v}`).sort().join("\n") + "\n");
// ---- (2) 沒有洞的 SQL 交給 SQLite 編譯
const src = join(tree, "packages/storage/src");
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.ts$/.test(e.name) ? [join(d, e.name)] : []));
let plain = 0, compiled = 0, failed = 0, holed = 0; const truth = new Map(); const fails = {};
let current; let viaTrigger = 0;
db.setAuthorizer((code, a1, a2, _d, trig) => {
  if (trig) { viaTrigger++; return 0; }
  if (code === 20 && a1 && !a1.startsWith("sqlite_")) current.push(["read", a1, a2]);
  else if (code === 18 || code === 9) current.push(["write", a1, ""]);
  else if (code === 23) current.push(["write", a1, a2]);
  return 0;
});
const SQLISH = /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/i;
for (const path of walk(src)) {
  const file = relative(src, path); const text = readFileSync(path, "utf8");
  const tree2 = ts.createSourceFile(file, text, 99, true);
  const visit = (n) => {
    if (ts.isTemplateExpression(n) && SQLISH.test(n.head.text)) holed++;
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && SQLISH.test(n.text)) {
      plain++; current = [];
      try { db.prepare(n.text); compiled++; const line = tree2.getLineAndCharacterOfPosition(n.getStart(tree2)).line + 1; truth.set(`${file}:${line}`, current); }
      catch (e) { failed++; const k = String(e.message).replace(/:.*/, "").slice(0, 40); fails[k] = (fails[k] ?? 0) + 1; }
    }
    ts.forEachChild(n, visit);
  };
  visit(tree2);
}
console.log("plain SQL literals", plain, "compiled", compiled, "failed", failed, JSON.stringify(fails), "| template SQL with holes", holed);
// ---- 與掃描結果比（檔案 × 表）
const run = (s) => execFileSync(process.execPath, [p5, "--root", tree, s], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
const touched = new Set(run("touched"));
const known = new Set(run("tables").map((l) => l.split("\t")[0]));
const missed = new Set(), outside = new Set();
for (const [at, uses] of truth) for (const [, table] of uses) { const k = `${at.replace(/:\d+$/, "")}\t${table}`; if (!touched.has(k)) (known.has(table) ? missed : outside).add(k); }
console.log("accesses inside triggers/views (skipped):", viaTrigger);
console.log("oracle (file,table) pairs missed by scanner:", missed.size, "| on tables the scanner does not know:", outside.size);
console.log([...missed].join("\n")); console.log("--unknown-to-scanner tables:", [...new Set([...outside].map((k) => k.split("\t")[1]))].join(","));
// ---- 欄位層級：掃描說的欄位 vs 真值（同一行）
let cmp = 0, colMiss = 0, starLines = 0; const examples = [];
for (const l of run("sql-statements")) {
  const [at, table, , star, cols] = l.split("\t"); const t = truth.get(at); if (!t) continue; cmp++;
  const real = new Set(t.filter(([v, tb]) => v === "read" && tb === table).map(([, , c]) => c));
  const said = new Set((cols ?? "").split(",").filter(Boolean));
  const lost = [...real].filter((c) => !said.has(c)); if (star === "*") starLines++;
  if (lost.length) { colMiss++; if (examples.length < 8) examples.push(`${at} ${table} scanner=[${[...said]}] star=${star} missing=[${lost}] roles=[${lost.map((c) => role.get(`${table}.${c}`))}]`); }
}
console.log("cross-domain reads comparable", cmp, "| scanner misses >=1 real column in", colMiss, "| star", starLines); console.log(examples.join("\n"));
writeFileSync("truth.json", JSON.stringify([...truth]));
