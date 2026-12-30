// Who made a decision off the list, taken together with its Session (#659, 12-30). One Session S (text, counts) and one
// decision d (maker, counts). A maker written here counts on both; the text of S alone counts on S. Truth, apart from
// every rule: `knows`, the makers written that the state of d was made knowing. A maker goes without a question when the
// one that stays was not made knowing it.
//   S asked (texts differ, no order): the answer takes S and d; unanswered, neither is taken or counted.
//   S has an order: the newer side, whole.
//   S says the same with no order: makers alike, both counts join; else d goes by its own order; else d is asked, and
//   unanswered neither S nor d is counted.
// An import that only adds takes no newer side: S or d whose newer copy is the file's stays as it is, uncounted, and so
// does all of S then. What it will not take it does not ask: an answer given to a question always settles it.
let seed = 1; const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const le = (a, b) => Object.keys(a).every((k) => a[k] <= (b[k] ?? 0));
const join = (a, b) => { const o = { ...a }; for (const k in b) o[k] = Math.max(o[k] ?? 0, b[k]); return o; };
const inc = (a, pc) => ({ ...a, [pc]: (a[pc] ?? 0) + 1 });
const GOOD = { group: true, order: "own", asks: true, addsOnly: "quiet" };
const RULES = {
  "基準 沒答也併工作的計次": { ...GOOD, group: false },
  "錯版 沒有先後就留本機，不問": { ...GOOD, asks: false },
  "錯版 決策有先後也一律留本機": { ...GOOD, order: "local" },
  "錯版 決策照編號大的電腦": { ...GOOD, order: "name" },
  "錯版 只新增照問但不收答案": { ...GOOD, addsOnly: "deaf" },
  "錯版 只新增收下決策的答案，工作不收": { ...GOOD, addsOnly: "alone" },
  規則: GOOD,
};
let ev = 0, cell = 0, quiet = 0;
function pull(to, from, rule, answer, addsOnly = false) {
  let lost = false;
  const take = (side, s, d) => { const lose = side === from ? to : from;
    // Kept or taken with no person asked: what the other copy was made knowing has to be known by this one.
    if (!d && side.maker !== lose.maker && ![...lose.knows].every((e) => side.knows.has(e))) lost = true;
    const knows = d || side.maker === lose.maker ? new Set([...to.knows, ...from.knows]) : new Set(side.knows);
    const [sv, dv] = [join(to.sv, from.sv), join(to.dv, from.dv)];
    Object.assign(to, { text: side.text, maker: side.maker, knows, sv: s ? inc(sv, to.name) : sv, dv: d ? inc(dv, to.name) : dv }); };
  const [older, newer] = [le(from.sv, to.sv), le(to.sv, from.sv)];
  const chosen = answer === "file" ? from : answer === "local" ? to : undefined;
  if (older) { if (!newer || to.maker === from.maker) { take(to, false, false); return lost; } }
  else if (newer) {
    if (!addsOnly) { take(from, false, false); return lost; }
    // S waits for an import that takes it. Its decision with copies of no order: is the person asked now?
    const apart = to.maker !== from.maker && !le(from.dv, to.dv) && !le(to.dv, from.dv);
    if (apart && rule === GOOD) quiet += 1;
    if (apart && chosen && rule.addsOnly === "deaf") return true;
    if (apart && chosen && rule.addsOnly === "alone") to.dv = inc(join(to.dv, from.dv), to.name);
    return lost;
  }
  else if (to.text !== from.text) { if (chosen) take(chosen, true, true); else if (!rule.group) to.sv = join(to.sv, from.sv); return lost; }
  if (to.maker === from.maker) { take(to, false, false); return lost; }
  const [dOlder, dNewer] = [le(from.dv, to.dv), le(to.dv, from.dv)];
  if (dNewer && !dOlder && addsOnly) return lost;
  if (dOlder !== dNewer) { if (rule === GOOD) cell += 1;
    take(rule.order === "local" ? to : rule.order === "name" ? (to.name > from.name ? to : from) : dNewer ? from : to, false, false); return lost; }
  if (!rule.asks) take(to, false, false);
  else if (chosen) take(chosen, false, true);
  else if (!rule.group) to.sv = join(to.sv, from.sv);
  return lost;
}
const N = 40000, bad = Object.fromEntries(Object.keys(RULES).map((k) => [k, 0])); let apart = 0;
for (let i = 0; i < N; i += 1) for (const [name, rule] of Object.entries(RULES)) {
  seed = i * 7919 + 1; let wrong = false;
  const pcs = Array.from({ length: 2 + rnd(3) }, (_, n) => ({ name: "ABCD"[n], text: "t", maker: "agent", knows: new Set(), sv: { m: 1 }, dv: { m: 1 } }));
  const copy = (pc) => ({ ...pc, knows: new Set(pc.knows), sv: { ...pc.sv }, dv: { ...pc.dv } }), files = [];
  for (let s = 0, n = 5 + rnd(10); s < n; s += 1) { const pc = pcs[rnd(pcs.length)], what = rnd(8);
    if (what === 0) { pc.maker = pc.maker === "agent" ? "user" : "agent"; pc.dv = inc(pc.dv, pc.name); pc.sv = inc(pc.sv, pc.name); pc.knows.add((ev += 1)); }
    else if (what < 3) { pc.text = pc.text === "t" ? "u" : "t"; pc.sv = inc(pc.sv, pc.name); }
    // A verdict on d: made knowing what stands here of d.
    else if (what === 3) pc.dv = inc(pc.dv, pc.name);
    else if (what === 4) files.push(copy(pc));
    else { const from = files.length && rnd(3) === 0 ? files[rnd(files.length)] : copy(pcs[rnd(pcs.length)]); if (from.name !== pc.name || files.includes(from)) wrong ||= pull(pc, copy(from), rule, ["file", "local", "none"][rnd(3)], rnd(3) === 0); } }
  for (let r = 0; r < 3; r += 1) for (const a of pcs) for (const b of pcs) if (a !== b) wrong ||= pull(a, copy(b), rule, "file");
  if (rule === GOOD && !wrong && new Set(pcs.map((pc) => `${pc.text} ${pc.maker}`)).size > 1) apart += 1;
  if (wrong) bad[name] += 1;
}
console.log(`隨機 ${N}`); console.log(`遺失 ${bad.規則}`); console.log(`決策自己有先後的那一格走到 ${cell} 次；只新增先不問 ${quiet} 次；最後不同 ${apart}`);
for (const [k, n] of Object.entries(bad)) if (k !== "規則") console.log(`${k} ${n > 0 ? "紅" : "綠"}`);
