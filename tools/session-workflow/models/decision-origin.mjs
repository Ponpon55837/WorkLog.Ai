// Who made a listed decision, after an import (#659, 12-30, found by the review of the joint). A Session says a list of
// (words, maker); a row of those words has an id and may hold a review. Two computers edit, review and import each other.
// Truth, kept apart from every rule: `says`, the list the last editor wrote, and `knows`, the edits each computer has seen.
let seed = 20301231; const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), Math.floor(seed / 65536) % n);
const WORDS = ["w", "x"], MAKERS = ["agent", "user"];
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
// Which row stands for some words, and where its maker comes from: the row itself, or the list of the side that won.
const RULES = {
  "基準 留編號小的列，決定者跟著列": { rank: (a, b) => b.review - a.review || byId(a, b), maker: "row" },
  "錯版 先看審核再看贏的一邊，決定者跟著列": { rank: (a, b) => b.review - a.review || b.won - a.won || byId(a, b), maker: "row" },
  "錯版 只看贏的一邊": { rank: (a, b) => b.won - a.won || byId(a, b), maker: "list" },
  "錯版 決定者跟輸的一邊": { rank: (a, b) => b.review - a.review || byId(a, b), maker: "loser" },
  規則: { rank: (a, b) => b.review - a.review || byId(a, b), maker: "list" },
};
const listOf = (pc) => pc.rows.map((r) => `${r.text} ${r.maker}`).join();
function pull(to, from, { rank, maker }, answer) {
  const newer = [...from.knows].some((e) => !to.knows.has(e)), older = [...to.knows].some((e) => !from.knows.has(e));
  const asked = newer && older && to.says.join() !== from.says.join(); const fileWins = asked ? answer === "file" : newer;
  const [win, lose] = fileWins ? [from, to] : [to, from];
  const rows = win.rows.map((place) => {
    const held = [...win.rows.filter((r) => r.text === place.text).map((r) => ({ ...r, won: 1 })), ...lose.rows.filter((r) => r.text === place.text).map((r) => ({ ...r, won: 0 }))];
    const one = new Map(); for (const r of held) one.set(r.id, one.has(r.id) ? { ...one.get(r.id), review: Math.max(one.get(r.id).review, r.review) } : r);
    const row = [...one.values()].sort(rank)[0]; const other = lose.rows.find((r) => r.text === place.text);
    return { id: row.id, text: place.text, review: row.review, maker: maker === "row" ? row.maker : maker === "list" ? place.maker : (other ?? place).maker };
  });
  const reviewed = new Set([...to.rows, ...from.rows].filter((r) => r.review && win.rows.some((w) => w.text === r.text)).map((r) => r.text));
  to.rows = rows; to.says = win.says; to.knows = new Set([...to.knows, ...from.knows]); if (asked) to.knows.add(`answer${(edits += 1)}`);
  // What is shown is what the winning list said, and a review of words that stay listed is still held.
  return to.rows.map((r) => `${r.text} ${r.maker}`).join() !== to.says.join() || [...reviewed].some((t) => !to.rows.some((r) => r.text === t && r.review));
}
let edits = 0; const fresh = () => String(rnd(1e9)).padStart(9, "0");
function edit(pc) {
  const texts = WORDS.filter(() => rnd(3)), list = (texts.length ? texts : ["w"]).map((text) => ({ text, maker: MAKERS[rnd(2)] }));
  // The row of words that stay keeps its id; words that come back have a row of their own.
  pc.rows = list.map(({ text, maker }) => { const old = pc.rows.find((r) => r.text === text); return { id: old?.id ?? fresh(), text, maker, review: old?.review ?? 0 }; });
  pc.says = pc.rows.map((r) => `${r.text} ${r.maker}`); pc.knows = new Set([...pc.knows, `e${(edits += 1)}`]);
}
const N = 30000, bad = Object.fromEntries(Object.keys(RULES).map((k) => [k, 0])); let apart = 0;
for (let i = 0; i < N; i += 1) {
  const start = seed;
  for (const [name, rule] of Object.entries(RULES)) {
    seed = start; const row = { id: fresh(), text: "w", maker: "agent", review: 0 }; const pcs = [0, 1].map(() => ({ rows: [{ ...row }], says: ["w agent"], knows: new Set(["e0"]) })); let wrong = false;
    for (let s = 0, n = 3 + rnd(5); s < n; s += 1) { const at = rnd(2), pc = pcs[at]; const what = rnd(4);
      if (what < 2) edit(pc); else if (what === 2) pc.rows[rnd(pc.rows.length)].review = 1; else if (pull(pc, pcs[1 - at], rule, rnd(2) ? "file" : "local")) wrong = true; }
    for (const [to, from] of [[0, 1], [1, 0], [0, 1]]) if (pull(pcs[to], pcs[from], rule, "file")) wrong = true;
    const [a, b] = pcs.map((pc) => JSON.stringify(pc.rows.map(({ id, text, maker, review }) => [id, text, maker, review])));
    if (a !== b) { wrong = true; if (name === "規則") apart += 1; }
    if (wrong) bad[name] += 1;
  }
  rnd(7);
}
console.log(`隨機 ${N}`); console.log(`遺失 ${bad.規則}`); console.log(`最後兩台不同 ${apart}`);
for (const [k, n] of Object.entries(bad)) if (k !== "規則") console.log(`${k} ${n > 0 ? "紅" : "綠"} `.trim() + "");
