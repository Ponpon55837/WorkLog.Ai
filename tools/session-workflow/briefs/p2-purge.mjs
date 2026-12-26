// Exhaustive model: purge of deleted rows' terms from a contentless-delete FTS5 index in short transactions.
//   owed: 0..2 in the database. A deletion sets 2 in its own transaction; a finished round takes 1 off; no tombstone => 0.
//   A round drops the entries of the rows deleted before it began (measured: bench/fts-merge-2.mjs). An ordinary write may have begun one.
const D = 3, L = 2;
const init = { com: 0, res: 0, owed: 0, round: -1, left: 0, file: 0, pc: [0, 0, 0], reported: 0, backup: 0, edits: 1 };
// com/res/file/reported/backup are bit sets of deletions; round = bit set covered by the round in progress, -1 none
// pc: 0 idle, 1 purging, 2 vacuum, 3 done, 4 crashed. `edits`: ordinary writes left that begin a merge.
function next(s, v) {
  const out = [], put = (n, c) => out.push([n, { ...s, pc: [...s.pc], ...c }]);
  const slice = () => {
    let { round, left, res, owed, file } = s;
    if (round < 0) { round = s.res; left = L; }
    left -= 1;
    if (left > 0) return { round, left };
    file |= res & round; res &= ~round; owed = Math.max(0, owed - 1);
    if (res === 0) owed = 0;
    return { round: -1, left: 0, res, owed, file };
  };
  for (let i = 0; i < D; i++) {
    const pc = (x) => { const p = [...s.pc]; p[i] = x; return p; };
    if (s.pc[i] === 0) put(`delete${i}`, { com: s.com | 1 << i, res: s.res | 1 << i, owed: v === "late" ? s.owed : v === "boolean" ? 1 : 2, pc: pc(1) });
    if (s.pc[i] === 1) { if (v === "late" && !s.owed && s.res) put(`mark${i}`, { owed: 2 }); else if (s.owed) put(`slice${i}`, slice()); else put(`purged${i}`, { pc: pc(2) }); if (v === "vacuumFirst") put(`skip${i}`, { pc: pc(2) }); }
    if (s.pc[i] === 2) put(`vacuum${i}`, { file: 0, pc: pc(3), reported: s.reported | 1 << i });
    if (s.pc[i] === 1 || s.pc[i] === 2) put(`crash${i}`, { pc: pc(4) });
  }
  if (s.owed) put("sweep", slice());
  if (s.edits && s.round < 0) put("automerge", { edits: 0, round: s.res, left: L });
  if (!s.owed || v === "backupAnytime") put("backup", { backup: s.backup | (s.res & s.com) });
  return out;
}
// `file` = old pages with the terms; a VACUUM drops them, but writes the live table with what `res` still holds.
const bad = (s) => {
  for (let i = 0; i < D; i++) if (s.reported >> i & 1 && s.res >> i & 1) return "reported, terms left";
  if (s.res && !s.owed) return "terms left, nothing owed";
  if (s.backup) return "terms in a backup";
};
function run(v) {
  const seen = new Set([JSON.stringify(init)]); let q = [init];
  while (q.length) { const nq = [];
    for (const s of q) for (const [, n] of next(s, v)) { const k = JSON.stringify(n); if (seen.has(k)) continue; seen.add(k); const b = bad(n); if (b) return { b, states: seen.size }; nq.push(n); }
    q = nq; }
  // Progress: from every state the sweep alone ends with nothing owed and no terms left.
  for (const k of seen) { let s = JSON.parse(k), n = 0; while (s.owed && n++ < 20) s = next(s, v).find(([m]) => m === "sweep")[1]; if (s.owed || s.res) return { b: "sweep does not finish", states: seen.size }; }
  return { states: seen.size };
}
const ok = run(""); console.log(`窮舉結果：反例 ${ok.b ? 1 : 0}｜狀態 ${ok.states}${ok.b ? " " + ok.b : ""}`);
let red = 0; for (const [v, name] of [["boolean", "只記有或沒有"], ["late", "刪除提交後才記"], ["vacuumFirst", "收尾沒完就回報"], ["backupAnytime", "收尾沒完就備份"]]) { const r = run(v); if (r.b) red++; console.log(`${name}：${r.b ? "紅" : "綠"}（${r.states} 狀態）${r.b ?? ""}`); }
console.log(`錯版：紅 ${red}`);
