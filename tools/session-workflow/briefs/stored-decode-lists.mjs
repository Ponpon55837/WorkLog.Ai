// The lists a work summary decides (open items; decisions alike), when its cell may be unreadable: every state of two
// sides with up to three items, and every write, import and upgrade over them. Exhaustive, no randomness.
//   leaves(i) ⇒ the list that decided is readable ∧ i ∉ list      closes(i) ⇒ also the list before the write was readable
//   positions of the rows on a list are distinct                 the rows on the list = the cell, where it is readable
const IDS = [0, 1, 2], SUBSETS = Array.from({ length: 8 }, (_, m) => IDS.filter((i) => (m >> i) & 1));
const sides = [];
for (const ok of [true, false]) for (const on of SUBSETS) for (const off of SUBSETS) if (!on.some((i) => off.includes(i))) for (const clash of ok ? [false] : [false, true])
  sides.push({ ok, rows: [...on.map((id, k) => ({ id, pos: clash ? 0 : k, on: true, open: true })), ...off.map((id) => ({ id, pos: 9, on: false, open: true }))] });
const onList = (s) => s.rows.filter((r) => r.on).sort((a, b) => a.pos - b.pos || a.id - b.id).map((r) => r.id);
const cell = (s) => (s.ok ? onList(s) : undefined);
const place = (rows, list) => rows.map((r) => ({ ...r, on: list.includes(r.id), pos: list.includes(r.id) ? list.indexOf(r.id) : 9 }));
const RIGHT = {
  partial: (h) => (h.ok ? h : { ...h, refused: true }),
  full: (h, sent) => ({ ok: true, rows: place([...h.rows, ...sent.filter((i) => !h.rows.some((r) => r.id === i)).map((id) => ({ id, open: true }))], sent)
    .map((r) => (!sent.includes(r.id) && h.ok && h.rows.find((x) => x.id === r.id)?.on ? { ...r, open: false } : r)) }),
  merged: (h, f, pick) => { const [w, l] = pick === "file" ? [f, h] : [h, f]; const from = w.ok || !l.ok ? w : l; return { from, list: onList(from) }; },
  upgrade: (h) => ({ ...h, rows: place(h.rows, onList(h)) }),
};
const WRONG = {
  "讀不懂當空清單（匯入、升級）": { merged: (h, f, p) => { const w = p === "file" ? f : h; return { from: w, list: cell(w) ?? [] }; }, upgrade: (h) => ({ ...h, rows: place(h.rows, cell(h) ?? []) }) },
  "只改一段也照寫": { partial: (h) => ({ ok: true, rows: h.ok ? h.rows : h.rows.map((r) => ({ ...r, on: false, open: false })) }) },
  "修好那一格時照樣關掉沒列到的": { full: (h, sent) => ({ ok: true, rows: RIGHT.full(h, sent).rows.map((r) => (sent.includes(r.id) ? r : { ...r, open: false })) }) },
  "讀不懂就不重排位置": { upgrade: (h) => (h.ok ? RIGHT.upgrade(h) : h) },
  "清單跟著整列選的那一邊": { merged: (h, f, p) => ({ from: RIGHT.merged(h, f, p).from, list: onList(p === "file" ? f : h) }) },
};
function run(over) {
  const R = { ...RIGHT, ...over }; let states = 0, bad = 0;
  const count = (holds) => { states += 1; if (!holds) bad += 1; };
  const lost = (before, after) => before.rows.filter((r) => { const a = after.rows.find((x) => x.id === r.id); return !a || (r.open && !a.open) || (r.on && !a.on); });
  const distinct = (s) => new Set(s.rows.filter((r) => r.on).map((r) => r.pos)).size === s.rows.filter((r) => r.on).length;
  for (const h of sides) {
    const p = R.partial(h); count(lost(h, p).length === 0 || h.ok);
    const u = R.upgrade(h); count(distinct(u) && lost(h, u).length === 0);
    for (const sent of SUBSETS) {
      const s = R.full(h, sent);
      count(distinct(s) && String(onList(s)) === String(sent) && h.rows.every((r) => { const a = s.rows.find((x) => x.id === r.id); return a && (a.open || (h.ok && r.on && !sent.includes(r.id))); }));
    }
    for (const f of sides) for (const pick of ["file", "local"]) {
      const { from, list } = R.merged(h, f, pick);
      const ids = [...new Set([...h.rows, ...f.rows].map((r) => r.id))];
      // An item off the list although the side the cell came from had it on: it left, and only a readable list may do that.
      const left = ids.filter((i) => from.rows.some((r) => r.id === i && r.on) && !list.includes(i));
      const agrees = !from.ok || String(list) === String(cell(from));
      const bothUnread = !h.ok && !f.ok && ids.some((i) => onList(from).includes(i) && !list.includes(i));
      count(left.length === 0 && agrees && !bothUnread && new Set(list).size === list.length);
    }
  }
  return { states, bad };
}
const right = run({});
console.log(`窮舉結果：反例 ${right.bad}｜狀態 ${right.states}`);
let red = 0;
for (const [name, over] of Object.entries(WRONG)) { const { bad } = run(over); red += Number(bad > 0); console.log(`錯版 ${name}：${bad > 0 ? "紅" : "沒抓到"} ${bad}`); }
console.log(`錯版：紅 ${red}`);
process.exit(right.bad === 0 && red === Object.keys(WRONG).length ? 0 : 1);
