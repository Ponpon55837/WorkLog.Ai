// 窮舉模型：規則之後的變更（卡 5）。一條規則、兩筆工作、一個佇列（每個實體最多一列，記最後一次改動）。
// 判準：佇列空了，存下的 latest 與等待理由 = 從事實重算；佇列沒空時讀者回 pending，不比對。
// 事實：樣式 a∈{A,B}、基準 b∈{0,2}、被反駁 f；工作 1：路徑∈{A,B}、時間∈{1,3}、有效；工作 2：同時間 3、只有有效與否。封存和反駁同一條路，不另展開。
const S = [0, 1], T = [1, 3];
const fresh = () => ({ a: "A", b: 0, f: 0, z: 0, s: S.map((i) => ({ p: "A", t: i ? 3 : 1, v: 0 })), q: [], pa: null, pl: 0, pw: null, pz: null, r: [null, null], w: [] });
const lat = (a, rows) => Math.max(0, ...rows.map((r) => (r && r.p === a ? r.t : 0)));
const why = (l, b, f, z) => (z ? null : f ? 1 : l > b ? 2 : null);
const truth = (x) => { const l = lat(x.a, x.s.map((s) => (s.v ? s : null))); return [l, why(l, x.b, x.f, x.z)]; };
function step(x, bug) {
  const out = [], go = (fn, who) => { const y = structuredClone(x); fn(y); if (who !== undefined && !y.q.includes(who)) y.q.push(who); out.push(y); };
  for (const a of ["A", "B"]) if (a !== x.a) go((y) => (y.a = a), "k");
  go((y) => (y.b = 2 - y.b), bug === "確認不排隊" ? undefined : "k");
  go((y) => (y.f = 1 - y.f), bug === "反駁不排隊" ? undefined : "k");
  for (const i of S) {
    go((y) => (y.s[i].v = 1 - y.s[i].v), i);
    if (i === 0 && x.s[i].v) { go((y) => (y.s[i].p = y.s[i].p === "A" ? "B" : "A"), i); go((y) => (y.s[i].t = 4 - y.s[i].t), i); }
  }
  if (x.q.length) {
    const y = structuredClone(x), who = y.q.shift();
    if (who === "k") {
      // 規則列有變才重找：這就是「比對要用同一投影存下的樣式」的原因。
      if (y.pa !== y.a) { y.pa = y.a; y.pl = lat(y.pa, y.r); }
      y.w = [y.b, y.f, y.z];
    } else {
      const old = y.r[who], now = y.s[who].v ? { p: y.s[who].p, t: y.s[who].t } : null, a = bug === "比對讀事實的樣式" ? y.a : y.pa;
      y.r[who] = now;
      const oldHit = old && old.p === a ? old.t : 0, hit = now && now.p === a ? now.t : 0;
      if (hit >= y.pl) y.pl = hit;
      else if (oldHit === y.pl && oldHit && bug !== "失去持有者不重找") y.pl = lat(a, y.r);
    }
    if (y.w.length && !(who !== "k" && bug === "工作變了不更新理由")) y.pw = why(y.pl, ...y.w);
    out.push(y);
  }
  return out;
}
function run(bug) {
  const start = fresh(); start.pa = "A"; start.w = [0, 0, 0];
  const seen = new Set([JSON.stringify(start)]); let front = [start], bad;
  while (front.length) {
    const next = [];
    for (const x of front) for (const y of step(x, bug)) {
      const key = JSON.stringify(y); if (seen.has(key)) continue; seen.add(key); next.push(y);
      if (!y.q.length) { const [l, w] = truth(y); if (l !== y.pl || w !== y.pw) { bad ??= y; if (bug) return { n: seen.size, bad }; } }
    }
    front = next;
  }
  return { n: seen.size, bad };
}
const ok = run(); console.log(`窮舉結果：反例 ${ok.bad ? 1 : 0}｜狀態 ${ok.n}`); if (ok.bad) console.log(JSON.stringify(ok.bad));
const bugs = ["比對讀事實的樣式", "確認不排隊", "反駁不排隊", "失去持有者不重找", "工作變了不更新理由"];
let red = 0; for (const bug of bugs) { const r = run(bug); if (r.bad) red++; console.log(`${bug}：${r.bad ? "紅" : "沒抓到"}（${r.n} 狀態）`); }
console.log(`錯版：紅 ${red}`);
