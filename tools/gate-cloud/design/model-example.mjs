// m4：m3 加上位置、新到、結項維護、沒帶憑證的存檔、多筆引用。相關性由檔案決定。用法：node m3.mjs <N> <DEPTH> [files]；MUT=wnew|norcptR|otherold|keepnoe|fix 之一
const N = +process.argv[2], DEPTH = +process.argv[3], MUT = process.env.MUT ?? "", LIMIT = +(process.env.LIMIT ?? 52000);
const START = +(process.env.START ?? 1); const ids = [...Array(N).keys()]; const t0 = Date.now(); let states = 0, over = 0, maxRounds = 0; const fails = new Map();
const basisOf = (s, cited = s.cited) => { const c = ids.filter((x) => cited[x]); return { lack: c.length === 0, cited: [...cited], files: new Set(c.map((x) => s.file[x])), linked: ids.map(() => false) }; };
const cand = (s, x, B) => !B.cited[x] && (B.lack || B.linked[x] || B.files.has(s.file[x]));
const bkey = (B) => JSON.stringify([B.lack, B.cited, [...B.files].sort(), B.linked]);
const digest = (s) => JSON.stringify([bkey(basisOf(s)), bkey(s.W), s.r, s.p]);
const FIX = new Set((process.env.FIX ?? "").split(",")); const live = (s, x) => x < s.n;
const fresh_ = (s, x) => live(s, x) && x >= s.p;
const late = (s, x, B = basisOf(s), r = s.r) => x < s.p && cand(s, x, B) && s.e[x] > r;
const ret = (s, x, B = basisOf(s), r = s.r, W = s.W) => x < s.p && s.e[x] <= r && cand(s, x, B) && !cand(s, x, W);
const clone = (s) => ({ ...s, cited: [...s.cited], e: [...s.e], file: [...s.file], gc: [...s.gc], gk: [...s.gk] });
function fail(kind, tr) { if (!fails.has(kind) || fails.get(kind).length > tr.length) fails.set(kind, tr); }
function readWhole(s, tr, check = true) { const B = basisOf(s); const named = ids.filter((x) => s.cited[x] && s.e[x] > s.w); const listed = ids.filter((x) => (fresh_(s, x) && !s.cited[x]) || late(s, x, B) || ret(s, x, B));
  if (check) for (const x of ids) { if (s.gc[x] && s.cited[x] && !named.includes(x)) fail("引用期間變更沒讀過卻不點名", tr); if (live(s, x) && s.gk[x] && !s.cited[x] && cand(s, x, B) && !listed.includes(x)) fail("頁面現在可能需要、沒人讀過卻不列出", tr); }
  for (const x of named) { if (!s.gc[x]) over++; s.gc[x] = false; } for (const x of listed) { if (!s.gk[x]) over++; if (process.env.TRUTH === 'old') s.gk[x] = false; }
  return { whole: true, R: s.rev, p: s.n, digest: digest(s), N0: B, n: named.length + listed.length, L: listed }; }
function readFocused(s) { const B = basisOf(s); return { whole: false, p: s.p, digest: digest(s), N0: B, bk: ids.some((x) => ret(s, x, B)) }; }
function setCited(s, c) { const was = s.cited[c]; if (was) { if (s.gc[c]) s.gk[c] = true; s.gc[c] = false; } else { s.gc[c] = false; s.gk[c] = false; } s.cited[c] = !was; }
function web(s, c) { const before = [...s.cited]; const p0 = s.p; for (const x of ids) if (fresh_(s, x) && !before[x]) s.gk[x] = false; setCited(s, c); const B = basisOf(s);
  const other = (x) => !before[x] || (MUT !== "otherold" && s.e[x] > s.w);
  const returns = ids.some((x) => ret(s, x, B) && other(x)), waits = returns || ids.some((x) => late(s, x, B) && other(x)) || (FIX.has("web") && ids.some((x) => before[x] && !s.cited[x] && s.e[x] > s.w && cand(s, x, B))) || (FIX.has("webs") && ids.some((x) => before[x] && !s.cited[x] && s.e[x] > s.w));
  if (!returns) { s.W = B; if (FIX.has('webk')) { s.W = { ...B, cited: ids.map((x) => B.cited[x] || (before[x] && s.e[x] > s.w)) }; } if (MUT === "fix") for (const x of ids) if (before[x] && !s.cited[x] && s.e[x] > s.w) { s.W = { ...B, cited: [...B.cited] }; s.W.cited[x] = true; } }
  if (FIX.has("keep")) for (const x of ids) if (before[x] && !s.cited[x] && s.e[x] > s.w) { s.W = { ...s.W, cited: [...s.W.cited] }; s.W.cited[x] = true; }
  if (!waits) s.r = Math.max(s.r, s.rev); s.p = s.n; s.tok = s.rcpt = null; }
