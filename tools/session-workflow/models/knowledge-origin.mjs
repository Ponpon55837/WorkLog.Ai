// Whose is an item x of a Knowledge field, once two computers' histories are one (#747, red team M1).
//   told <=> the writer is an Agent and some x it takes away is not proven an Agent's
//   proven(x) <=> the row that created the item is there, some row adds x (x in after\before), and every row that adds x is
//   an Agent's                                                                    -- no order is read, no clock, no number
// Truth: per computer, origin(x) = who put x there last; at an import the later side wins and x is a person's if either
// side's x is. A row: t (clock of its computer, may be off), seq (max+1 of its computer, kept by the import), id.
let s = 20270101; const rnd = (n) => ((s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0), Math.floor((s / 2 ** 32) * n));
const W = ["a", "b", "c"], adds = (r, x) => r.after.includes(x) && !r.before.includes(x);
const walk = (cmp) => (rows, x) => [...rows].sort(cmp).find((r) => adds(r, x))?.w === "agent";
const RULES = {
  now: (rows, x) => rows.some((r) => r.created) && RULES.noStart(rows, x),
  noStart: (rows, x) => { const a = rows.filter((r) => adds(r, x)); return a.length > 0 && a.every((r) => r.w === "agent"); },
  sequence: walk((p, q) => q.seq - p.seq || q.id - p.id), time: walk((p, q) => q.t - p.t || q.seq - p.seq || q.id - p.id),
  noRow: (rows, x) => rows.filter((r) => adds(r, x)).every((r) => r.w === "agent"),
  someAgent: (rows, x) => rows.some((r) => adds(r, x) && r.w === "agent") };
const N = 40000; const bad = {}, extra = {}; let writes = 0, last = null, order = 0;
for (let i = 0; i < N; i++) {
  let id = 0; const mk = () => ({ v: [], o: new Map(), rows: [], ver: 0, off: rnd(3) - 1 }); const c = [mk(), mk()];
  // The item is made once and on both: by either writer, by a version that did not say who, or with its first rows gone.
  const how = rnd(8), maker = how < 3 ? "agent" : how < 6 ? "web" : undefined;
  for (const k of c) { k.v = ["a"]; k.o = new Map([["a", maker ?? "old"]]); if (how < 7) k.rows = [{ id: -1, t: 0, seq: 1, w: maker, before: [], after: ["a"], created: true }]; }
  for (let t = 1; t <= 10; t++) {
    const k = c[rnd(2)], other = c[1 - c.indexOf(k)];
    if (rnd(4) === 0) { // import of the other side's file
      const ids = new Set(k.rows.map((r) => r.id)); k.rows = [...k.rows, ...other.rows.filter((r) => !ids.has(r.id))];
      const win = other.ver > k.ver ? other : k; const o = new Map(win.v.map((x) => [x, [k, other].map((q) => q.o.get(x)).find((w) => w && w !== "agent") ?? "agent"]));
      k.v = [...win.v]; k.o = o; k.ver = win.ver; continue; }
    const w = ["agent", "web"][rnd(2)], next = W.filter(() => rnd(2)); if (String(next) === String(k.v)) continue;
    const lost = k.v.filter((x) => !next.includes(x)); writes++;
    if (w === "agent") { const truth = lost.some((x) => k.o.get(x) !== "agent");
      for (const [n, f] of Object.entries(RULES)) { const told = lost.some((x) => !f(k.rows, x)); if (truth && !told) bad[n] = (bad[n] ?? 0) + 1; if (told && !truth) extra[n] = (extra[n] ?? 0) + 1; }
      const mixed = [...k.rows].sort(() => rnd(3) - 1); if (lost.some((x) => RULES.now(mixed, x) !== RULES.now(k.rows, x))) order++; }
    const seq = Math.max(0, ...k.rows.map((r) => r.seq)) + 1; k.rows = [...k.rows, { id: id++, t: t + k.off, seq, w, before: k.v, after: next }];
    k.o = new Map(next.map((x) => [x, k.v.includes(x) ? k.o.get(x) : w])); k.v = next; k.ver = t + k.off; } }
console.log(`隨機 ${N}\n遺失 ${bad.now ?? 0}`); console.log(`基準 只看序號 ${bad.sequence ? "紅" : "綠"}`);
for (const [n, l] of [["time", "先看時間再看序號"], ["noStart", "不管歷史缺了開頭"], ["noRow", "歷史沒提到就當 Agent 的"], ["someAgent", "有一列是 Agent 就算"]]) console.log(`錯版 ${l} ${bad[n] ? "紅" : "綠"}`);
console.log("漏說", JSON.stringify(bad), "多說", JSON.stringify(extra), "寫入", writes, "換順序答案不同", order); process.exit(bad.now || order ? 1 : 0);
