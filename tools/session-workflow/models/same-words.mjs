// Two rows of the same words, each made on its own computer (#659, 12-30, review M1..M5). A Session lists words with a maker;
// a row of those words holds a state a person or an Agent gave it (a review, an item done). What must hold after an import:
//   the list, makers included, is the winner's; the state of listed words is the one given last, as far as either side saw;
//   two states given without seeing each other are a question of the Session, and the answer takes the chosen side whole.
let seed = 20301232; const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), Math.floor(seed / 65536) % n);
let clock = 0; const fresh = () => String(rnd(1e9)).padStart(9, "0"); const byId = (a, b) => (a.id < b.id ? -1 : 1);
const holds = (a, b) => [...b].every((x) => a.has(x)); const union = (a, b) => new Set([...a, ...b]);
// `base`: what the row said when it was made; the Session's edits a computer has seen, `knows`, order the two lists.
const RULES = {
  "基準 審核過先、再看編號，相反的不問": { conflict: false, order: "review" },
  "錯版 狀態跟贏的一邊": { conflict: false, order: "winner" },
  "錯版 相反就問，但不看誰看過誰": { conflict: "always", order: "seen" },
  "錯版 只看有沒有動過，輸的那邊動過就算": { conflict: true, order: "touched" },
  規則: { conflict: true, order: "seen" },
};
const touched = (r) => r && r.state !== "-";
/** The rows of the words on either side, those off the list too, one per id: the copy that saw more changes. */
function held(to, from, text) {
  const out = new Map();
  for (const pc of [to, from]) for (const r of pc.rows.values()) if (r.text === text) { const o = out.get(r.id); if (!o || holds(r.vv, o.vv)) out.set(r.id, r); }
  return [...out.values()];
}
const listed = (pc, text) => pc.list.map((l) => pc.rows.get(l.id)).find((r) => r.text === text);
/** The states given to the words that the side whose list is `win` had not seen when it listed its own row. */
function unseen(win, lose, text) { const l = listed(lose, text); if (!touched(l)) return undefined; const copy = win.rows.get(l.id); return copy && holds(copy.vv, l.vv) ? undefined : l; }
function pull(to, from, rule, answer) {
  const newer = !holds(to.knows, from.knows), older = !holds(from.knows, to.knows);
  const text = [...new Set([...to.list, ...from.list].map((l) => l.text))]; const says = (pc) => pc.list.map((l) => `${l.text} ${l.maker}`).join();
  let asked = newer && older && says(to) !== says(from);
  const clash = text.filter((t) => { const [a, b] = [listed(to, t), listed(from, t)]; if (!touched(a) || !touched(b) || a.id === b.id || a.state === b.state) return false; return rule.conflict === "always" || (unseen(to, from, t) && unseen(from, to, t)); });
  const need = asked || clash.some((t) => unseen(to, from, t) && unseen(from, to, t));
  if (rule.conflict && clash.length) asked = true;
  const fileWins = asked ? answer === "file" : newer; const [win, lose] = fileWins ? [from, to] : [to, from]; let lost = false;
  const list = win.list.map((place) => {
    const own = listed(win, place.text), other = listed(lose, place.text); let row = own;
    if (other && other.id !== own.id) {
      const late = unseen(win, lose, place.text);
      // The rule: the winner's own row, but for a state it had not seen, which stands unless the answer covers it.
      if (rule.order === "seen") row = late && !(asked && touched(own)) ? late : own;
      if (rule.order === "touched") row = touched(other) ? other : own;
      if (rule.order === "review") row = [own, other].sort((a, b) => touched(b) - touched(a) || byId(a, b))[0];
      // Truth: a state the winner had not seen stands, unless a question was put; an answer takes the chosen side's state.
      if (late && late.state !== row.state && !asked) lost = true;
      if (asked && touched(own) && row.state !== own.state) lost = true;
      if (!late && row.state !== own.state) lost = true;
    } else if (other) { row = holds(own.vv, other.vv) ? own : other; if (!holds(own.vv, other.vv) && !holds(other.vv, own.vv) && own.state !== other.state) row = own; }
    return { ...place, id: row.id };
  });
  const rows = new Map(); for (const t of new Set([...to.rows.values(), ...from.rows.values()].map((r) => r.text))) for (const r of held(to, from, t)) rows.set(r.id, { ...r, vv: new Set([...r.vv, ...(to.rows.get(r.id)?.vv ?? []), ...(from.rows.get(r.id)?.vv ?? [])]) });
  to.rows = rows; to.list = list; to.knows = union(to.knows, from.knows); if (asked) to.knows.add(`q${(clock += 1)}`);
  // A question nobody needs is a fault too.
  return { lost: lost || (asked && !need) };
}
const N = 30000, bad = Object.fromEntries(Object.keys(RULES).map((k) => [k, 0]));
for (let i = 0; i < N; i += 1) {
  const start = seed;
  for (const [name, rule] of Object.entries(RULES)) {
    seed = start; const id = fresh(), one = () => ({ id, text: "v", state: "-", vv: new Set(["m"]) });
    const pcs = [0, 1].map(() => ({ rows: new Map([[id, one()]]), list: [{ id, text: "v", maker: "agent" }], knows: new Set(["s"]) })); let wrong = false;
    const put = (pc, text, maker) => { const old = pc.list.find((l) => l.text === text)?.id ?? fresh(); if (!pc.rows.has(old)) pc.rows.set(old, { id: old, text, state: "-", vv: new Set([`m${(clock += 1)}`]) }); pc.list = [{ id: old, text, maker }]; pc.knows = new Set([...pc.knows, `e${(clock += 1)}`]); };
    for (let s = 0, n = 6 + rnd(9); s < n; s += 1) { const at = rnd(2), pc = pcs[at], what = rnd(5);
      if (what < 2) put(pc, ["v", "w"][rnd(2)], ["agent", "user"][rnd(2)]);
      else if (what < 4) { const l = pc.list[0], r = pc.rows.get(l.id); pc.rows.set(l.id, { ...r, state: ["yes", "no"][rnd(2)], vv: new Set([...r.vv, `t${(clock += 1)}`]) }); }
      else if (pull(pc, pcs[1 - at], rule, rnd(2) ? "file" : "local").lost) wrong = true; }
    for (const [to, from] of [[0, 1], [1, 0], [0, 1], [1, 0]]) if (pull(pcs[to], pcs[from], rule, "file").lost) wrong = true;
    const [a, b] = pcs.map((pc) => pc.list.map((l) => `${l.id} ${l.maker} ${pc.rows.get(l.id).state}`).join()); if (a !== b) wrong = true;
    if (wrong) bad[name] += 1;
  }
  rnd(11);
}
console.log(`隨機 ${N}`); console.log(`遺失 ${bad.規則}`); for (const [k, n] of Object.entries(bad)) if (k !== "規則") console.log(`${k} ${n > 0 ? "紅" : "綠"}`); console.error(bad);