function credWrite(s, t, move) { // 丙：帶憑證、沒過期、沒 bk
  const N0 = t.N0, Np = basisOf(s); const adv = t.whole && move;
  const w2 = (adv || (FIX.has('wany') && t.whole)) ? Math.max(s.w, Math.min(t.R, s.rev)) : s.w; const keep = ids.map((x) => N0.cited[x] && (Np.cited[x] || (MUT !== "keepnoe" && s.e[x] > w2)));
  const base = FIX.has("ji") && !move ? s.W : N0; const D = ids.map((x) => N0.cited[x] && !keep[x]);
  s.W = MUT === "wnew" ? Np : { lack: base.lack, files: base.files, linked: ids.map((x) => base.linked[x] || D[x]), cited: ids.map((x) => (base.cited[x] || (MUT !== "nounion" && N0.cited[x])) && !D[x]) };
  if (MUT === "jilack" && !move) s.W = { ...s.W, lack: N0.lack }; if (MUT === "jifiles" && !move) s.W = { ...s.W, files: N0.files };
  if (FIX.has("wcite")) for (const x of ids) if (Np.cited[x]) s.W.cited[x] = true; if (move) s.p = Math.max(s.p, t.p); if (adv) s.r = Math.max(s.r, Math.min(t.R, s.rev)); s.w = w2; if (move) for (const x of t.L ?? []) if (x < s.p) s.gk[x] = false; }
function save(s, c, move) { const t = s.tok; s.tok = s.rcpt = null; const fresh = t.digest === digest(s) && !t.bk && !t.nothing; setCited(s, c); if (!fresh) return;
  credWrite(s, t, move); const B = basisOf(s); const rr = t.whole && MUT !== "norcptR" ? Math.max(s.r, t.R) : s.r;
  const nothing = FIX.has('rn0') ? ids.some((x) => x < s.p && s.e[x] <= rr && cand(s, x, B) && !cand(s, x, t.N0)) : ids.some((x) => ret(s, x, B, rr));
  s.rcpt = { whole: t.whole, R: t.R, p: t.p, digest: digest(s), N0: B, nothing, bk: !t.whole && nothing, L: t.L }; }
function mark(s, t) { if (t.digest !== digest(s) || t.bk || t.nothing) return; credWrite(s, t, true); }
function maintain(s) { const x = s.n++; s.e[x] = ++s.rev; s.gk[x] = false; s.gc[x] = false; const B = basisOf(s); if (s.p !== x) return;
  if (ids.some((y) => late(s, y, B) || ret(s, y, B))) return; if (FIX.has("maint") && ids.some((y) => s.cited[y] && s.e[y] > s.w)) return; s.p = s.n; s.r = Math.max(s.r, s.rev); if (FIX.has("mainN")) s.W = basisOf(s); }
