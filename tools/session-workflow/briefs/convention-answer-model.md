# 慣例標記的模型（Node 直接跑）

```js
// 專案慣例標記被拿掉之後，誰可以把它放回來。撤回紀錄 w = {by, reason}。
//   答案(w) = 人的回答（人取消、人封存）｜存疑（有回報說不成立）｜連帶結果（其餘）
//   寫下撤回 <=> 有標記 ∨（已有撤回紀錄 ∧ 這次是人封存或存疑 ∧ 紀錄還不是人的回答）
//   匯入可收 <=> 沒有標記 ∧（沒有撤回紀錄 ∨ 答案(w) = 連帶結果），另要內文相同、有效、目前不需複查
//   人恢復使用時放回 <=> 原因是封存或被取代 ∧ 答案(w) = 連帶結果 ∧ 內文和當時相同 ∧ 目前不需複查
// 真值另外記，不看 w：no = 這台的人最後說不要；doubt = 曾標過之後被回報不成立，人還沒重標；
//   stand = 人標過而仍站得住的那份內文（取消、人封存、存疑就沒有；Agent 封存與被取代不影響）；moved = 之後換過內文，
//   換回同一份時放回或不放回都算對（人標的就是那份內文）。
// 遺失 = 沒人說不要的標記沒回來；或人說不要、存疑、沒看過的內文被標上。
let s = 20261231; const rnd = (n) => ((s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0), Math.floor((s / 2 ** 32) * n));
const answer = (w) => (w.by === "user" ? "person" : w.reason === "needs_review" ? "doubt" : "consequence");
const rule = { answer, again: true, text: true, back: ["archived", "superseded"] };
const versions = {
  "基準 只收沒紀錄的，人恢復不放回": { ...rule, answer: (w) => (w.by === "user" ? "person" : "doubt"), back: [] },
  "錯版 存疑也放行": { ...rule, answer: (w) => (w.by === "user" ? "person" : "consequence") },
  "錯版 人封存也放行": { ...rule, answer: (w) => (w.reason === "archived" ? "consequence" : answer(w)) },
  "錯版 只放行系統的，漏掉 Agent 封存": { ...rule, answer: (w) => (w.by === "agent" ? "doubt" : answer(w)) },
  "錯版 沒標記時不記下": { ...rule, again: false },
  "錯版 不看內文": { ...rule, text: false },
  "錯版 恢復時漏掉被取代的": { ...rule, back: ["archived"] } };
const mk = () => ({ text: 0, active: true, review: false, mark: null, w: null, no: false, doubt: false, stand: null, moved: false });
function withdraw(r, by, reason, v) { const had = r.mark !== null || r.w !== null;
  if (r.mark !== null) { r.w = { by, reason, text: r.mark }; r.mark = null; }
  else if (v.again && r.w && v.answer(r.w) !== "person" && ((by === "user" && reason === "archived") || reason === "needs_review")) r.w = { by, reason, text: r.w.text };
  return had; }
function edit(r, text) { if (r.text !== text) r.moved = true; r.text = text; }
function step(m, op, i, j, t, v) { const r = m[i];
  if (op === 0 && r.active && !r.review && r.mark === null) { r.mark = r.text; r.w = null; r.no = r.doubt = false; r.stand = r.text; r.moved = false; }
  if (op === 1 && r.mark !== null) { withdraw(r, "user", "unmarked", v); r.no = true; r.stand = null; }
  if (op === 2 && r.active) { if (withdraw(r, "user", "archived", v)) { r.no = true; r.stand = null; } r.active = false; }
  if (op === 3 && r.active) { withdraw(r, "agent", "archived", v); r.active = false; }
  if (op === 4 && r.active) { withdraw(r, "system", "superseded", v); r.active = false; }
  if (op === 5) { if (withdraw(r, "system", "needs_review", v)) { r.doubt = true; r.stand = null; } r.review = true; }
  if (op === 6) r.review = false;
  if (op === 7) { if (r.mark !== null) withdraw(r, "agent", "agent_edit", v); edit(r, t); }
  if (op === 8 && !r.active) { r.active = true;
    if (r.w && v.back.includes(r.w.reason) && v.answer(r.w) === "consequence" && !r.review && (!v.text || r.w.text === r.text)) { r.mark = r.text; r.w = null; }
    const stands = r.stand === r.text && !r.review; if (r.mark !== null ? !stands : stands && !r.moved) return true; }
  if (op === 9) { const f = m[j]; const newer = rnd(2) === 1;
    if (newer && (f.text !== r.text || f.active !== r.active)) {
      if (r.mark !== null && f.text !== r.text) { if (f.mark === f.text) { r.mark = f.text; r.stand = f.text; } else withdraw(r, "system", "import_changed", v); }
      edit(r, f.text); if (!f.active && r.active && r.mark !== null) withdraw(r, "system", "archived", v); r.active = f.active; }
    const may = f.mark !== null && r.active && !r.review && f.text === r.text, before = r.mark !== null;
    if (!before && f.mark !== null && r.active && !r.review && (!v.text || f.text === r.text) && (!r.w || v.answer(r.w) === "consequence")) { r.mark = r.text; r.w = null; }
    if (!before && (r.mark !== null) !== (may && !r.no && !r.doubt)) return true;
    if (!before && r.mark !== null) { r.stand = r.text; r.moved = false; } }
  return r.mark !== null && (r.stand !== r.text || !r.active); }
function run(seed, v) { s = seed; const m = [mk(), mk()]; for (let k = 0; k < 26; k++) { const i = rnd(2); if (step(m, rnd(10), i, 1 - i, k + 1, v)) return true; } return false; }
const N = 40000; let lost = 0; const bad = {};
for (let i = 1; i <= N; i++) { if (run(i * 7919, rule)) lost++; for (const [k, v] of Object.entries(versions)) if (run(i * 7919, v)) bad[k] = (bad[k] ?? 0) + 1; }
console.log(`隨機 ${N}\n遺失 ${lost}`); for (const k of Object.keys(versions)) console.log(`${k} ${bad[k] ? "紅" : "綠"}`);
process.exit(lost ? 1 : 0);
```
