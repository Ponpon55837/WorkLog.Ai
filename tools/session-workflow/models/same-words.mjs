// The same words under two ids, made apart in one Session (#659, 12-30, third form; review M1..M5 and eleven counterexamples).
// No rows are joined, no counts are changed, and nobody guesses who saw what. The list (words, order, makers) is the
// Session's. A row both sides list goes by its own counts, as every row does. For words the two list under different ids:
//   the file holds nothing this computer lacks (its Session and its row, by counts; a decision nobody reviewed holds
//   nothing beside the Session): nothing is asked. Known edge: a row
//   that came by way of a third computer is held without anyone here having been asked; its own computer asks;
//   the same state: the row that still says it once rows of one id are joined stands, the smaller id if both do;
//   another state, or no row says it any more: the Session is a question; the answer takes the chosen side whole, its
//   list, makers and rows of these words.
// What it costs: the other computer is asked once more when it imports, unless it takes the file's side.
import process from "node:process";
let seed = 1; const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const le = (a, b) => Object.keys(a).every((k) => a[k] <= (b[k] ?? 0)), sum = (o) => Object.values(o).reduce((x, y) => x + y, 0);
const join = (a, b) => { const o = { ...a }; for (const k in b) o[k] = Math.max(o[k] ?? 0, b[k]); return o; }, inc = (a, pc) => ({ ...a, [pc]: (a[pc] ?? 0) + 1 });
const GOOD = { bare: true, known: true, still: true, ask: true, whole: true };
const RULES = {
  "基準 編號小的留，不問": { ...GOOD, ask: false },
  "錯版 贏的那邊看過就不問": { ...GOOD, known: "either" },
  "錯版 檔案沒有新東西也問": { ...GOOD, known: false },
  "錯版 沒審核過的決策也要這台有": { ...GOOD, bare: false },
  "錯版 狀態相同只看編號": { ...GOOD, still: false },
  "錯版 只問那一句，清單照工作紀錄": { ...GOOD, whole: false },
  規則: GOOD,
};
let ev = 0; const covers = (a, b, passed) => [...b.seen].every((e) => a.seen.has(e) || passed?.has(e));
const copy = (pc) => ({ rows: new Map([...pc.rows].map(([k, r]) => [k, { ...r }])), list: pc.list.map((l) => ({ ...l })), vv: { ...pc.vv }, name: pc.name, drops: pc.drops, passed: new Set(pc.passed) });
function pull(to, from, rule, answer) {
  const says = (pc) => pc.list.map((l) => `${l.text} ${l.maker}`).join(); let fault = "", asks = 0, relayed = false; const file = answer === "file";
  // One row, one id: its own counts. A row off both lists too.
  const rows = new Map(to.rows);
  for (const f of from.rows.values()) { const l = rows.get(f.id); if (!l) { rows.set(f.id, { ...f }); continue; }
    if (le(f.vv, l.vv)) continue; if (le(l.vv, f.vv)) { rows.set(f.id, { ...f }); continue; }
    const both = { vv: join(l.vv, f.vv), seen: new Set([...l.seen, ...f.seen]) };
    if (l.state === f.state) rows.set(f.id, { ...l, ...both });
    // A decision reviewed on either side is a reviewed one: no review is taken back.
    else if (to.drops && (l.state === "-" || f.state === "-")) rows.set(f.id, { ...(l.state === "-" ? f : l), ...both });
    // A state the list gave (`auto`) is no one's word against a person's.
    else if (l.auto !== f.auto) rows.set(f.id, { ...(l.auto ? f : l), ...both, auto: false });
    else { ev += 1; rows.set(f.id, { ...(file ? f : l), vv: inc(both.vv, to.name), seen: new Set([...both.seen, ev]) }); } }
  // The words both list, each under an id the other does not list.
  const pairs = to.list.flatMap((l) => { const f = from.list.find((e) => e.text === l.text); if (!f || to.list.some((e) => e.id === f.id) || from.list.some((e) => e.id === l.id)) return []; return [[l, f, to.rows.get(l.id), from.rows.get(f.id)]]; });
  // A decision nobody reviewed says no more than its words and maker, which are the Session's; it is not kept off a list.
  const has = (pc, vv, r) => le(vv, pc.vv) && ((rule.bare && to.drops && r.state === "-") || (!!pc.rows.get(r.id) && le(r.vv, pc.rows.get(r.id).vv)));
  const known = (l, f) => rule.known && (has(to, from.vv, f) || (rule.known === "either" && has(from, to.vv, l)));
  const says1 = (r) => rows.get(r.id).state === r.state;
  const apart = pairs.filter(([, , l, f]) => rule.ask && (l.state !== f.state || (rule.still && !says1(l) && !says1(f))));
  const older = le(to.vv, from.vv), newer = le(from.vv, to.vv), asked = (!older && !newer && says(to) !== says(from)) || (rule.whole && apart.some(([, , l, f]) => !known(l, f))), open = asked || !rule.whole ? apart : [];
  const win = (asked ? file : older && !newer) ? from : to;
  const list = win.list.map((place) => {
    const pair = pairs.find(([l, f]) => (win === to ? l : f).id === place.id); if (!pair) return { ...place }; const [, , l, f] = pair; let r;
    if (open.includes(pair)) { asks += 1; r = file ? f : l; ev += 1; rows.set(r.id, { ...r, vv: inc(rows.get(r.id).vv, to.name), auto: false, seen: new Set([...l.seen, ...f.seen, ...rows.get(r.id).seen, ev]) }); return { ...place, id: r.id }; }
    const least = l.id < f.id ? l : f;
    if (rule.known === true && known(l, f) && (l.state !== f.state || (!says1(l) && !says1(f)))) {
      // The file's state was never put to a person here, though its row came by way of another computer.
      if (f.seen.size && !(to.drops && f.state === "-") && !covers(rows.get(l.id), f, to.passed)) relayed = true; return { ...place, id: l.id }; }
    if (l.state === f.state) { r = !rule.still || says1(l) === says1(f) ? least : says1(l) ? l : f; const k = rows.get(r.id); if (k.state !== l.state) fault ||= "兩邊同說的變了"; rows.set(r.id, { ...k, seen: new Set([...k.seen, ...l.seen, ...f.seen]) }); return { ...place, id: r.id }; }
    r = rule.known === "either" ? (has(to, from.vv, f) ? l : f) : least; const o = r === l ? f : l; if (o.seen.size && !covers(rows.get(r.id), o)) fault ||= "遺失"; return { ...place, id: r.id };
  });
  // What stands came from one side: the state of one and the maker of the other were seen together by nobody.
  for (const [l, f, a, b] of pairs) { const e = list.find((x) => x.text === l.text); if (e && l.maker !== f.maker && a.state !== b.state && rows.get(e.id).state !== (e.maker === l.maker ? a : b).state) fault ||= "兩邊拼成一列"; }
  if (new Set(list.map((e) => e.id)).size !== list.length) fault ||= "一列占兩格";
  // Words a person let go, here or where the file came from: what was given to them before is answered for.
  for (const x of from.passed) to.passed.add(x);
  to.list = list; to.rows = rows; to.vv = join(to.vv, from.vv); if (asked) to.vv = inc(to.vv, to.name); leave(to);
  return { fault, asks, relayed };
}
/** What leaves the list with no state: a decision is deleted (`drops`; a review never goes back to none), an outstanding item is closed by the list, and that counts as a change of the row, as the product has it. */
function leave(pc) { for (const r of pc.rows.values()) if (r.state === "-" && !pc.list.some((l) => l.id === r.id)) { if (pc.drops) pc.rows.delete(r.id); else pc.rows.set(r.id, { ...r, state: "gone", auto: true, vv: inc(r.vv, pc.name) }); } }
function put(pc) {
  const words = [...new Set(Array.from({ length: 1 + rnd(2) }, () => ["v", "w", "x"][rnd(3)]))]; const list = [];
  // The product keeps the id of a place whose words were edited, so an id may stand for other words on the other side.
  const renamed = rnd(4) === 0 && pc.list.length === 1 && !words.includes(pc.list[0].text) ? pc.list[0].id : undefined;
  words.forEach((text, i) => { const own = pc.list.find((l) => l.text === text)?.id ?? [...pc.rows.values()].filter((r) => r.text === text && r.id !== renamed && !pc.list.some((l) => l.id === r.id) && !list.some((l) => l.id === r.id)).map((r) => r.id).sort()[0];
    const id = i === 0 && renamed ? renamed : own ?? String(rnd(1e9)).padStart(9, "0"); const old = pc.rows.get(id);
    if (!old) pc.rows.set(id, { id, text, state: "-", auto: false, vv: { [pc.name]: 1 }, seen: new Set() });
    else if (old.text !== text || old.state === "gone") pc.rows.set(id, { ...old, text, state: old.state === "gone" ? "-" : old.state, auto: false, vv: inc(old.vv, pc.name) });
    // Who writes words here has what this computer holds of the same words, as with one computer alone.
    const mine = pc.rows.get(id); mine.seen = new Set([...pc.rows.values()].filter((r) => r.text === text).flatMap((r) => [...r.seen]));
    list.push({ id, text, maker: ["agent", "user"][rnd(2)] }); });
  for (const e of pc.list) if (!list.some((x) => x.text === e.text)) for (const x of pc.rows.get(e.id).seen) pc.passed.add(x);
  pc.list = list; pc.vv = inc(pc.vv, pc.name); leave(pc);
}
const FROM = Number(process.argv[2] ?? 1), N = 40000, bad = Object.fromEntries(Object.keys(RULES).map((k) => [k, {}])), count = { asks: 0, pulls: 0, relayed: 0 }, by = {};
for (let i = 0; i < N; i += 1) for (const [name, rule] of Object.entries(RULES)) {
  seed = i * 7919 + FROM; let wrong = ""; const pcs = Array.from({ length: 2 + rnd(2) }, (_, n) => ({ rows: new Map(), list: [], vv: { m: 1 }, name: "ABC"[n], drops: i % 2 === 1, passed: new Set() })), files = [];
  const take = (a, b, how) => { const f = copy(b), r = pull(a, b, rule, how); wrong ||= r.fault; if (r.relayed && pcs.length === 2) wrong ||= "兩台沒問就留本機"; if (r.relayed && rule === GOOD) count.relayed += 1;
    // The same file again, answered the same way or not: no question, and nothing is written.
    const was = JSON.stringify([a.list, a.vv, [...a.rows]]); if (r.asks && (pull(a, f, rule, how).asks || JSON.stringify([a.list, a.vv, [...a.rows]]) !== was)) wrong ||= "同一份檔又問"; if (rule === GOOD) { count.asks += r.asks; count.pulls += 1; } };
  for (const pc of pcs) put(pc);
  for (let s = 0, n = 5 + rnd(8); s < n; s += 1) { const pc = pcs[rnd(pcs.length)], what = rnd(8);
    if (what === 0) put(pc); else if (what < 4) { const r = pc.rows.get(pc.list[rnd(pc.list.length)].id); ev += 1; pc.rows.set(r.id, { ...r, state: ((other) => other[rnd(other.length)])((pc.drops ? ["yes", "no"] : ["yes", "no", "-"]).filter((x) => x !== r.state)), auto: false, vv: inc(r.vv, pc.name), seen: new Set([...r.seen, ev]) }); }
    else if (what === 4) files.push(copy(pc)); else take(pc, files.length && rnd(3) === 0 ? files[rnd(files.length)] : copy(pcs[rnd(pcs.length)]), rnd(2) ? "file" : "local"); }
  for (let round = 0; round < 3; round += 1) for (const a of pcs) for (const b of pcs) if (a !== b) take(a, copy(b), "file");
  if (new Set(pcs.map((pc) => pc.list.map((l) => `${l.id} ${l.text} ${l.maker} ${pc.rows.get(l.id).state}`).join())).size > 1) wrong ||= "不收斂";
  if (wrong && rule === GOOD) by[`${pcs.length}${i % 2 ? " 決策" : " 未結項"}`] = (by[`${pcs.length}${i % 2 ? " 決策" : " 未結項"}`] ?? 0) + 1;
  if (wrong) bad[name][wrong] = (bad[name][wrong] ?? 0) + 1;
}
console.log(`隨機 ${N}`); console.log(`遺失 ${sum(bad.規則)}`); console.log(`同一句的題目 ${count.asks}，匯入 ${count.pulls} 次；三台轉手而沒在這台問 ${count.relayed} 次`);
for (const [k, o] of Object.entries(bad)) if (k !== "規則") console.log(`${k} ${sum(o) > 0 ? "紅" : "綠"}`); console.error(bad, by);