function ops(s) { const o = []; if (process.env.OOO) o.push(["較早完成的結項維護", (n) => { const B = basisOf(n); if (ids.some((y) => late(n, y, B) || ret(n, y, B))) return; n.rev++; n.r = n.rev; if (FIX.has("mainN")) n.W = basisOf(n); }]);
  if (process.env.CUR && s.tok) for (let k = s.p + 1; k < s.tok.p; k++) o.push([`${s.tok.whole ? "整頁" : "聚焦"}憑證標記到${k}`, (n) => { mark(n, { ...n.tok, p: k }); n.tok = null; }]); if (s.n < N) { o.push(["新到", (n) => { const x = n.n++; n.e[x] = ++n.rev; n.gk[x] = true; }]); o.push(["結項維護", maintain]); }
  for (const c of ids) { if (!live(s, c)) continue; o.push([`無憑證${s.cited[c] ? "拿掉" : "引用"}${c}`, (n) => { setCited(n, c); n.tok = n.rcpt = null; }]);
    o.push([`改${c}`, (n) => { n.e[c] = ++n.rev; if (n.cited[c]) n.gc[c] = true; else n.gk[c] = true; }]);
    o.push([`改檔${c}`, (n) => { n.file[c] = n.file[c] === "a" ? "b" : "a"; n.e[c] = ++n.rev; if (n.cited[c]) n.gc[c] = true; else n.gk[c] = true; }]);
    o.push([`網頁${s.cited[c] ? "拿掉" : "引用"}${c}`, (n) => web(n, c)]);
    if (s.tok) for (const mv of [true, false]) o.push([`${s.tok.whole ? "整頁" : "聚焦"}憑證${mv ? "存檔" : "更新"}${s.cited[c] ? "拿掉" : "引用"}${c}`, (n) => save(n, c, mv)]); }
  o.push(["整頁讀取", (n, tr) => { n.tok = readWhole(n, tr); }]); o.push(["聚焦讀取", (n) => { n.tok = readFocused(n); }]);
  if (s.tok) o.push(["標記", (n) => { mark(n, n.tok); n.tok = null; }]);
  if (s.rcpt) o.push(["回條標記", (n) => { mark(n, n.rcpt); n.rcpt = null; }]);
  return o; }
function settle(s, tr) { const f = clone(s); let k = 0; for (; k < 6; k++) { const t = readWhole(f, [...tr, `（收尾讀取 ${k + 1}）`]); if (t.n === 0) break; mark(f, t); } if (k === 6) fail("讀取加標記停不下來", tr); maxRounds = Math.max(maxRounds, k); }

// 廣度優先＋去除重複狀態：修訂號只留大小順序
const key = (s) => { const v = new Set([...s.e, s.rev, s.r, s.w]); for (const t of [s.tok, s.rcpt]) if (t?.whole) v.add(t.R); const m = new Map([...v].sort((a, b) => a - b).map((x, i) => [x, i]));
  const B = (b) => [b.lack, b.cited, [...b.files].sort(), b.linked]; const T = (t) => t && [t.whole, t.whole ? m.get(t.R) : 0, t.p, t.bk, t.nothing, B(t.N0), t.L, t.digest === digest(s)];
  return JSON.stringify([s.n, s.p, s.e.map((x) => m.get(x)), m.get(s.rev), m.get(s.r), m.get(s.w), s.cited, s.file, s.gc, s.gk, B(s.W), T(s.tok), T(s.rcpt)]); };
const fileSets = (process.argv[4] ?? (N === 2 ? "ab,aa" : "abb,aab,aba")).split(",");
let done = 0;
for (const fs of fileSets) { const s = { n: START, p: START, rev: 1, r: 1, w: 1, cited: ids.map((x) => x === 0), e: ids.map(() => 1), file: [...fs], gc: ids.map(() => false), gk: ids.map(() => false), tok: null, rcpt: null }; s.W = basisOf(s);
  let level = [[s, null, `檔案=${fs}`]]; const seen = new Set([key(s)]); const path = (e) => { const o = []; for (; e; e = e[1]) o.unshift(e[2]); return o; };
  let d = 0; out: for (; d < DEPTH; d++) { const next = []; for (const entry of level) { if (Date.now() - t0 > LIMIT || seen.size > 4e6) break out;
      for (const [name, fn] of ops(entry[0])) { const n = clone(entry[0]); fn(n, [...path(entry), name]); const k = key(n); if (seen.has(k)) continue; seen.add(k); states++; const e = [n, entry, name]; settle(n, path(e)); next.push(e); } }
    level = next; if (fails.size && process.env.STOP) { d++; break; } } done = d; }
console.log(`[改法=${[...FIX]} MUT=${MUT} 較早完成=${process.env.OOO ?? 0}] N=${N} 起始=${START} 完成深度=${done}/${DEPTH} 狀態=${states} 失敗=${fails.size} 多給=${over} 收尾=${maxRounds} ${Math.round((Date.now() - t0) / 1000)}s`);
for (const [k, v] of fails) console.log("   ", k, "：", v.join(" → "));
