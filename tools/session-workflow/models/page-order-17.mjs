// The current version of a Knowledge page after an import, with histories 1.7 left behind (#659, 12-30). 1.7 takes versions
// into a history without showing them, renumbers them by time, and its clocks go back. The truth is what each writer saw:
// a save replaces the version that was shown, and all that one had replaced. No rule may ask for it.
let seed = 20301231; const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), Math.floor(seed / 65536) % n);
let V; // V[i] = { t, dead: Set of versions it replaced }
const after = (a, b) => (V[a].t !== V[b].t ? V[a].t > V[b].t : a > b);
const holds = (a, b) => [...b].every((x) => a.has(x));
const normal = (x) => ![...x.h].some((v) => after(v, x.b)); // the version shown is the latest of its own history
const replaced = (b, h) => [...h].some((v) => V[v].dead.has(b));
const save = (c, t) => { V.push({ t, dead: new Set([c.b, ...V[c.b].dead]) }); const id = V.length - 1; c.no.set(id, Math.max(...c.no.values()) + 1); c.h.add(id); c.b = id; };
const copy = (c) => ({ h: new Set(c.h), no: new Map(c.no), b: c.b });
/** 1.7.36: numbers that collide are given again by time; the file's text is taken when the last version came with it. */
function import17(c, f) {
  const added = [...f.h].filter((v) => !c.h.has(v)); if (added.length === 0) return;
  const no = new Map([...c.no, ...added.map((v) => [v, f.no.get(v)])]);
  if (new Set(no.values()).size < no.size) {
    const order = [...no.keys()].sort((a, b) => (after(a, b) ? 1 : -1));
    if (V[order.at(-1)].t === V[order.at(-2)].t) return;
    order.forEach((v, i) => no.set(v, i + 1));
  }
  const last = [...no].sort((a, b) => a[1] - b[1]).at(-1)[0];
  c.h = new Set(no.keys()); c.no = no; if (added.includes(last)) c.b = f.b;
}
const take = (c, f, b) => ({ ...c, h: new Set([...c.h, ...f.h]), b });
const later = (c, f) => take(c, f, after(f.b, c.b) ? f.b : c.b);
/** Each answers with the copy after the import, or "ask". */
const RULES = {
  規則: (c, f) => c.b === f.b ? take(c, f, c.b)
    : normal(c) && normal(f) ? later(c, f)
    : holds(c.h, f.h) && !f.h.has(c.b) ? c // nothing new, and the text here was written after what the file knows
    : "ask",
  "基準 比目前那一版的時間": (c, f) => later(c, f),
  "錯版 包含就用它": (c, f) => c.b === f.b ? take(c, f, c.b) : holds(f.h, c.h) && !holds(c.h, f.h) ? take(c, f, f.b) : holds(c.h, f.h) && !holds(f.h, c.h) ? c : normal(c) && normal(f) ? later(c, f) : "ask",
  "錯版 沒有新版本就不動": (c, f) => c.b === f.b ? take(c, f, c.b) : holds(c.h, f.h) ? c : normal(c) && normal(f) ? later(c, f) : "ask",
  "錯版 只看本機有沒有倒退": (c, f) => c.b === f.b ? take(c, f, c.b) : normal(c) ? later(c, f) : holds(c.h, f.h) && !f.h.has(c.b) ? c : "ask",
};
RULES["錯版 沒帶新東西也照問"] = (c, f) => (c.b === f.b ? take(c, f, c.b) : normal(c) && normal(f) ? later(c, f) : "ask");
/** One world: 1.7 on every computer, then an upgrade, then imports and saves by the rule. `back`: clocks may go back. */
function world(rule, back, start) {
  seed = start; V = [{ t: 100, dead: new Set() }];
  const n = 2 + rnd(2), cs = Array.from({ length: n }, () => ({ h: new Set([0]), no: new Map([[0, 1]]), b: 0 }));
  let now = 100; const out = { lost: 0, again: 0, asked: 0, needless: 0 };
  for (let i = 0, k = 3 + rnd(6); i < k; i += 1) {
    const c = cs[rnd(n)]; now += 1 + rnd(3);
    if (rnd(2)) { let t = back ? now - rnd(12) : now; save(c, t); } else import17(c, copy(cs[rnd(n)]));
  }
  for (let i = 0, k = 2 + rnd(5); i < k; i += 1) {
    const c = cs[rnd(n)]; now += 1 + rnd(3);
    const newest = () => Math.max(...[...c.h].map((v) => V[v].t));
    if (rnd(4) === 0) { save(c, Math.max(back ? now - rnd(12) : now, newest() + 1)); continue; }
    const f = copy(cs[rnd(n)]), all = new Set([...c.h, ...f.h]);
    const right = (x) => !replaced(x.b, all), ownWrong = replaced(c.b, c.h) || replaced(f.b, f.h);
    const was = { mine: right(c), theirs: right(f) }, r = rule(c, f);
    if (r === "ask") {
      out.asked += 1; if (normal(c) && normal(f)) out.needless += 1;
      // Answered: what was chosen is saved as a new version. The same file must then ask no more.
      const pick = rnd(2) ? f.b : c.b, dead = new Set([c.b, f.b, ...V[c.b].dead, ...V[f.b].dead]); f.h.forEach((v) => { if (!c.no.has(v)) c.no.set(v, c.no.size + 1); c.h.add(v); });
      V.push({ t: Math.max(now, newest() + 1), dead, says: pick }); const id = V.length - 1; c.h.add(id); c.no.set(id, c.no.size + 1); c.b = id;
      if (rule(c, f) === "ask") out.again += 1;
      continue;
    }
    // Lost: the text now shown was replaced by a version held here, though a side showed one that nothing replaced, and
    // no side was already wrong by itself with nothing in either file that tells.
    if (replaced(r.b, r.h) && (was.mine || was.theirs) && (!ownWrong || !normal(c) || !normal(f))) out.lost += 1;
    r.h.forEach((v) => { if (!c.no.has(v)) c.no.set(v, c.no.size + 1); }); c.h = r.h; c.b = r.b;
    const t = rule(c, f); if (t === "ask" || t.b !== c.b || t.h.size !== c.h.size) out.again += 1;
  }
  return out;
}
const N = 60000, sum = {};
for (const [k, r] of Object.entries(RULES)) { const s = (sum[k] = { lost: 0, again: 0, asked: 0 }); for (let i = 1; i <= N; i += 1) { const o = world(r, true, i * 7919); for (const x in s) s[x] += o[x]; } }
let quiet = 0, wrong = 0; for (let i = 1; i <= 20000; i += 1) { const o = world(RULES.規則, false, i * 104729); quiet += o.asked; wrong += o.lost; }
console.log(`隨機 ${N}`); console.log(`遺失 ${sum.規則.lost}`); console.log(`同一份再匯又問或又寫 ${sum.規則.again}`); console.log(`沒有倒退時：問 ${quiet}，遺失 ${wrong}`);
for (const [k, s] of Object.entries(sum)) if (k !== "規則") console.log(`${k} ${s.lost + s.again > 0 ? "紅" : "綠"}`);
if (process.argv[2]) console.log(sum);
process.exit(sum.規則.again === 0 && wrong === 0 ? 0 : 1);
