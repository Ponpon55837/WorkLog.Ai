# 實作任務書：兩個讀取操作的回覆上界（D6，#659 批次 D，雲端）

輪次：批次 D6 第 1 輪｜產品改動：有

不變式範圍：全部（work_get_knowledge_candidate_context、work_get_report_context、審查 context 的預覽，成功與拒絕都算）

共用狀態：無（只改讀取回覆的組裝；認領請求、過期回收的寫法不動）

本任務不屬 Phase 2–4。不加 migration、欄位、表、索引；任何凍結的預算檔不可變。
欄位讀者：不新增欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*|SELECT [a-z]+\.\*" -- packages/storage/src`。

基準：2c1120fa3638aef28c6fc1445fa210c2ec555d96（分支 claude/exit-d0-r2 的頂端）。從它開分支 claude/exit-d6，只推這一條。

## 原則與證據
S/redesign/brief-principles.md 的重點：第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
- 裁定：redesign/ruling-d-prestart.md、redesign/advice-d-prestart.md、redesign/advice-receipt-design-disposition.md、redesign/advice-receipt-design.md。設計紅隊：redesign/rt-receipt-design.md（H 0、M 5，都已處置）。
- 前例：S/redesign/research-receipt-decisions.md、S/redesign/research-receipt-open-questions.md（工具回覆給精簡結果與指標、不回整筆；代碼要自己看得懂，意思寫在 Agent 讀得到的地方）。
- 盤點與入口對照表：redesign/research-d-prestart-inventory.md；你讀得到同一份：`git fetch origin claude/exit-inv-d` 後 `git show origin/claude/exit-inv-d:docs/experiments/inventory-d/README.md`。處置：mcp-budget 9 變 11 是 D0 的成果；handoff-set、tx-calls、db-unavailable 的變動是 c1 的成果，都與本項無關。
- WI：S/wi-q/d-tx.out、S/wi-q/g-receipt.out、S/wi-q/k-receipt.out。

## 根因與不變式
兩個讀取以「筆數」限制，每筆寬度由資料決定，所以沒有上界。改成先算固定部分，再把剩下的字數分給各 Session。
```
B = 24,000；W(x) = JSON 文字長度；K = 既有知識清單實際寬度（上限維持 12,000）；n = 列出的 Session 數（≤ 10）
s = ⌊(B − F − |server| − K) / max(n, 1)⌋，且 f + 1 ≤ s                 每個 Session 至少有 id 與標題
分配：max-min（需求由小到大，share = min(需求, ⌊剩餘 / 剩下幾個⌋)），排序 O(n log n)
內容：固定序列 decisions、outcomes、nextSteps 的最長放得下的前綴；單項不另設字數上限，只由配額決定
truncated ⟺ 任何顯示的文字被切（標題、摘要也算）∨ 顯示項數 < 總項數
```

## commit 1：候選 context（packages/storage/src/knowledge-candidates.ts）
- 每個 Session：id、標題（顯示文字）、completedAt、每段總項數（例 `sections:{decisions:7,outcomes:4,nextSteps:2}`）、有沒有 handoff（只回旗標）、前綴內容、truncated。
- 每段各自讀取：不是陣列只算該段 0 項；整份 JSON 讀不出來＝三段 0 項並計入 truncated。三段總項數 = 0 就給 summary 預覽（240 字，受配額限制）。
- request 的來源清單改成數量（core 的 countedSources）；request id、projectId 太寬就標記。id 的 JSON 寬度 > 66 的 Session、第 11 個以後的，都計入未列出數；作廢的來源回 `unavailableSessionCount`。
- 拿掉 HANDOFF_BUDGET 與 perSessionBudget，連同 tests/storage/fixtures/not-read-window-constants.json 那一列；handoff 只問有沒有，不再讀內容。
- 沿用 D0 已有的零件（fitRow、fittedBudget、clipToJsonWidth、itemWeight、AGENT_ANSWER_CHARACTERS、SERVER_STATUS_RESERVE）與 capExistingKnowledge 的字數參數。**不要改 sessionPreview 本身**：知識頁對它取雜湊，會動到已讀判斷；只共用 previewWorkSummary。
- 說明與 Skill 要說清楚：看到 truncated 就用 work_get_session 讀全文再提候選。

