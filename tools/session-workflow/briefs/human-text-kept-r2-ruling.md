# 人改過的字：紅隊後的裁定（#747）

規則模型：models/text-items.mjs
例外：無
受審 33927aece，紅隊測試在 claude/rt-human-text-kept 的 9eecdffb6351b2fdce6f96c83e227f80ba5c0a27（H 0、M 5、L 2）。請併進來，`it.fails` 修好後改成一般測試。

## 1. 文字是誰的：逐項判定（一次解掉 M2、M4、L1，取代整欄一個標記）
標題、摘要、驗證算一項，清單每一項算一項。`d(x)` 是該項摘要的前 8 碼。
```
mark'(f) = { d(x) : x ∈ new(f) ∧ ( x ∈ old(f) ? d(x) ∈ mark(f) : 寫入者是 Agent ) }   每一種寫入都算：Agent、人、匯入
told(f)  ⟺ 寫入者是 Agent ∧ ∃ x ∈ old(f)∖new(f)：d(x) ∉ mark(f)
```
- 只在摘要「附加」時例外：new 含有 old 的全文，不算少了東西；標記是 Agent 的才繼續是 Agent 的。
- 模型：2 萬段隨機歷史漏說 0、多說 0；現在的整欄標記漏說 1,665、多說 5,957；「人寫入時不動標記」「Agent 送回的都算它的」「匯入不動標記」都會漏說。
- 儲存仍在 request_fingerprint 那格：每欄把 8 碼接成一串，最寬 20 項 × 5 節約 800 字。舊格式沒有發行過，不用相容。隱藏私密內容時照舊清掉。
- **知識條目用同一條式子**，但不另存標記，由稽核歷史推：x 最近一次「從沒有變成有」的那一列，寫入者不是 Agent 就要說。從最新往回讀，逐項找到就停（L2 一起解；1,000 列也只讀到需要的地方）。清單欄位逐項，標題與正文整段算一項。

## 2. 重送的回條（M1）：由紀錄算，不另存第一次的結果
不變式：`中間沒有別的寫入 ⟹ 回條(重送) = 回條(第一次)`。
- 換掉的欄位：`told(f) ⟺ 這次請求沒有改變 f ∧ 有一則由 Agent 寫下、記著 f 舊字的歷史 e，e 的時間 = 這筆紀錄最後一次寫入的時間`。驗證看它自己的歷史表，知識看稽核最後一列。中間有別的寫入時就不說。
- 使用者加的下一步還開著（held）：直接看現況，`不在清單 ∧ 待處理 ∧ 人要的（或整理審查中）`，不看這次有沒有寫。
- 有 key 和沒 key 的寫入走同一段。finalize 與作廢已經對，不動。

## 3. 指的路要走得通（M3）
同一筆工作拿掉過、人又重新開啟的項目，`work_resolve_outstanding_items` 照裁定不可再關。回條那一句改成兩種都講：使用者加的，可以標成不再需要；你關過、使用者又打開的，留給使用者決定。不放寬關閉的規則；紅隊那條測試改成驗這句話。

## 4. 三條失敗的既有測試（M5）
- outstanding-items「derives closedBy」：照新行為改期望值（人重新開啟的保持待處理）。
- decision-left-import「is said again as nothing said」：**採用新行為**。離開清單的決定保留原列，放回來就是同一筆，和「一直留在清單上」答案相同；期間多了待辦就答分不出來（紅隊 decision-back.test.ts 已驗）。提交說明與 CHANGELOG 補一句。
- unseen-mistakes：補上寫入者 web。

## 5. 紅隊沒查的三件
- 匯入知識頁選「本機」時，標題用本機、段落卻是檔案較新的版本：在基準與這版各重現一次，回報是不是本來就這樣，先不改。
- 途中終止後重啟、同一台兩個程序同時寫：各補一條，標記與歷史同在一個交易裡。

## 交回
新提交單獨推；修前紅、修後綠的表；紅隊隨機 5,250 段與交換 1,200 段重跑為 0（不再放行 M4）；標記那格的寬度；然後兩個 Node 的整套只在最後提交跑一次。任務書版本寫這份檔案所在的提交。

## 模型
```js
// Who put each item of a text field there (#747). A text is one item; a list has many.
//   mark'(f) = { d(x) : x in new and ( x in old ? d(x) in mark : the writer is an Agent ) }     for every local write
//   told(f)  <=> the writer is an Agent and some x in old\new has d(x) not in mark
// Oracle: origin(x) = the writer of the latest arrival of x in the field. An import writes the field and leaves the marks.
let seed = 1; const rnd = (n) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
const WORDS = ["a", "b", "c", "d", "e"];
const RULES = {
  now: (m, o, n, w) => new Set(n.filter((x) => (o.includes(x) ? m.has(x) : w === "agent"))),
  keepsOnPerson: (m, o, n, w) => (w === "agent" ? RULES.now(m, o, n, w) : m), // M2: a person's write leaves the marks
  wholeField: (m, o, n, w) => (w !== "agent" ? m : o.every((x) => m.has(x)) || !o.some((x) => n.includes(x)) ? new Set(n) : m), // as built: M4, L1
  agentTakesAll: (m, o, n, w) => (w === "agent" ? new Set(n) : RULES.now(m, o, n, w)), // sending an item back makes it the Agent's
};
// `imports`: "move" = an import of a changed field moves the marks by the same formula; "leave" = it does not touch them.
function judge(rule, writers, segments, imports = "move") {
  const out = { missed: 0, extra: 0 };
  for (let s = 1; s <= segments; s++) {
    seed = s * 104729; let field = [], origin = new Map(), mark = new Set();
    for (let i = 0; i < 12; i++) {
      const w = writers[rnd(writers.length)], next = WORDS.filter(() => rnd(2) === 0);
      const lost = field.filter((x) => !next.includes(x));
      const truth = w === "agent" && lost.some((x) => origin.get(x) !== "agent");
      const told = rule === "wholeField" ? w === "agent" && lost.length > 0 && !field.every((x) => mark.has(x)) : w === "agent" && lost.some((x) => !mark.has(x));
      if (truth && !told) out.missed++; if (told && !truth) out.extra++;
      if (w !== "import" || imports === "move") mark = RULES[rule](mark, field, next, w);
      origin = new Map(next.map((x) => [x, field.includes(x) ? origin.get(x) : w])); field = next;
    }
  }
  return out;
}
const all = ["agent", "web", "import"], N = 20000; let bad = 0;
const good = judge("now", all, N);
console.log(`隨機 ${N}`); console.log(`遺失 ${good.missed}`); console.log(`多說 ${good.extra}`); if (good.missed || good.extra) bad = 1;
const verdict = (v) => (v.missed || v.extra ? "紅" : "綠"), say = (v) => `（漏說 ${v.missed}、多說 ${v.extra}）`;
const base = judge("wholeField", all, N, "leave"); console.log(`基準 整欄一個標記 ${verdict(base)}`, ); console.log(say(base));
for (const [name, r, im] of [["人寫入時不動標記", "keepsOnPerson", "move"], ["Agent 送回的都算它的", "agentTakesAll", "move"], ["匯入不動標記", "now", "leave"]]) {
  const v = judge(r, all, N, im); console.log(`錯版 ${name} ${verdict(v)}`); console.log(say(v)); }
process.exit(bad);
```
