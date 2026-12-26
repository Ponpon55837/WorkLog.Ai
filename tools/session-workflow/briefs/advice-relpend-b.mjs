// 乙：全部待辦評分一次。合成資料；不跑產品程式。node b.mjs <N> [itemsPerSession] [itemChars] [files]
import { DatabaseSync } from "node:sqlite";
const SL = +process.argv[7] || 2000; const N = +process.argv[2] || 2000, IPS = +process.argv[3] || 2, IC = +process.argv[4] || 120, NF = +process.argv[5] || 8;
const words = Array.from({ length: 4000 }, (_, i) => "w" + ((i * 2654435761) >>> 0).toString(36));
let seed = 11; const r = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
const zipf = () => Math.min(r(4000), r(4000), r(4000));
let pool = ""; while (pool.length < 3e6) pool += words[zipf()] + (r(9) === 0 ? ` #${r(900)} ` : " ");
const text = (n) => { const a = r(pool.length - n); return pool.slice(a, a + n); };
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE s(id INTEGER PRIMARY KEY, title TEXT, summary TEXT, files TEXT); CREATE TABLE i(id INTEGER PRIMARY KEY, sid INT, text TEXT, status TEXT); CREATE INDEX ix ON i(status, sid)");
db.exec("BEGIN"); const is = db.prepare("INSERT INTO s VALUES(?,?,?,?)"), ii = db.prepare("INSERT INTO i VALUES(?,?,?,'pending')");
const t0 = performance.now();
for (let k = 0; k < N / IPS; k++) { is.run(k, text(60), text(SL), JSON.stringify(Array.from({ length: NF }, () => `src/${words[r(300)]}/${words[r(4000)]}.ts`))); for (let j = 0; j < IPS; j++) ii.run(k * IPS + j, k, text(IC)); }
db.exec("COMMIT");
const mode = process.argv[6] || "mid";
const base = mode === "rare" ? 3000 : mode === "common" ? 0 : 400;
const terms = Array.from({ length: 24 }, (_, k) => words[base + k * (mode === "common" ? 1 : 37)]);
const paths = Array.from({ length: 20 }, (_, k) => mode === "rare" ? `lib/${words[k]}` : `src/${words[k * 13]}`);
// Aho–Corasick：一次掃描回傳命中的詞集合（位元遮罩）
function ac(pats) { const go = [new Map()], fail = [0], out = [0];
  pats.forEach((p, n) => { let s = 0; for (const c of p) { let t = go[s].get(c); if (t === undefined) { t = go.length; go.push(new Map()); fail.push(0); out.push(0); go[s].set(c, t); } s = t; } out[s] |= 1 << n; });
  const q = [...go[0].values()]; for (let h = 0; h < q.length; h++) { const s = q[h]; for (const [c, t] of go[s]) { let f = fail[s]; while (f && !go[f].has(c)) f = fail[f]; const g = go[f].get(c); fail[t] = g !== undefined && g !== t ? g : 0; out[t] |= out[fail[t]]; q.push(t); } }
  return (str) => { let s = 0, m = 0; for (let k = 0; k < str.length; k++) { const c = str[k]; while (s && !go[s].has(c)) s = fail[s]; s = go[s].get(c) ?? 0; m |= out[s]; } return m; }; }
