// The same words under two ids, made apart in one Session (#659, 12-30, third form; review M1..M5 and eleven counterexamples).
// No rows are joined, no counts are changed, and nobody guesses who saw what. The list (words, order, makers) is the
// Session's. A row both sides list goes by its own counts, as every row does. For words the two list under different ids:
//   the same state: the smaller id stands;
//   another state: the Session is a question, always; the answer takes the chosen side whole, its list, makers and rows.
// Nothing given to these words can go without a question, by construction. What it costs: the other computer is asked
// once more when it imports, unless it takes the file's side.
let seed = 1; const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const le = (a, b) => Object.keys(a).every((k) => a[k] <= (b[k] ?? 0)), sum = (o) => Object.values(o).reduce((x, y) => x + y, 0);
const join = (a, b) => { const o = { ...a }; for (const k in b) o[k] = Math.max(o[k] ?? 0, b[k]); return o; }, inc = (a, pc) => ({ ...a, [pc]: (a[pc] ?? 0) + 1 });
const GOOD = { saw: "none", ask: true, whole: true };
const RULES = {
  "基準 編號小的留，不問": { ...GOOD, ask: false },
  "錯版 狀態跟贏的清單，不問": { ...GOOD, saw: "winner" },
  "錯版 手上有那列就算看過，不問": { ...GOOD, saw: "any" },
  "錯版 手上那列的計次夠新就算看過，不問": { ...GOOD, saw: "row" },
  "錯版 只問那一句，清單照工作紀錄": { ...GOOD, whole: false },
  規則: GOOD,
};
let ev = 0; const covers = (a, b, passed) => [...b.seen].every((e) => a.seen.has(e) || passed?.has(e));
const copy = (pc) => ({ rows: new Map([...pc.rows].map(([k, r]) => [k, { ...r }])), list: pc.list.map((l) => ({ ...l })), vv: { ...pc.vv }, name: pc.name, passed: new Set(pc.passed) });
function pull(to, from, rule, answer) {
  const says = (pc) => pc.list.map((l) => `${l.text} ${l.maker}`).join(); let fault = "", asks = 0, needless = 0; const file = answer === "file";
  const older = le(to.vv, from.vv), newer = le(from.vv, to.vv), apart = to.list.some((l) => { const f = from.list.find((e) => e.text === l.text); return f && f.id !== l.id && !to.list.some((e) => e.id === f.id) && !from.list.some((e) => e.id === l.id) && to.rows.get(l.id).state !== from.rows.get(f.id).state; });
  const asked = (!older && !newer && says(to) !== says(from)) || (rule.ask && rule.whole && rule.saw === "none" && apart);
  const [win, lose] = (asked ? file : older && !newer) ? [from, to] : [to, from]; const lists = (pc, id) => pc.list.some((l) => l.id === id);
  // One row, one id: its own counts. A row off both lists too: that is how a side comes to have seen it.
  const rows = new Map(to.rows);
  for (const f of from.rows.values()) { const l = rows.get(f.id); if (!l) { rows.set(f.id, { ...f }); continue; }
    if (le(f.vv, l.vv)) continue; if (le(l.vv, f.vv)) { rows.set(f.id, { ...f }); continue; }
    const both = { vv: join(l.vv, f.vv), seen: new Set([...l.seen, ...f.seen]) };
    if (l.state === f.state) rows.set(f.id, { ...l, ...both });
    // A state the list gave (`auto`) is no one's word against a person's.
    else if (l.auto !== f.auto) rows.set(f.id, { ...(l.auto ? f : l), ...both, auto: false });
    else { ev += 1; rows.set(f.id, { ...(file ? f : l), vv: inc(both.vv, to.name), seen: new Set([...both.seen, ev]) }); } }
  const taken = new Set();
  const list = win.list.map((place) => {
    const at = lose.list.find((l) => l.text === place.text && !lists(win, l.id) && !taken.has(l.id)); if (lists(lose, place.id) || !at) return { ...place };
    taken.add(at.id); const own = win.rows.get(place.id), other = lose.rows.get(at.id), stay = (r) => ({ ...place, id: r.id });
    const saw = (pc, r) => { const c = pc.rows.get(r.id); return rule.saw !== "none" && !!c && (rule.saw === "any" || le(r.vv, c.vv)); };
    const [w, l] = rule.saw === "winner" ? [true, false] : [saw(win, other), saw(lose, own)];
    if (own.state === other.state) { const r = own.id < other.id ? own : other; const k = rows.get(r.id); k.seen = new Set([...own.seen, ...other.seen]); return stay(r); }
    if (w !== l) { const [r, o] = w ? [own, other] : [other, own]; if (o.seen.size && !covers(r, o, (w ? win : lose).passed)) fault ||= "遺失"; return stay(r); }
    if (!rule.ask) { const r = own.id < other.id ? own : other, o = r === own ? other : own; if (o.seen.size && !covers(r, o)) fault ||= "遺失"; return stay(r); }
    asks += 1; if (covers(own, other) || covers(other, own)) needless += 1;
    const r = (win === from) === file ? own : other; ev += 1; rows.set(r.id, { ...r, vv: inc(rows.get(r.id).vv, to.name), auto: false, seen: new Set([...own.seen, ...other.seen, ev]) }); return stay(r);
  });
  // What stands came from one side: a place whose state is one side's and whose maker is the other's was seen by nobody.
  for (const e of list) { const [l, f] = [to, from].map((pc) => pc.list.find((x) => x.text === e.text)); if (!l || !f || l.id === f.id || l.maker === f.maker) continue; const [a, b] = [to.rows.get(l.id).state, from.rows.get(f.id).state]; if (a !== b && rows.get(e.id).state !== (e.maker === l.maker ? a : b)) fault ||= "兩邊拼成一列"; }
  if (new Set(list.map((e) => e.id)).size !== list.length) fault ||= "一列占兩格";
  // Words a person let go: a list chosen without them. What was given to them before is answered for.
  if (asked) for (const e of [...to.list, ...from.list]) if (!list.some((x) => x.text === e.text)) for (const x of (rows.get(e.id)?.seen ?? [])) to.passed.add(x);
  for (const x of from.passed) to.passed.add(x);
  to.list = list; to.rows = rows; to.vv = join(to.vv, from.vv); if (asked) to.vv = inc(to.vv, to.name); leave(to);
  return { fault, asks, needless };
}
/** What leaves the list is closed by the list, and that counts as a change of the row, as the product has it. */
function leave(pc) { for (const r of pc.rows.values()) if (r.state === "-" && !pc.list.some((l) => l.id === r.id)) pc.rows.set(r.id, { ...r, state: "gone", auto: true, vv: inc(r.vv, pc.name) }); }
function put(pc) {
  const words = [...new Set(Array.from({ length: 1 + rnd(2) }, () => ["v", "w", "x"][rnd(3)]))]; const list = [];
  // The product keeps the id of a place whose words were edited, so an id may stand for other words on the other side.
  const renamed = rnd(4) === 0 && pc.list.length === 1 && !words.includes(pc.list[0].text) ? pc.list[0].id : undefined;
  words.forEach((text, i) => { const own = pc.list.find((l) => l.text === text)?.id ?? [...pc.rows.values()].filter((r) => r.text === text && !list.some((l) => l.id === r.id)).map((r) => r.id).sort()[0];
    const id = i === 0 && renamed ? renamed : own ?? String(rnd(1e9)).padStart(9, "0"); const old = pc.rows.get(id);
    if (!old) pc.rows.set(id, { id, text, state: "-", auto: false, vv: { [pc.name]: 1 }, seen: new Set() });
    else if (old.text !== text || old.state === "gone") pc.rows.set(id, { ...old, text, state: old.state === "gone" ? "-" : old.state, auto: false, vv: inc(old.vv, pc.name) });
    // Who writes words here has what this computer holds of the same words, as with one computer alone.
    const mine = pc.rows.get(id); mine.seen = new Set([...pc.rows.values()].filter((r) => r.text === text).flatMap((r) => [...r.seen]));
    list.push({ id, text, maker: ["agent", "user"][rnd(2)] }); });
  for (const e of pc.list) if (!list.some((x) => x.text === e.text)) for (const x of pc.rows.get(e.id).seen) pc.passed.add(x);
  pc.list = list; pc.vv = inc(pc.vv, pc.name); leave(pc);
}
const N = 40000, bad = Object.fromEntries(Object.keys(RULES).map((k) => [k, {}])), count = { asks: 0, needless: 0, pulls: 0 }, by = { 2: 0, 3: 0 };
for (let i = 0; i < N; i += 1) for (const [name, rule] of Object.entries(RULES)) {
  seed = i * 7919 + 1; let wrong = ""; const pcs = Array.from({ length: 2 + rnd(2) }, (_, n) => ({ rows: new Map(), list: [], vv: { m: 1 }, name: "ABC"[n], passed: new Set() })), files = [];
  const take = (a, b, how) => { const r = pull(a, b, rule, how); wrong ||= r.fault; if (rule === GOOD) { count.asks += r.asks; count.needless += r.needless; count.pulls += 1; } };
  for (const pc of pcs) put(pc);
  for (let s = 0, n = 5 + rnd(8); s < n; s += 1) { const pc = pcs[rnd(pcs.length)], what = rnd(8);
    if (what === 0) put(pc); else if (what < 4) { const r = pc.rows.get(pc.list[rnd(pc.list.length)].id); ev += 1; pc.rows.set(r.id, { ...r, state: ["yes", "no", "-"].filter((x) => x !== r.state)[rnd(2)], auto: false, vv: inc(r.vv, pc.name), seen: new Set([...r.seen, ev]) }); }
    else if (what === 4) files.push(copy(pc)); else take(pc, files.length && rnd(3) === 0 ? files[rnd(files.length)] : copy(pcs[rnd(pcs.length)]), rnd(2) ? "file" : "local"); }
  for (let round = 0; round < 3; round += 1) for (const a of pcs) for (const b of pcs) if (a !== b) take(a, copy(b), "file");
  if (new Set(pcs.map((pc) => pc.list.map((l) => `${l.id} ${l.text} ${l.maker} ${pc.rows.get(l.id).state}`).join())).size > 1) wrong ||= "不收斂";
  if (wrong && rule === GOOD) by[pcs.length] += 1;
  if (wrong) bad[name][wrong] = (bad[name][wrong] ?? 0) + 1;
}
console.log(`隨機 ${N}`); console.log(`遺失 ${sum(bad.規則)}`); console.log(`同一句的題目 ${count.asks}，其中其實不必問 ${count.needless}，匯入 ${count.pulls} 次`);
for (const [k, o] of Object.entries(bad)) if (k !== "規則") console.log(`${k} ${sum(o) > 0 ? "紅" : "綠"}`); console.error(bad, by);
