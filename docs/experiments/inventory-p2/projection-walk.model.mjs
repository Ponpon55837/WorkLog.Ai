// 分批展開（walk）的窮舉模型：一個 Session 的輸入改變，要重算它名下每一條關聯的列。
// 用法：node projection-walk.model.mjs [秒數上限] [錯版名稱]；不帶錯版名稱＝正版。
// 投影 1＝session_adjacency 的形狀（列屬於關聯、內容含 Session 的狀態）；投影 2 只讀 Session 自己。
// 佇列實體：S＝Session、G＝輸入群組（只有相依欄位真的變才寫）、1、2＝兩條關聯。每片一個交易、一個單位。
// 修訂號只留大小順序。改事實與重設合計最多 CHANGES 次（預設 4），推進不限次數。
const LIMIT = Number(process.argv[2] ?? 45) * 1000;
const MUT = process.argv[3] ?? "";
const CHANGES = Number(process.env.CHANGES ?? 4);
const L = ["1", "2"];
const E = ["S", "G", ...L];
const init = () => ({
  s: "L", // L 有效、V 作廢、D 進行中；標題是不相依的欄位，只寫 S
  l: { 1: true, 2: false },
  q: { S: null, G: null, 1: null, 2: null },
  dv: 0,
  w: 0,
  p: [
    { st: "ready", c: 0, from: null, cur: null, walk: null, rows: { 1: "L", 2: null } },
    { st: "ready", c: 0, from: null, cur: null, walk: null, rows: { 1: "L", 2: null } },
  ],
});
const clone = (s) => ({
  ...s,
  l: { ...s.l },
  q: Object.fromEntries(E.map((e) => [e, s.q[e] && { ...s.q[e] }])),
  p: s.p.map((p) => ({ ...p, rows: { ...p.rows } })),
});
function key(s) {
  const v = [s.dv, ...E.map((e) => s.q[e]?.r), ...s.p.flatMap((p) => [p.c, p.from])].filter((n) => n != null);
  const rank = [...new Set(v)].sort((a, b) => a - b);
  const k = (n) => (n == null ? "-" : rank.indexOf(n));
  return [s.w, s.s, +s.l[1], +s.l[2], k(s.dv), ...E.map((e) => (s.q[e] ? k(s.q[e].r) + s.q[e].op : "-")), ...s.p.map((p) => `${p.st[0]}${k(p.c)}${k(p.from)}${p.cur ?? "-"}w${p.walk ?? "-"}${p.rows[1]}${p.rows[2]}`)].join("|");
}
// 投影 2 借用 rows[1] 放 Session 自己的狀態
const derive = (s, n, o) => (n === 0 ? (s.l[o] ? s.s : null) : o === "1" ? s.s : null);
const uses = (n, e) => (n === 0 ? e !== "S" : e === "S");
const above = (s, p) => E.filter((e) => s.q[e] && s.q[e].r > p.c);
const mine = (s, n) => above(s, s.p[n]).filter((e) => uses(n, e));
const current = (s, n) => {
  const p = s.p[n];
  return p.st === "ready" && mine(s, n).length === 0 && (p.walk === null || MUT === "current-ignores-walk");
};
const idle = (s, n) => s.p[n].st === "ready" && s.p[n].walk === null && above(s, s.p[n]).length === 0;
const bound = (s) => Math.min(...s.p.map((p) => (p.st === "building" ? p.from ?? p.c : p.c)));
const dead = (s) => E.filter((e) => s.q[e] && s.q[e].op !== "u" && s.q[e].r <= bound(s));

