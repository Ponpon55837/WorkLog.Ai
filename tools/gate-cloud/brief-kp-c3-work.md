# 查原因：知識頁 c3 的工作量與答案為什麼變

輪次：知識頁 c3 工作量歸因 第 1 輪｜產品改動：無（只查原因，不改程式）
不做前例研究：這是同一個儲存庫三個提交之間的量測對照。
不屬 Phase 2–4。
資源：可跑測試：要在雲端建置三個提交並跑工作量基準。

## 背景
- 儲存庫 https://github.com/Ponpon55837/WorkLog.Ai，三個提交：起點 a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6、c4 9a3c3a1e1b0ca90b6d635fa553c48ed44069295f、c3 9314d6b07887aeeb83526eba0146b8aa9480b7f3（分支 claude/exit-kp；起點在 claude/exit-a5-r3）。c4 是 c3 的父提交。
- 每個提交各用一個 git worktree，Node 26.15.1（nodejs.org 下載，用 SHASUMS256 核對），`pnpm install --offline` 不行就 `--frozen-lockfile`，建置並行數用 1。
- 基準：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check --emit=<檔>`（加 `--emit` 前先讀檔頭說明）。不要用 `--update-baseline`。

## 要回答（每題附證據：語句、列數、欄位差異）
1. 三個提交的完整對照表：每個有變的案例在起點、c4、c3 各是多少，差額歸給哪個提交。
2. `getContext with knowledge backlog`（冷、熱）為什麼多 2,503 列、304,606 位元組：是哪條語句、讀了哪些欄位、什麼條件觸發（懷疑 `readReadableSessions` 經 `mayReturn` 為真）。觸發的那一頁，W（`review_basis_json`）與 N 各是什麼，差在哪個集合？是測試資料的正常情況，還是同一份內容也會每次都觸發？
3. 上面這個讀取在標記或儲存之後會不會停？寫小腳本：讓它觸發，標記到最新，再讀一次 context，看還有沒有整個專案的讀取。用 1,000 與 5,000 筆 Session 各量一次列數。
4. `getSessionDetail (200 architecture nodes)`、兩個 `getSessionDetailForAgent`、三個 `getSessionProjection` 與四個 `finalizeSession`／`MCP guarded finalize` 的答案為什麼變：把 c4 與 c3 的原始答案 JSON 逐欄比對，列出不同的路徑與兩邊的值。分清楚是產品行為變了，還是種子資料的識別碼、時間或修訂號位移造成。若是位移，指出多或少了哪一次呼叫（隨機識別碼、時鐘、修訂號）。
5. `getKnowledgePageContext` 三案：語句數 15→22、21→32、18→26 各是哪些新語句，每條列數多少，哪些語句是同一次呼叫中重複執行相同文字與參數的。
6. 七筆 vmSteps 變少（`getContext`、`metadata follow-up counts`、`previewMetadataBackfill` 等，各約少 5,000–9,300 步）：是哪條語句變少，資料有沒有少讀到該讀的列。

## 原則與證據
- 原則來源：S/redesign/brief-principles.md（從根因看、同類一起找、能用公式就用公式、不為過關動測試）。
- 只用儲存庫的合成資料。不改產品程式、測試或基準；可在提交以外的暫存檔加量測程式。不推送、不開 PR、不留言。
- 每個結論標「實測」或「推論」，附可重跑的指令。查不出就寫查不出，不要猜。
- 同一時間只跑一個基準，避免互相干擾；60 分鐘內交回。

## 輸出
最後一則回覆放完整報告，標題 `# 知識頁 c3 工作量歸因`，依六題作答，另有「## 主張分級」（實測／讀碼／推論）與「## 反例嘗試」（怎麼試著推翻自己的歸因），最後列「需要改程式的地方」與「只需登記的地方」兩張清單。
