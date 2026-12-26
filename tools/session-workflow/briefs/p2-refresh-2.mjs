// Two projections (A, B), two screens. Screen i shows projection i's answer (screen 0 shows A, screen 1 shows both).
// One write puts both behind; A always catches up, B may never. told/P: scalar or per projection.
const V = {
  "per projection": { per: 1 },
  "one count, every asked projection settled (the formula as written)": { all: 1 },
  "one count, any asked projection settled (the sentence under it)": { any: 1 },
  "per projection, newer_version never counts as settled": { per: 1, newerStays: 1 },
};
const N = 2, asks = [[0], [0, 1]];
const copy = (x) => JSON.parse(JSON.stringify(x));
const init = () => ({ s: [1, 1], w: 0, seen: 0, P: [0, 0], c: asks.map(() => ({ view: [1, 1], fly: null, conn: 0, told: [0, 0], want: 1, r: 0 })) });
// s: 0 behind, 1 settled, 2 newer version (another process upgraded it; answered "newer_version", not counted)
const settled = (x, j, v) => x.s[j] === 1 || (x.s[j] === 2 && !v.newerStays);
let sql = 0;
function poll(x, v) {
  let sent = 0;
  const db = x.seen !== x.w; x.seen = x.w;
  for (const c of x.c) {
    if (!c.conn) continue;
    let due = false;
    const open = [0, 1].filter((j) => c.told[j] < x.P[j]); sql += open.length;
    if (v.per) { const done = open.filter((j) => settled(x, j, v)); due = done.length > 0; for (const j of done) c.told[j] = x.P[j]; }
    else { const asked = [0, 1].filter((j) => x.P[j]); const ok = v.all ? asked.every((j) => settled(x, j, v)) : asked.some((j) => settled(x, j, v)); due = open.length > 0 && ok; if (due) c.told = [...x.P]; }
    if (db || due) { c.want = 1; c.fly = null; if (!db) sent++; }
  }
  return sent;
}
function start(x, i) { const c = x.c[i]; c.want = 0; c.fly = [1, 1]; for (const j of asks[i]) { c.fly[j] = x.s[j]; if (x.s[j] === 0) x.P[j]++; } }
function land(c) { if (c.fly) { c.view = c.fly; c.fly = null; } }
function next(x, v) {
  const out = [], go = (f) => { const y = copy(x); f(y); out.push(y); };
  if (x.w < 1) go((y) => { y.w++; y.s = y.s.map((s) => (s === 2 ? 2 : 0)); });
  for (const j of [0, 1]) if (x.s[j] === 0) { go((y) => { y.s[j] = 1; }); go((y) => { y.s[j] = 2; }); }
  go((y) => poll(y, v));
  x.c.forEach((c, i) => {
    if (!c.conn) go((y) => { const d = y.c[i]; if (!y.c.some((e) => e.conn)) y.seen = y.w; d.conn = 1; d.told = [0, 0]; });
    else go((y) => { y.c[i].conn = 0; y.c[i].told = [0, 0]; });
    if (c.want && !c.fly && c.r < 3) go((y) => { y.c[i].r++; start(y, i); });
    if (c.fly) go((y) => land(y.c[i]));
  });
  return out;
}
// From any state: everyone connects, nothing more is written, whatever is behind stays as it is or catches up (both tried).
function judge(x0, v) {
  for (const heal of [[1, 1], [1, 0], [0, 1], [0, 0]]) {
    const x = copy(x0); x.s = x.s.map((s, j) => (s === 0 && heal[j] ? 1 : s));
    if (!x.c.some((c) => c.conn)) x.seen = x.w;
    for (const c of x.c) if (!c.conn) { c.conn = 1; c.told = [0, 0]; }
    let late = 0, before = 0;
    for (let k = 0; k < 8; k++) { const n = poll(x, v); if (k >= 5) late += n; if (k === 7) { const b = sql; poll(x, v); before = sql - b; }
      x.c.forEach((c, i) => { land(c); if (c.want) { start(x, i); land(c); } }); }
    for (const [i, c] of x.c.entries()) for (const j of asks[i]) if (c.view[j] === 0 && x.s[j] !== 0) return `stuck: screen ${i} shows "being built" for settled ${"AB"[j]}, other ${x.s}`;
    if (late) return `asks in vain for ever, states ${x.s}`;
    if (before && x.s.every((s) => s !== 0)) return `a statement at every poll for ever, states ${x.s}`;
  }
  return "";
}
let bad = 0, red = 0, right;
for (const [name, v] of Object.entries(V)) {
  const seen = new Set(), q = [init()]; seen.add(JSON.stringify(q[0])); let why = "";
  while (q.length && !why && seen.size < 300000) { const x = q.pop(); why = judge(x, v); for (const y of next(x, v)) { y.P = y.P.map((p) => Math.min(p, 9)); const k = JSON.stringify(y); if (!seen.has(k)) { seen.add(k); q.push(y); } } }
  console.log(`${name}: 反例 ${why ? 1 : 0}（${seen.size} states${q.length && !why ? "，未走完" : ""}）${why}`);
  if (name === "per projection") right = `窮舉結果：反例 ${why ? 1 : 0}｜狀態 ${seen.size}`; else if (why) red++;
  if ((name === "per projection") !== !why) bad = 1;
}
console.log(right + `\n錯版：紅 ${red}`);
process.exit(bad);
