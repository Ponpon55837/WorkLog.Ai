// Rows of the same words, made apart (#659, 12-30, review M1..M5 and four counterexamples to the first rule).
// The rule: within a Session the same words are the same row. Rows of one text pair by id, what is left by place; a pair is
// ONE row, under the smaller id, and its state follows the rule every row has: its own counts. Nothing new is decided here.
//   newer by counts: it stands; equal states: joined; apart and different: a question, and the answer is a change of its own.
//   Making a row is no change of its state: it counts 0, so a row nobody gave a state never stands against one that has.
//   The words listed, their makers and their order are the Session's, by the Session's counts.
// The truth is kept beside the rows, never read by the rule: each state given is an event that knows the events before it.
let seed = 1; /** Mulberry32: each history has a seed of its own. */
const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const le = (a, b) => Object.keys(a).every((k) => a[k] <= (b[k] ?? 0)); const sum = (a) => Object.values(a).reduce((x, y) => x + y, 0);
const join = (a, b) => { const o = { ...a }; for (const k in b) o[k] = Math.max(o[k] ?? 0, b[k]); return o; }; const inc = (a, pc) => ({ ...a, [pc]: (a[pc] ?? 0) + 1 });
const FIRST = { pairing: "id", answer: true, canon: true, states: true };
const RULES = {
  "基準 不同編號就是兩筆，再選一筆留": { ...FIRST, pairing: "none" },
  "錯版 建立也算一次修改": { ...FIRST, made: 1 },
  "錯版 只照位置配對": { ...FIRST, pairing: "place" },
  "錯版 作答不算一次修改": { ...FIRST, answer: false },
  "錯版 留本機的編號，不留小的": { ...FIRST, canon: false },
  "錯版 狀態跟著選的那份工作紀錄": { ...FIRST, states: false },
  規則: FIRST,
};
let ev = 0;
const past = (r) => r.seen; // events of the words this row's state was given after, itself included
const copy = (pc) => ({ rows: new Map([...pc.rows].map(([k, r]) => [k, { ...r }])), list: pc.list.map((l) => ({ ...l })), vv: { ...pc.vv }, name: pc.name });
/** The rows of one text: the listed ones in their order, then the others by id. */
const ordered = (pc, text) => { const at = new Map(pc.list.map((l, i) => [l.id, i])); return [...pc.rows.values()].filter((r) => r.text === text).sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9) || (a.id < b.id ? -1 : 1)); };
function pairs(to, from, text, how) {
  const [L, F] = [ordered(to, text), ordered(from, text)], out = [];
  if (how !== "place") for (const l of [...L]) { const f = F.find((x) => x.id === l.id); if (f) { out.push([l, f]); L.splice(L.indexOf(l), 1); F.splice(F.indexOf(f), 1); } }
  if (how !== "none") { const [ll, ff] = [L, F].map((x, i) => x.filter((r) => (i ? from : to).list.some((e) => e.id === r.id))); while (ll.length && ff.length) { const [l, f] = [ll.shift(), ff.shift()]; out.push([l, f]); L.splice(L.indexOf(l), 1); F.splice(F.indexOf(f), 1); }
    while (L.length && F.length) out.push([L.shift(), F.shift()]); }
  return [...out, ...L.map((l) => [l, undefined]), ...F.map((f) => [undefined, f])];
}
function pull(to, from, rule, answer, twice) {
  const say = (pc) => pc.list.map((l) => `${l.text} ${l.maker}`).join(); let fault = "";
  const older = le(to.vv, from.vv), newer = le(from.vv, to.vv), asked = !older && !newer && say(to) !== say(from);
  const winner = asked ? (answer === "file" ? from : to) : newer ? to : older ? from : to;
  const rename = new Map(), rows = new Map();
  for (const text of new Set([...to.rows.values(), ...from.rows.values()].map((r) => r.text))) for (const [l, f] of pairs(to, from, text, rule.pairing)) {
    const id = l && f ? (rule.canon ? (l.id < f.id ? l.id : f.id) : l.id) : (l ?? f).id; if (l) rename.set(`L${l.id}`, id); if (f) rename.set(`F${f.id}`, id);
    if (!l || !f) { rows.set(id, { ...(l ?? f) }); continue; }
    let row;
    if (!rule.states && asked) row = { ...(answer === "file" ? f : l), vv: join(l.vv, f.vv) };
    else if (l.state === f.state) row = { ...l, vv: join(l.vv, f.vv) };
    else if (le(l.vv, f.vv)) row = { ...f }; else if (le(f.vv, l.vv)) row = { ...l };
    else { // the question
      const pick = answer === "file" ? f : l; const both = join(l.vv, f.vv), all = new Set([...past(l), ...past(f)]);
      if ([...past(l)].every((e) => past(f).has(e)) || [...past(f)].every((e) => past(l).has(e))) fault ||= "多問";
      ev += 1; row = { ...pick, vv: rule.answer ? inc(both, to.name) : both, seen: new Set([...all, ev]) }; rows.set(id, { ...row, id }); continue;
    }
    // The truth: what stands was given after every state either side holds, or says the same.
    for (const o of [l, f]) if (o.state !== row.state && ![...past(o)].every((e) => past(row).has(e))) fault ||= "遺失";
    if (l.state === f.state || (past(l).size === 0 && past(f).size === 0)) row.seen = new Set([...past(l), ...past(f)]);
    rows.set(id, { ...row, id });
  }
  const side = winner === from ? "F" : "L"; to.list = winner.list.map((e) => ({ ...e, id: rename.get(side + e.id) ?? e.id }));
  // Said once, the words are one row: no state of theirs is left on another.
  for (const e of to.list) if (!twice) for (const o of rows.values()) if (o.text === e.text && o.id !== e.id && ![...past(o)].every((x) => past(rows.get(e.id)).has(x))) fault ||= "遺失";
  if (new Set(to.list.map((e) => e.id)).size !== to.list.length) fault ||= "一筆占兩格";
  to.rows = rows; to.vv = join(to.vv, from.vv); if (asked) to.vv = inc(to.vv, to.name);
  return fault;
}
const N = 40000, [once, again] = [0, 1].map(() => Object.fromEntries(Object.keys(RULES).map((k) => [k, {}])));
for (let i = 0; i < N; i += 1) { const start = i * 7919 + 1, twice = i % 2 === 1, bad = twice ? again : once;
  for (const [name, rule] of Object.entries(RULES)) { seed = start; let wrong = "";
    const pcs = Array.from({ length: 2 + rnd(2) }, (_, n) => ({ rows: new Map(), list: [], vv: { m: 1 }, name: "ABC"[n] })), files = [];
    const put = (pc) => { const words = Array.from({ length: 1 + rnd(2) }, () => ["v", "w", "x", "y"][rnd(4)]).filter((t, i, all) => twice || all.indexOf(t) === i); const free = new Map();
      pc.list = words.map((text) => { const have = free.get(text) ?? ordered(pc, text); free.set(text, have); let r = have.shift(); if (!r) { r = { id: String(rnd(1e9)).padStart(9, "0"), text, state: "-", vv: { [pc.name]: rule.made ?? 0 }, seen: new Set() }; pc.rows.set(r.id, r); } return { id: r.id, text, maker: ["agent", "user"][rnd(2)] }; }); pc.vv = inc(pc.vv, pc.name); };
    for (const pc of pcs) put(pc);
    for (let s = 0, n = 5 + rnd(8); s < n; s += 1) { const pc = pcs[rnd(pcs.length)], what = rnd(8);
      if (what === 0) put(pc); else if (what < 4) { const r = pc.rows.get(pc.list[rnd(pc.list.length)].id), to = ["yes", "no", "-"].filter((x) => r && x !== r.state)[rnd(2)]; if (r) { ev += 1; pc.rows.set(r.id, { ...r, state: to, vv: inc(r.vv, pc.name), seen: new Set([...r.seen, ev]) }); } }
      else if (what === 4) files.push(copy(pc)); else { const from = files.length && rnd(3) === 0 ? files[rnd(files.length)] : copy(pcs[rnd(pcs.length)]); if (from.name !== pc.name || rnd(4) === 0) wrong ||= pull(pc, from, rule, rnd(2) ? "file" : "local", twice); } }
    for (let round = 0; round < 3; round += 1) for (const a of pcs) for (const b of pcs) if (a !== b) wrong ||= pull(a, copy(b), rule, "file", twice);
    if (new Set(pcs.map((pc) => pc.list.map((l) => `${l.text} ${l.maker} ${pc.rows.get(l.id)?.state}`).join())).size > 1) wrong ||= "不收斂";
    if (rule === FIRST && new Set(pcs.map((pc) => pc.list.map((l) => l.id).join())).size > 1) wrong ||= "編號不同";
    if (wrong) bad[name][wrong] = (bad[name][wrong] ?? 0) + 1; } }
console.log(`隨機 ${N}`); console.log(`遺失 ${sum(once.規則)}`); console.log(`同一句寫兩次時 ${sum(again.規則)} 段（共 ${N / 2}）`);
for (const k of Object.keys(RULES)) if (k !== "規則") console.log(`${k} ${sum(once[k]) + sum(again[k]) > 0 ? "紅" : "綠"}`); console.error(once, again);
