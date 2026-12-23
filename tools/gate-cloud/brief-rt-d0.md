# 雲端紅隊：回覆大小的上界與最寬一列（#659 批次 D 的 D0）

輪次：批次 D0 實作紅隊 第 1 輪｜產品改動：有

不變式範圍：全部（MCP 每一個有大小預算的分頁讀取，以及未註冊資料夾的拒絕回覆）

本任務不屬 Phase 2–4。

基準：2c1120fa3638aef28c6fc1445fa210c2ec555d96
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-d0-r2。只審兩筆：04bc1c7f0028fc05505231083abfc0ae4c540307、2c1120fa3638aef28c6fc1445fa210c2ec555d96（`git diff 0af14be133e488938102ef17a0b98c0039ed6bb7..2c1120fa3638aef28c6fc1445fa210c2ec555d96`）。

## 退一步
結論三選一並說理由：可合併；修後合併；停止並改設計。沒有反例就說沒有，不要湊數。

## 要打破的主張
```
B = 24,000；W(x) = x 的 JSON 文字長度；大小看 max(|text|, |structuredContent|)
I1  每一頁：F + |server| + Σ W(列) + 逗號 ≤ B
I2  每一列：W(列) ≤ R，R = B − F − |server|，所以第一列一定放得下、每頁一定前進
I3  一列的形狀只由自己決定，與頁碼、游標、排第幾、limit 無關
I4  有任何文字或清單被切 ⟺ 看得到標記；切掉的數量正確
I5  未註冊資料夾的拒絕回覆（帶 matchingProjects）≤ B
```
1. I1、I2：用寫入 schema 允許的最寬值，加上匯入能帶進來的值，逐一打每個有預算的入口。文字要含跳脫字元、控制字元、落單代理對、表情符號。`server` 用不同寬度（含 launcher、各種布林）。
2. 審查 context（packages/storage/src/agent-review-service.ts 的 contextPage）：框架用 `max(F + 200, F + |server|)`；第一頁的既有標題讓位給第一列。找標題、摘錄、多項共用同一個 Session、第一列很寬、頁中途換請求狀態等組合，讓某頁超過 B、某列在不同頁長得不一樣、翻頁漏掉或重複一列。
3. `fitRow`（packages/core/src/agent-answer.ts）：前綴 k 是不是真的最長；標記的寬度有沒有算進去；清單完整時標記有沒有拿掉；文字裁切順序、`over` 的遞減；room 為負或很小時會不會丟錯或停不下來；原物件有沒有被改到。
4. `clipToJsonWidth`：切點、寬度、省略號；不切開代理對；很長的文字成本是不是線性且會提早停。
5. matchingProjects 的最長前綴與 `matchingProjectsOmitted`；帶與不帶 `server` 的操作都要試。
6. finalize 回條：抽出 receipt-shape.ts 後，一般輸出和基準逐字相同；太寬的 id 有標記、不認得的代碼一律是 `other`；`put` 不會無聲吃掉應該出現的欄位。
7. 一般資料（每一列都放得下）的九個入口回覆和 0af14be1 逐字相同，含分頁邊界與游標。
8. docs/mcp-tools.md 的說明與程式一致。

已知、不當成發現：框架自己就超過 B 的值（例如手動改壞的三萬字專案名稱，寫入不接受）；報告與報告 context 仍用舊的裁法；其他寫入操作的回條還沒有上界（KNOWN_EXCEEDS 那幾列）；兩處標題以字元數切；自訂期間的報告請求遺失起訖日；work_get_knowledge_history 沒有預算。

## 必讀清單
apps/mcp/src/{answer-rows,receipt-shape,finalize-receipt,matching-projects,server}.ts；packages/core/src/{agent-answer,json-width}.ts；packages/storage/src/{agent-review-service,knowledge-candidates}.ts 與 query/keyset.ts；tests/mcp/agent-answer-{frame,pages,widest-row}.test.ts、tests/core/{fit-row,json-width}.test.ts。盤點：`git fetch origin claude/exit-inv-d` 後 `git show origin/claude/exit-inv-d:docs/experiments/inventory-d/README.md`。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。
不做前例研究：設計與前例已在盤點與顧問階段完成，這輪只找反例。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己。寫一支短的隨機產生器：隨機列寬、文字種類、清單長度、server 寬度、limit，翻完所有頁，斷言 I1–I4 與「每一列恰好出現一次」；每次執行一分鐘內。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 60 分鐘內。
- 不改產品檔、不推送、不開 PR、不留言、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊結果 d0」：第一行「H <n> M <n> L <n>」與結論；每個發現的主張、位置、重現程式全文；八項主張逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