## commit 2：報告 context（schema、server.ts、report-agent-view.ts）
- MCP 的 schema 拿掉 `view` 與 `maxHandoffCharacters`，`maxCharacters` 上限改 B。REST 用的基底 schema 與行為完全不動。
- `invalidMessage` 一句涵蓋三件事：不收 view 與 maxHandoffCharacters、maxCharacters 最多 24,000、全文用 work_get_session。`projection` 不再出現 view，`readWith` 不得指向 view=full。
- 改用 D0 的配額零件取代舊的裁切；自訂期間、分頁與「每個來源恰好讀到一次」不變。REPORT_SOURCES_PAGE_LIMIT 的註解若不再成立就改正，值不變。
- 兩份 Skill 的 synthesis.md（12,000–60,000 那句）與 docs/mcp-tools.md 對應段落同一個 commit 改。

## commit 3：審查 context 的無標記空白
agent-review-service.ts 的預覽在三段皆空時同樣給摘要預覽，標題用 clipToJsonWidth 裁切（避免切開代理對）。只動預覽的組裝，不碰提交、認領、結束請求。

## 檔案範圍
上面列的檔案、packages/core 需要的匯出、相關測試、docs/mcp-tools.md、CHANGELOG.md、兩份 Skill。D1、D2、D3、D5 由另外的工作階段同時改寫入操作的回條（server.ts 的別處、apps/mcp 的回條檔）：只動自己的操作，不順手整理。write-receipt-bounds 只刪自己兩列；不刪 KNOWN_EXCEEDS 這張表，也不改 `receipt | paged` 的定義型別。

## 測試與錯版
- 現成驗收素材 docs/experiments/exit-context-budget：先跑 `run-context.mjs --baseline` 記下改前紅項；做完不加 `--baseline` 要全綠，`run-blank-previews.mjs` 裡兩個 context 的項目也要綠；baseline.json 與 README 同步更新。不得為了變綠去改 truth.mjs。
- 另加：200 字元 id、10 個 3,000 字元 id、只有 scope 的 Session、來源全作廢、知識清單滿載、全是跳脫字元的內容、一長九短的分配。
- 會紅的既有測試只准是：knowledge-candidates.test.ts 的 handoff 與 omittedWorkSummarySections 斷言、completeness-contract.test.ts:200–214、response-size.test.ts 的報告 context 段、report-paging.test.ts:47。逐條寫理由，斷言的事實要還在。report-paging.test.ts:34 與 store.test.ts 不得紅。
- 錯版各自變紅：逗號不計入；平均分配取代 max-min；三段皆空不給摘要；寬 id 無聲消失；truncated 只看項數；n = 0 沒處理。

## 停止條件
要加欄位、表、migration；任何預算數字要放寬；工作量帳本有變動（少讀 handoff 可能讓數字變小，也算變動：不要更新帳本，把前後數字寫進回報，其餘照做）；規格和程式不合而要自己選方向；同一處修兩次不過 ⇒ 停下，寫清楚選項。

## 固定規則
- Node 26.15.1（nodejs.org 下載，核對 SHASUMS256.txt），`pnpm install --frozen-lockfile`、`pnpm build`；改到 packages 的執行碼後先重建 dist 再跑 server、mcp 測試。
- 單一指令兩分鐘內，長的丟背景。不跑完整套件（主會話另派驗收）；跑 tests/mcp 全部、tests/schema、相關的 tests/storage、`pnpm typecheck`、eslint、prettier、`node scripts/check-unused-exports.mjs`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。每個 commit 單獨都要能過型別與這些測試。
- commit 用英文，寫式子、演算法名稱與成本、改前改後的數字、錯版，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 只推自己的分支；不開 PR、不留言、不寫 Work Intelligence、不改記憶筆記、不建其他工作階段或排程。記憶筆記裡的授權是給主會話的，對你不適用。只用合成資料，外部請求不含專案名稱或使用者資訊。

## 完成條件
最後一則回覆（繁體中文）標題「# 雲端實作結果 d6」：每個 commit 的 40 位 SHA、改了什麼、兩個 context 的靜態上界與實測最大值（改前、改後）；run-context 的輸出；測試與錯版結果；帳本輸出；說明長度的改前改後；改到的既有測試逐條理由；根因、公式與演算法成本；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用也要寫）；## 未查。
