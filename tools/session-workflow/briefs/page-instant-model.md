# 模型：page-instant

規則模型：無新規則（這是設計與審查的原文，規則由任務書與處置定）
例外：無

```js
// New work of a knowledge page when several works finish at the same instant (#659, 12-31).
// Position p = (time, id) of the newest work the page covers; r = what had arrived when it was written.
//   listed(x)  ⟺ x after p  ∨  (arrived after r ∧ not vouched ∧ time(x) = time(p))        older unrelated work stays out
//   import of a page with the same content: p moves on over the works the file vouches for, one after another,
//   but not while an unseen, unvouched work stands at the instant of p with a smaller id
//   taking the file's newer content: p becomes the file's position, short of the first unvouched work at that instant
// Truth, apart from the rules: `older`, works of an earlier instant than the content taken, may be left out and counted;
// `known`, the works whoever wrote the page had before them, on this computer or the file's.
let seed = 1; const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const cmp = (a, b) => a.t - b.t || a.id - b.id, upTo = (x, p) => p && cmp(x, p) <= 0;
const GOOD = { instant: true, holds: true, seen: true, stops: true };
const RULES = {
  "基準 只比時間與編號": { ...GOOD, instant: false },
  "錯版 匯入時位置照樣前進": { ...GOOD, holds: false },
  "錯版 看過的也重列": { ...GOOD, seen: false },
  "錯版 採用檔案內容時直接越過": { ...GOOD, stops: false },
  規則: GOOD,
};
let clock = 0; const listed = (pc, rule) => [...pc.works.values()].filter((x) => !upTo(x, pc.p) || ((!pc.r.has(x.id) || !rule.seen) && rule.instant && x.t === pc.p.t));
const write = (pc) => { const all = [...pc.works.values()].sort(cmp); if (!all.length) return; pc.p = all.at(-1); pc.at = (clock += 1); pc.r = new Set(pc.works.keys()); pc.known = new Set([...pc.known, ...pc.r]); };
function bring(to, file, rule) {
  if (!file.p || !to.p) return;
  const vouched = new Set([...file.r]);
  const held = rule.holds && [...to.works.values()].some((x) => x.t === to.p.t && upTo(x, to.p) && !to.r.has(x.id) && !vouched.has(x.id));
  if (!held) for (const x of [...to.works.values()].filter((y) => !upTo(y, to.p)).sort(cmp)) { if (!vouched.has(x.id)) break; to.p = x; }
  for (const id of vouched) if (to.works.has(id)) { to.r.add(id); to.known.add(id); }
}
function adopt(to, file, rule) {
  if (!file.p) return;
  const vouched = file.r, through = file.p; let last = { t: 0, id: -1 }, stopped = false;
  for (const x of [...to.works.values()].sort(cmp)) {
    if (!upTo(x, through)) break;
    if (rule.stops && !vouched.has(x.id) && x.t === through.t) { stopped = true; break; }
    to.r.add(x.id); last = x;
  }
  to.p = stopped ? last : through; to.at = file.at;
  for (const x of to.works.values()) if (x.t < through.t) to.older.add(x.id);          // proven older than what the content covers
  for (const id of vouched) if (to.works.has(id)) to.known.add(id);
}
const N = 20000, bad = Object.fromEntries(Object.keys(RULES).map((k) => [k, 0])); let reached = 0;
for (let i = 0; i < N; i += 1) for (const [name, rule] of Object.entries(RULES)) {
  seed = i * 7919 + 1; let wrong = false, ids = [...Array(24).keys()].sort(() => rnd(3) - 1), pcs = [0, 1].map(() => ({ works: new Map(), p: null, r: new Set(), known: new Set(), older: new Set() }));
  const world = [];
  for (let s = 0, n = 8 + rnd(14); s < n; s += 1) {
    const pc = pcs[rnd(2)], was = pc.p ? listed(pc, rule).map((x) => x.id) : [], other = pcs[1 - pcs.indexOf(pc)], what = rnd(6); let took = false;
    if (what <= 1 && ids.length) { const x = { t: 1 + rnd(3), id: ids.pop() }; world.push(x); pc.works.set(x.id, x); }
    else if (what === 2 && world.length) { const x = world[rnd(world.length)]; pc.works.set(x.id, x); }
    else if (what === 3) write(pc);
    else if (what === 4) for (const x of other.works.values()) pc.works.set(x.id, x);
    else { const file = { p: other.p, r: new Set(other.r), at: other.at }; if (file.p && (!pc.p || file.at > pc.at) && rnd(2)) { adopt(pc, file, rule); took = true; } else bring(pc, file, rule); }
    if (!pc.p) continue;
    const now = new Set(listed(pc, rule).map((x) => x.id));
    if (was.some((id) => !pc.known.has(id) && !now.has(id) && !(took && pc.older.has(id)))) wrong = true;                  // told as new, seen by nobody, gone
    for (const x of pc.works.values()) {
      if (!pc.known.has(x.id) && !pc.older.has(x.id) && x.t >= pc.p.t && !now.has(x.id)) wrong = true;          // new work nobody saw, left out
      if (pc.r.has(x.id) && upTo(x, pc.p) && now.has(x.id)) wrong = true;                 // seen here, told again
      if (rule === GOOD && !pc.known.has(x.id) && x.t === pc.p.t && upTo(x, pc.p)) reached += 1;
    }
  }
  if (wrong) bad[name] += 1;
}
console.log(`隨機 ${N}`); console.log(`遺失 ${bad.規則}`); console.log(`同一時刻、編號較小、沒看過的走到 ${reached} 次`);
for (const [k, n] of Object.entries(bad)) if (k !== "規則") console.log(`${k} ${n > 0 ? "紅" : "綠"}`);
```