function slice(s, n, kind) {
  const p = s.p[n];
  if (p.st === "building" && p.cur !== "z") {
    const next = L.find((o) => (p.cur === null || o > p.cur) && (derive(s, n, o) !== null || p.rows[o] !== null));
    if (next) (p.rows[next] = derive(s, n, next)), (p.cur = next);
    else (p.c = p.from), (p.cur = "z");
  } else if (kind === "walk") {
    // 0＝還沒開始；其他＝最後做完的關聯
    const next = L.find((o) => o > p.walk && (s.l[o] || p.rows[o] !== null));
    if (next) (p.rows[next] = derive(s, n, next)), (p.walk = next);
    else p.walk = null;
  } else {
    const todo = above(s, p);
    const r = Math.min(...todo.map((e) => s.q[e].r));
    for (const e of todo.filter((x) => s.q[x].r === r)) {
      if (!uses(n, e)) continue;
      if (e === "G") {
        // 涵蓋＝寫下或重設 walk 列，位置歸零
        if (MUT === "group-covered-without-walk") continue;
        if (MUT !== "walk-keeps-position" || p.walk === null) p.walk = "0";
      } else if (e === "S") p.rows[1] = derive(s, n, "1");
      else p.rows[e] = derive(s, n, e);
    }
    p.c = r;
  }
  if (p.st === "building" && p.cur === "z" && above(s, p).length === 0 && p.walk === null) {
    p.st = "ready";
    p.cur = p.from = null;
  }
  if (dead(s)[0]) s.q[dead(s)[0]] = null;
}
function kinds(s, n) {
  const p = s.p[n];
  if (p.st === "building" && p.cur !== "z") return ["build"];
  return [...(above(s, p).length ? ["change"] : []), ...(p.walk !== null ? ["walk"] : []), ...(p.st === "building" && !above(s, p).length && p.walk === null ? ["walk"] : [])];
}
const fails = new Map();
const bad = (k, path) => fails.has(k) || fails.set(k, path);
function ops(s) {
  const out = [];
  const add = (name, fn) => out.push([name, () => { const n = clone(s); fn(n); return n; }]);
  const change = (name, fn) => s.w < CHANGES && add(name, (n) => (n.w++, fn(n)));
  for (const to of ["L", "V", "D"])
    if (to !== s.s)
      change(`Session 改成 ${to}`, (n) => {
        const from = n.s;
        n.s = to;
        n.dv++;
        n.q.S = { r: n.dv, op: "u" };
        // 群組的欄位清單：voided_at、completed_at、started_at、project_id；少列一欄就接不到
        if (!(MUT === "group-misses-column" && (to === "D" || from === "D"))) n.q.G = { r: n.dv, op: "i" };
      });
  change("Session 改標題", (n) => (n.q.S = { r: ++n.dv, op: "u" }));
  for (const o of L)
    change(s.l[o] ? `刪除關聯 ${o}` : `新增關聯 ${o}`, (n) => {
      n.l[o] = !n.l[o];
      n.q[o] = { r: ++n.dv, op: n.l[o] ? "u" : "d" };
    });
  change("重設投影 1（升版、還原、遮罩、停用後啟用）", (n) => {
    Object.assign(n.p[0], { st: "building", from: n.dv, cur: null, walk: null });
  });
  for (const n of [0, 1]) for (const kind of kinds(s, n)) add(`推進投影${n + 1} ${kind}`, (x) => slice(x, n, kind));
  return out;
}
function check(s, path) {
  for (const n of [0, 1]) if (current(s, n)) for (const o of L) if (s.p[n].rows[o] !== derive(s, n, o)) bad(`回報最新但內容不等於重算（投影${n + 1}）`, path);
}
const settled = new Set();
function settle(s0, path) {
  const s = clone(s0);
  s.w = 0;
  const trail = [];
  for (let i = 0; ; i++) {
    const k = key(s);
    if (settled.has(k)) break;
    trail.push(k);
    const n = [0, 1].find((x) => !idle(s, x));
    if (n === undefined) break;
    if (i > 40) return bad("停止寫入後追不上", path);
    slice(s, n, kinds(s, n)[0]);
    check(s, [...path, "收尾"]);
  }
  for (const k of trail) settled.add(k);
}
const t0 = Date.now();
const seen = new Set([key(init())]);
let level = [[init(), []]];
let depth = 0;
let done = true;
outer: while (level.length) {
  const next = [];
  for (const [s, path] of level) {
    if (Date.now() - t0 > LIMIT) { done = false; break outer; }
    check(s, path);
    settle(s, path);
    if (MUT && fails.size) break outer;
    for (const [name, run] of ops(s)) {
      const n = run();
      const k = key(n);
      if (seen.has(k)) continue;
      seen.add(k);
      next.push([n, path.length < 14 ? [...path, name] : path]);
    }
  }
  level = next;
  depth++;
}
console.log(`${MUT ? `錯版 ${MUT}` : "正版"}：反例 ${fails.size}｜狀態 ${seen.size}｜${done ? (MUT && fails.size ? "找到就停" : "走完") : "沒走完"}｜第 ${depth} 層｜改事實與重設 ≤ ${CHANGES}｜${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
for (const [k, path] of fails) console.log(`  ${k}：${path.join(" → ")}`);
process.exitCode = fails.size ? 1 : 0;
