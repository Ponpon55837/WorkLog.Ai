# 雲端紅隊：寫入回條與兩個 context 的上界（#659 批次 D 的 D0 修正、D1–D3、D5、D6）

輪次：批次 D1–D6 實作紅隊 第 1 輪｜產品改動：有

不變式範圍：全部（MCP 每一個寫入操作的回條、每一個有大小預算的讀取）

本任務不屬 Phase 2–4。

基準：f8eae6c96add8e1a176e74f8c829a7fe96d787b2
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-d-stack。審 2c1120fa3638aef28c6fc1445fa210c2ec555d96 之後的 12 筆（`git diff 2c1120fa3638aef28c6fc1445fa210c2ec555d96..f8eae6c96add8e1a176e74f8c829a7fe96d787b2`）。這 12 筆由六條平行的線疊成，疊合本身也在審查範圍。

## 退一步
結論三選一並說理由：可合併；修後合併；停止並改設計。沒有反例就說沒有，不要湊數。

## 要打破的主張
```
B = 24,000；大小看 max(|text|, |structuredContent|)
R1  每一個寫入操作的每一種結果：|回條| ≤ 它宣告的上界 ≤ B（KNOWN_EXCEEDS 只剩 work_apply_metadata_backfill、work_import_handoffs）
R2  回條沒有默默少東西：省略的 id 有標記或計數；不認得的代碼是 other；被裁的文字有標記
R3  每一種拒絕與警告都看得到原因代碼，代碼在產生句子的那一處給，不從句子猜
R4  同一個請求重送得到同樣的結果代碼；回條的欄位不改變儲存層的行為與寫入內容
L1  清單列：每段文字共用一個寬度 L = max{ L : Σ min(wi, L) ≤ room }；列 ≤ B − F − |server|
L2  框架：預算 F = min(|最寬框架|, B/2)；送出時裁到 B − 這頁的列 − |server|；放得下就原樣送出
C1  候選 context：Session 依 min(需求, L) 分到字數；總和 ≤ B；每個來源恰好算一次（列出、未列出、已作廢）
C2  報告 context：每一頁 ≤ maxCharacters ≤ B；翻完每個合格來源恰好一次；沒被裁的頁只有 projection 和舊版不同
```
1. R1：用寫入 schema 允許的最寬值，加上匯入檔能帶進來的值（長 id、長冪等鍵、控制字元、落單代理對、表情符號），逐一打每個寫入操作的成功、重送、拒絕、衝突、略過。找沒有經過 `Receipt.put` 而直接放進回條的值。
2. R2、R3：對照 REST 或儲存層的完整結果，找回條看不出來、Agent 因此會做錯下一步的情況。特別是：批次操作用位置（0 起算）指出哪一筆、重複的 id、順序不同的重送、知識頁儲存的各種拒絕、同一個 key 的衝突原因。
3. R4：同一組輸入，改前改後資料庫內容逐列相同。
4. L1、L2：`fitRow`、`fitAnswer`、`cutTexts`、`widestCommonWidth`（packages/core/src/agent-answer.ts）。找裁到 id、時間、狀態、游標而沒有標記的情況；審查 context 的既有標題另計那段；room 很小或為負時停不停得下來。
5. C1：packages/storage/src/knowledge-candidates.ts。n = 0、1、10、12；作廢與太寬 id 混合；JSON 壞掉、某段不是陣列；server 狀態很寬；專案名稱很長。
6. C2：packages/storage/src/report-agent-view.ts。翻頁時有來源被作廢、證據很重、id 太寬；拒絕 view 與 maxHandoffCharacters 的說明是否讓 Agent 知道改用什麼。
7. 疊合：兩條線各自改到的同一處有沒有掉東西（server.ts 的 import 與描述、contracts.ts、receipt-shape.ts、docs/mcp-tools.md、兩份 Skill、CHANGELOG）。逐筆比對原分支（claude/exit-d1、-d2、-d3、-d5、-d6、-d0-r3）。
8. 文件、工具描述、Skill 與實際欄位一致；描述裡提到的每個欄位都存在。

已知、不當成發現：
- 工作量帳本有三個案例的答案雜湊改變（report Agent context budget、report Agent context later page、agentReview 500 pending decisions），等使用者核准後更新。
- work_apply_metadata_backfill、work_import_handoffs 還沒有上界（下一批）。
- 清理 context 的列帶匯入的超寬 id 仍可能超過 B；框架或列有數千段文字時裁完仍可能超過。
- 報告的 `work_get_report`（view=full）沒有上界；重疊候選的標題只在 context 或網頁看得到。
- 決策全被駁回又沒有成果的 Session，審查摘錄可能空白；`bounded` 用字元數切可能切開表情符號。

## 必讀清單
apps/mcp/src/{receipt-shape,receipt-blocks,session-update-receipt,item-receipt,knowledge-page-receipt,batch-receipt,request-receipt,answer-rows,server,contracts}.ts；packages/core/src/agent-answer.ts；packages/storage/src/{knowledge-candidates,report-agent-view,agent-review-service,coded-warnings,session-text-writes}.ts；tests/mcp/write-receipt-bounds/ 與同名測試、tests/mcp/agent-answer-*.test.ts、tests/core/{agent-answer,fit-answer,fit-row}.test.ts。盤點：`git fetch origin claude/exit-inv-d` 後 `git show origin/claude/exit-inv-d:docs/experiments/inventory-d/README.md`。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。
不做前例研究：設計與前例已在盤點與顧問階段完成，這輪只找反例。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己。寫一支短的隨機產生器：隨機輸入種類與寬度、隨機庫存狀態，對每個寫入操作斷言 R1、R2，對兩個 context 翻完所有頁斷言 C1、C2；每次執行一分鐘內。
- 工具數量固定、KNOWN_EXCEEDS 只減不增、既有測試的斷言沒有被放寬：請逐一核對這 12 筆動到的既有測試。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 75 分鐘內。
- 不改產品檔、不推送、不開 PR、不留言、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊結果 d-batch」：第一行「H <n> M <n> L <n>」與結論；每個發現的主張、位置、重現程式全文；八項逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
