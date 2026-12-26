// 窮舉模型：知識頁的狀態（卡 7＋11）。一張頁、三筆工作（兩筆在位置之前、一筆之後）、一個佇列（R 與頁各最多一列）。門檻縮成 2。
// 判準：佇列空了，存下的 R、seen、等待理由、存檔時間 = 從事實重算；佇列沒空時讀者回「整理中」，不比對。
// 事實：工作有效 v、上次存頁後才到 e；來源（第 0 筆）被更正 c；請求 q；位置 pos；存檔時間 at、更動時間 up（各記奇偶）。
const T = [1, 1, 3], K = 2;
const row = (x, bug) => {
  const before = x.v.filter((v, i) => v && T[i] <= x.pos).length, late = x.v.filter((v, i) => v && T[i] <= x.pos && x.e[i]).length;
  return { seen: before - (bug === "seen 沒扣晚到" ? 0 : late), q: x.q, c: x.c, at: bug === "清單用更動時間" ? x.up : x.at };
};
const why = (p, R) => (p.q ? 0 : p.c ? 3 : p.seen <= R - K ? 4 : null);
const count = (x) => x.v.filter(Boolean).length;
const truth = (x) => { const p = row(x); return JSON.stringify([count(x), p, why(p, count(x))]); };
function step(x, bug) {
  const out = [], go = (fn, ...who) => { const y = structuredClone(x); fn(y); for (const w of who) if (!y.queue.includes(w)) y.queue.push(w); out.push(y); };
  for (const i of [0, 1, 2]) go((y) => { y.v[i] = 1 - y.v[i]; y.e[i] = y.v[i]; }, "R", ...(T[i] <= x.pos && bug !== "位置之前的寫入不重算" ? ["p"] : []));
  if (!x.c) go((y) => (y.c = 1), ...(bug === "更正來源不排隊" ? [] : ["p"]));
  go((y) => { y.q = 1 - y.q; if (bug === "清單用更動時間") y.up = 1 - y.up; }, "p");
  go((y) => { y.pos = 3; y.e = [0, 0, 0]; y.q = 0; y.c = 0; y.at = 1 - y.at; if (bug === "清單用更動時間") y.up = 1 - y.up; }, "p");
  if (x.queue.length) {
    const y = structuredClone(x), who = y.queue.shift();
    if (who === "R") {
      const was = y.R - K, is = count(y) - K; y.R = count(y);
      const own = y.p.q || y.p.c, lo = Math.min(was, is), hi = Math.max(was, is);
      if (bug !== "R 變動不翻頁" && y.p.seen > lo && y.p.seen <= hi && (!own || bug === "翻頁不管已有理由")) y.w = is >= was ? 4 : null;
    } else { y.p = row(y, bug); y.w = why(y.p, y.R); }
    out.push(y);
  }
  return out;
}
function run(bug) {
  const start = { v: [1, 0, 0], e: [0, 0, 0], c: 0, q: 0, pos: 1, at: 0, up: 0, queue: [], R: 1 }; start.p = row(start, bug); start.w = why(start.p, 1);
  const seen = new Set([JSON.stringify(start)]); let front = [start], bad;
  while (front.length) {
    const next = [];
    for (const x of front) for (const y of step(x, bug)) {
      const key = JSON.stringify(y); if (seen.has(key)) continue; seen.add(key); next.push(y);
      if (!y.queue.length && JSON.stringify([y.R, y.p, y.w]) !== truth(y)) { bad ??= y; if (bug) return { n: seen.size, bad }; }
    }
    front = next; if (seen.size > 600000) throw new Error("狀態太多");
  }
  return { n: seen.size, bad };
}
const ok = run(); console.log(`窮舉結果：反例 ${ok.bad ? 1 : 0}｜狀態 ${ok.n}`); if (ok.bad) console.log(JSON.stringify(ok.bad), truth(ok.bad));
const bugs = ["seen 沒扣晚到", "清單用更動時間", "位置之前的寫入不重算", "更正來源不排隊", "R 變動不翻頁", "翻頁不管已有理由"];
let red = 0; for (const bug of bugs) { const r = run(bug); if (r.bad) red++; console.log(`${bug}：${r.bad ? "紅" : "沒抓到"}（${r.n} 狀態）`); }
console.log(`錯版：紅 ${red}`);