// 表格版：字元先對到類別，再查完整的狀態轉移表（DFA），每字一次查表
function acTable(pats) { const cls = new Uint16Array(65536); let C = 1; for (const p of pats) for (let k = 0; k < p.length; k++) { const c = p.charCodeAt(k); if (!cls[c]) cls[c] = C++; }
  const trie = [new Int32Array(C).fill(-1)], out = [0];
  pats.forEach((p, n) => { let s = 0; for (let k = 0; k < p.length; k++) { const c = cls[p.charCodeAt(k)]; if (trie[s][c] < 0) { trie[s][c] = trie.length; trie.push(new Int32Array(C).fill(-1)); out.push(0); } s = trie[s][c]; } out[s] |= 1 << n; });
  const fail = new Int32Array(trie.length), q = []; for (let c = 0; c < C; c++) { if (trie[0][c] < 0) trie[0][c] = 0; else q.push(trie[0][c]); }
  for (let h = 0; h < q.length; h++) { const s = q[h]; out[s] |= out[fail[s]]; for (let c = 0; c < C; c++) { const t = trie[s][c]; if (t < 0) trie[s][c] = trie[fail[s]][c]; else { fail[t] = trie[fail[s]][c]; q.push(t); } } }
  const T = new Int32Array(trie.length * C), O = Int32Array.from(out); trie.forEach((row, s) => T.set(row, s * C));
  return (str) => { let s = 0, m = 0; for (let k = 0, n = str.length; k < n; k++) { s = T[s * C + cls[str.charCodeAt(k)]]; m |= O[s]; } return m; }; }
const scanT = acTable(terms); const cntT = (s) => pop(scanT(s));
function pop(m) { let c = 0; while (m) { m &= m - 1; c++; } return c; }
const scan = ac(terms); const P3 = paths.map((p) => [p, p + "/", "/" + p]); const NOP = process.argv[8] === "nopath";
const cntInc = (s) => { let c = 0; for (const w of terms) if (s.includes(w)) c++; return c; };
const cntAc = (s) => pop(scan(s));
const ID = /(?<![\w&])#(\d{1,7})\b(?!\.\d)/g;
const S = db.prepare("SELECT s.id, lower(s.title) t, lower(substr(s.summary,1,2000)) m, s.files f FROM (SELECT DISTINCT sid FROM i WHERE status='pending') d CROSS JOIN s ON s.id=d.sid");
const I = db.prepare("SELECT id, sid, lower(text) t FROM i WHERE status='pending'");
const run = (cnt, ids) => { const baseS = new Map(); let total = 0, top = [];
  for (const x of S.iterate()) { let v = cnt(x.t) * .5 + cnt(x.m) * .25; if (process.argv[8] === "noparse") { baseS.set(x.id, v); continue; } const f = JSON.parse(x.f); if (!NOP) for (const [p, pd, pt] of P3) if (f.some((q) => q === p || q.startsWith(pd) || q.endsWith(pt) || (p.length > q.length && p.endsWith(q) && p[p.length - q.length - 1] === "/"))) v += 10; baseS.set(x.id, v); }
  for (const x of I.iterate()) { let v = baseS.get(x.sid) + 3 * cnt(x.t); let d = false; if (ids && x.t.includes("#")) for (const m of x.t.matchAll(ID)) if (m[1] === "12") d = true; if (v > 0 || d) { total++; top.push(v); } }
  return total; };
const readOnly = () => { let n = 0; for (const x of S.iterate()) n += x.m.length; for (const x of I.iterate()) n += x.t.length; return n; };
const med = (f) => { f(); const t = []; let v; for (let k = 0; k < 3; k++) { const a = performance.now(); v = f(); t.push(performance.now() - a); } t.sort((a, b) => a - b); return [t[1].toFixed(1), v]; };
// 兩種計數必須相同
let diff = 0; for (const x of I.iterate()) if (cntInc(x.t) !== cntAc(x.t) || cntInc(x.t) !== cntT(x.t)) diff++; for (const x of S.iterate()) if (cntInc(x.m) !== cntT(x.m)) diff++;
const [tr, chars] = med(readOnly), [ti, tot] = med(() => run(cntInc, true)), [ta] = med(() => run(cntT, true)), tn = "-";
console.log(`N=${N} 每工作${IPS}筆 字數${IC} 檔${NF} 摘要${SL} ${mode}｜只讀 ${tr}ms(${(chars / 1e6).toFixed(1)}M字)｜includes ${ti}ms｜表格AC ${ta}ms｜不算編號 ${tn}ms｜命中 ${tot}｜兩種計數不同 ${diff}｜建資料 ${(performance.now() - t0 | 0)}ms`);
