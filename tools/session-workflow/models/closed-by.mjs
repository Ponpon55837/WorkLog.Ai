// Who closed an outstanding item, when two copies say the same status (#659, 12-31). An item is pending or closed; a
// closed one was closed by its list (which may open it again) or by a person (which a list never undoes).
//   D(copy) = what a copy says beyond the compared status: that a person closed it. Who opened a pending item is not
//   kept and is nobody's verdict: a list may take any pending item off, on one computer as on two.
//   Same status, the row here stays:  vv' = vv(here) ∨ vv(file) if D(file) ⊆ D(here), else vv(here)
//   Same status, newer side wins:     the copy a person gave goes before one that only left its list; both counts join
//   Different status:                 the newer side; with no order a person is asked, and the answer is a person's
// An import that only adds never takes the file's copy without an answer, and so counts it only when D(file) ⊆ D(here).
// Truth, apart from every rule: `knows`, the persons' closings a copy was made knowing.
let seed = 1; const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const le = (a, b) => Object.keys(a).every((k) => a[k] <= (b[k] ?? 0));
const join = (a, b) => { const o = { ...a }; for (const k in b) o[k] = Math.max(o[k] ?? 0, b[k]); return o; };
const inc = (a, pc) => ({ ...a, [pc]: (a[pc] ?? 0) + 1 });
const GOOD = { holds: true, person: true, asks: true };
const RULES = {
  "基準 只新增照併對方的計次": { ...GOOD, holds: false },
  "錯版 較新者為準時不看誰關的": { ...GOOD, person: false },
  "錯版 沒有先後就留本機，不問": { ...GOOD, asks: false },
  規則: GOOD,
};
let ev = 0, cell = 0, apart = 0;
const all = (a, b) => new Set([...a, ...b]);
function pull(to, from, rule, answer, addsOnly) {
  const [older, newer] = [le(from.vv, to.vv), le(to.vv, from.vv)];
  if (to.open === from.open) {
    const fileOnly = from.person && !to.person;
    if (fileOnly && addsOnly) { if (rule === GOOD) cell += 1; if (!rule.holds) to.vv = join(to.vv, from.vv); return false; }
    // What the row says of a person is now what either copy said; without that the verdict is not known here.
    if (fileOnly && !rule.person) { to.vv = join(to.vv, from.vv); return false; }
    Object.assign(to, { person: to.person || from.person, knows: all(to.knows, from.knows), vv: join(to.vv, from.vv) });
    return false;
  }
  const gone = (lose, win) => ![...lose.knows].every((e) => win.knows.has(e));
  if (older) return gone(from, to) && !newer;
  if (newer) { if (addsOnly) return false; const lost = gone(to, from); Object.assign(to, { open: from.open, person: from.person, knows: new Set(from.knows), vv: { ...from.vv } }); return lost; }
  if (!rule.asks) { const lost = gone(from, to); to.vv = join(to.vv, from.vv); return lost; }
  if (answer === "none") return false;
  const open = answer === "file" ? from.open : to.open, knows = all(to.knows, from.knows);
  Object.assign(to, { open, person: !open, knows: open ? knows : knows.add((ev += 1)), vv: inc(join(to.vv, from.vv), to.name) });
  return false;
}
const N = 40000, bad = Object.fromEntries(Object.keys(RULES).map((k) => [k, 0]));
for (let i = 0; i < N; i += 1) for (const [name, rule] of Object.entries(RULES)) {
  seed = i * 7919 + 1; let wrong = false;
  const pcs = Array.from({ length: 2 + rnd(3) }, (_, n) => ({ name: "ABCD"[n], open: true, person: false, knows: new Set(), vv: { m: 1 } }));
  const copy = (pc) => ({ ...pc, knows: new Set(pc.knows), vv: { ...pc.vv } }), files = [];
  for (let s = 0, n = 5 + rnd(10); s < n; s += 1) { const pc = pcs[rnd(pcs.length)], what = rnd(8);
    if (what === 0) { if (pc.open) Object.assign(pc, { open: false, person: false, vv: inc(pc.vv, pc.name) }); }
    else if (what === 1) { if (!pc.open && !pc.person) Object.assign(pc, { open: true, vv: inc(pc.vv, pc.name) }); }
    else if (what === 2) { if (pc.open || !pc.person) Object.assign(pc, { open: false, person: true, vv: inc(pc.vv, pc.name) }), pc.knows.add((ev += 1)); }
    else if (what === 3) { if (!pc.open) Object.assign(pc, { open: true, person: false, vv: inc(pc.vv, pc.name) }); }
    else if (what === 4) files.push(copy(pc));
    else { const from = files.length && rnd(3) === 0 ? files[rnd(files.length)] : copy(pcs[rnd(pcs.length)]); if (from.name !== pc.name || files.includes(from)) wrong ||= pull(pc, copy(from), rule, ["file", "local", "none"][rnd(3)], rnd(3) === 0); } }
  for (let r = 0; r < 3; r += 1) for (const a of pcs) for (const b of pcs) if (a !== b) wrong ||= pull(a, copy(b), rule, "file", false);
  if (rule === GOOD && !wrong && new Set(pcs.map((pc) => `${pc.open} ${pc.person}`)).size > 1) apart += 1;
  if (wrong) bad[name] += 1;
}
console.log(`隨機 ${N}`); console.log(`遺失 ${bad.規則}`); console.log(`只新增、只有檔案是人關的那一格走到 ${cell} 次；最後不同 ${apart}`);
for (const [k, n] of Object.entries(bad)) if (k !== "規則") console.log(`${k} ${n > 0 ? "紅" : "綠"}`);
