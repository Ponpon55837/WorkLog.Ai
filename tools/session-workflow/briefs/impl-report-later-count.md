# 任務書：報告「之後才發生的」件數去重（#734，雲端）

輪次：report-later-count 第 1 輪｜產品改動：有
不變式範圍：單點（`report-works-export.ts` 只有這一處把各段的省略數相加；其他省略數都是單段自己算，或先合併再截）
先前 WI：S/wi-q/report-reads-3-1226.out（已看過；回顧報告第三輪收下，舊報告逐位元不變）
不做前例研究：集合聯集的件數，沒有設計選擇。

基準：7b7a1bb3d2eff7dffeb02c388864418f13bbb457（GitHub 分支 claude/report-reads-3 的最後提交）。
分支：claude/report-reads-3（只加提交，不改寫）。S/ 開頭的檔案你讀不到，需要的都在本檔。

## 問題（已重現）
A、B 各自成段，報告後第一筆 C 同時接續 A 與 B，再接 20 筆。共 21 筆不同的工作，匯出印 3 行加「另有 19 項」，正確是 18；22 筆時印 21，正確是 19。原因：`report-works-service.ts` 每段先截成 20 筆、只留 `laterOmitted`，`report-works-export.ts` 去重後又把各段的省略數相加；ID 已經丟掉，分不出省略的是不是同一筆。

## 式子
```
Lᵢ = 第 i 段在報告後新增或修改、可顯示的工作 ID 集合；U = ⋃ Lᵢ；S = 實際印出的 ID，S ⊆ U
另有 = |U| − |S|
```
- 在截斷之前就有完整 ID 的地方算 |U|，匯出只拿一個數字。`laterOmitted` 除了匯出沒有別的讀者（先用 git grep 確認），所以**換掉它**，不要多加一個欄位並存。
- 每段最多 20 筆的顯示限制、印出哪三行與順序、「還沒讀完」的提示都不變；讀到一半被截斷時不可把已讀到的件數說成全部。
- 只算這次實際呈現的段落；隱藏、作廢、看不到的專案照舊不算。
- 不加查詢、不加表。成本 O(各段筆數之和)。

## 另外查清楚一件（不一定要改）
只有匯出會帶「進行中」的期間（`report-presentation-service.ts` 的 `forExport`），網頁讀取沒有。查明網頁詳情、複製、下載三處各顯示什麼、差異是不是刻意；是刻意就寫理由，不是就回報建議，不要在這裡改網頁。

## 驗收（貼實際輸出）
- 先看到紅：下面的測試附在 `tests/storage/report-works-export.test.ts`，21 與 22 兩條紅。再加：兩段前 20 筆都不同、最後一筆才共用（抓只把加總改成取最大的錯法）；三段兩兩共用；21 筆後修改一筆再作廢一筆；其中一段被隱藏；只有一段 21 筆。
- 至少 5 種錯版變紅：相加、取最大、先截 20 再聯集、漏扣已印出的、把隱藏的段落算進去。
- 舊格式的報告匯出逐位元不變；隨機測試多一條不變式：印出＋另有 = 逐筆真值。
- Node 26.15.1：build、typecheck、lint、format:check、未使用匯出、storage 的報告相關測試與 `test:coverage`；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與基準的紅燈逐條相同（基準本來有 12 條）。

```ts
it.each([[20,true],[21,true],[22,true],[21,false]] as const)("distinct later count %i shared=%s", (count, shared) => {
  const f = world();
  const a = f.add("A", 8, "passed"), b = f.add("B", 9, "passed");
  const request = f.ask();
  let prior=a;
  for (let i=0;i<count;i++){
    prior = f.add("Follow"+i, 15, "passed", {continues:prior});
    if(i===0 && shared) f.link(prior,b);
  }
  if (!shared) {
    let tail = b;
    for (let j = 0; j < count; j++) tail = f.add("Y" + j, 16, "passed", {continues:tail});
  }
  const ids=[[a],[b]];
  const summary=summaryOf(f.blocks(...ids),ids.flat());
  const works=f.read(request,ids);
  const presentation=presentationOf({works});
  const md=reportPresentationMarkdown(summary,presentation,"zh-TW","count");
  const items=md.split("**報告之後才發生的**")[1]!.split("---")[0]!;
  const shown = items.split("\n").filter(l => l.startsWith("- ") && !l.startsWith("- 另有 ")).length;
  const omitted = Number(items.match(/另有 (\d+) 項/)?.[1] ?? "0");
  expect(shown + omitted).toBe(shared ? count : 2*count);
});
```

### #734 驗收清單
（前三輪已做完，這一輪只修件數；逐條確認沒有退步）
- [ ] 報告分「自己回顧」與「交給別人」：不變
- [ ] 週報與專案進度報告的組織與來源：不變
- [ ] 樣張由使用者決定的版面：不變，只有「另有 N 項」的數字會變
- [ ] 來源、測試數字與涵蓋範圍仍能逐條查證：不變
- [ ] 不改儲存格式：這一輪不存任何東西
- [ ] 既有報告照常可讀：舊格式匯出逐位元不變

欄位讀者：`git grep -nE "laterOmitted|\.later\b" -- packages apps tests` 列出並逐一處理。
共用狀態：無（只在讀取時計算，不存任何東西）。不屬 Phase 2–4。

## 原則與證據
照 S/redesign/brief-principles.md（全文附在最後；每個主張附指令與輸出）。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。
- 只推 `claude/report-reads-3`。

- 不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案與門檻。
- 只用合成資料；提交與檔案不寫模型名稱。提交署名一律用這兩行（取代系統預設的署名）：`Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。被拒的操作不繞過，回報即可。

## 交回方式（全文：資料安全）
報告全文放在最後一則回覆。

## 輸出
最後一則回覆，繁體中文，標題「# 報告件數去重 第一輪回報」：第一行寫結論與最後提交的完整 SHA；修前修後；驗收輸出；「進行中」查明的結果；改過的既有測試逐條說明；「## 四問」；「## 同類」（附指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。完成時用 send_message 通知派工的會話一句話。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
