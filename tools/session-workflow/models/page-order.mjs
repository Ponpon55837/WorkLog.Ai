// The current version of a Knowledge page after an import (#659, 12-30). A version knows what its writer had read; that is
// the truth, and no rule may ask for it. A file is one version with all it knew. Every order of up to four files is imported.
const perms = (a) => (a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r])));
const holds = (a, b) => [...b].every((x) => a.has(x));
const after = (V, a, b) => (V[a].t !== V[b].t ? V[a].t > V[b].t : a > b);
const join = (V, s, f) => ({ ...s, h: new Set([...s.h, ...f.h]), b: after(V, f.b, s.b) ? f.b : s.b });
const isNewest = (V, x) => ![...x.h].some((v) => after(V, v, x.b));
const latest = (V, x) => { const m = Math.max(...[...x.h].map((v) => V[v].t)); return V[x.b].t === m ? m : m + 0.5; };
/** `containment`, `ask`: the two parts of the rule, so each can be taken out. */
const rule = ({ containment = true, ask = "both", pick = join }) => (V, s, f) => {
  if (holds(s.h, f.h) && holds(f.h, s.h) && s.b === f.b) return s;
  if (containment && holds(s.h, f.h) && !holds(f.h, s.h)) return s;
  if (containment && holds(f.h, s.h) && !holds(s.h, f.h)) return { ...f, asked: s.asked };
  if ((ask && !isNewest(V, s)) || (ask === "both" && !isNewest(V, f))) return { ...s, asked: true };
  return pick(V, s, f);
};
const RULES = {
  "基準 比目前那一版的時間": rule({ ask: false }),
  "錯版 比整份歷史最晚的時間": rule({ ask: false, pick: (V, s, f) => ({ ...join(V, s, f), b: latest(V, f) > latest(V, s) || (latest(V, f) === latest(V, s) && after(V, f.b, s.b)) ? f.b : s.b }) }),
  "錯版 只看本機有沒有倒退": rule({ ask: "here" }),
  "錯版 不看包含": rule({ containment: false, ask: false }),
  規則: rule({}),
};
let seed = 20301230; const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), Math.floor(seed / 65536) % n);
function world(reversed) {
  const n = 3 + rnd(3), V = [{ t: 1, knew: new Set() }];
  for (let i = 1; i <= n; i += 1) {
    const knew = new Set([0]);
    for (let j = 1; j < i; j += 1) if (rnd(2)) for (const x of [j, ...V[j].knew]) knew.add(x);
    V.push({ knew, t: reversed ? 1 + rnd(7) : Math.max(...[...knew].map((x) => V[x].t)) + 1 + rnd(3) });
  }
  const ids = V.map((_, i) => i).slice(1).sort(() => rnd(3) - 1).slice(0, 4);
  return { V, files: ids.map((b) => ({ h: new Set([b, ...V[b].knew]), b })) };
}
/** lost: a version that another one held here replaced is current, or two orders that asked nothing end apart; repeat: the last file again changes something. */
function judge({ V, files }, merge) {
  const ends = new Set(); let lost = false, asked = false, repeat = false;
  for (const order of perms(files)) {
    let s = { h: new Set([0]), b: 0 };
    for (const f of order) s = merge(V, s, f);
    if ([...s.h].some((v) => V[v].knew.has(s.b))) lost = true;
    if (s.asked) asked = true; else ends.add(s.b);
    const again = merge(V, s, order.at(-1)); if (again.b !== s.b || again.h.size !== s.h.size) repeat = true;
  }
  return { lost: lost || ends.size > 1 || repeat, asked };
}
const N = 30000, bad = Object.fromEntries(Object.keys(RULES).map((k) => [k, 0]));
for (let i = 0; i < N; i += 1) { const w = world(true); for (const [k, m] of Object.entries(RULES)) if (judge(w, m).lost) bad[k] += 1; }
let needless = 0;
for (let i = 0; i < 10000; i += 1) if (judge(world(false), RULES.規則).asked) needless += 1;
console.log(`隨機 ${N}`); console.log(`遺失 ${bad.規則}`); console.log(`沒有倒退時多問 ${needless}`);
for (const [k, n] of Object.entries(bad)) if (k !== "規則") console.log(`${k} ${n > 0 ? "紅" : "綠"}`);
process.exit(needless === 0 ? 0 : 1);
