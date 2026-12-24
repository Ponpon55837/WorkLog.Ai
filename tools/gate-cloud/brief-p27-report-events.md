# 任務：報告的來源證據搜尋找得到同一 Session 後面的事件（#638、#659，雲端）

輪次：p27-report-events 第 1 輪｜產品改動：有

不變式範圍：單點（報告的來源證據由事件挑選的那一條規則）

共用狀態：無（只讀事實表，不改任何存下的狀態）
欄位讀者：`ReportEvidence` 欄位不變，搜尋時 `kind = "event"` 的筆數會變多。用 `git grep -nE "getSourceReportEvidence|buildSourceReportEvidence|filterReportEvidence|reportSources|ReportEvidence\b|SELECT \*" -- packages apps tests` 逐一核對（REST、網頁、匯出、MCP 報告來源頁）。

**同時進行中**：另有實作者改熱點、搜尋投影、作廢前預覽。你不要動 hotspot-repository.ts、search-repository.ts、作廢確認框。

基準：4fe4da6a0633ca92b1add6edec40b4788691e6bc
分支：claude/p27-report-events（從 origin/claude/backend-redesign-1.8 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務只讀，不改寫入點，都不影響。

## 背景與根因
報告的「來源證據」每筆 Session 先挑**第一個**符合類型的事件，之後才用關鍵字比對（`packages/storage/src/report-source-evidence.ts` 的 `primaryEvent`、`filterReportEvidence`）。所以同一筆 Session 後面才記的驗證事件，用關鍵字找不到（#638「讓報告來源證據搜尋找到同一 Session 後續的驗證事件」）。根因是「先抽樣、後過濾」的順序。

## 規格
```
合格(s)      = s 的事件中 type ∈ { verification, note, closing } 者，依現在的讀取順序
事件證據(s, q) = q 為空     ⟹ 合格(s) 的第一個（今天的精簡預覽，不變）
               q 不為空   ⟹ { e ∈ 合格(s) : 符合(e, q) }，順序不變；符合 = 現在 filterReportEvidence 的同一個比對
其他種類的證據、期間、專案、作廢、分頁單位（一筆 Session）都不變
```
- 比對只能有一份：不要在 SQL 再寫一套大小寫或包含規則。Session 標題或專案名稱本身就符合 q 時，今天每一種證據都算符合；事件這一種此時**只回第一個**（和沒有關鍵字時一樣），避免一筆 Session 把全部事件倒出來。把這條寫成式子裡的一個條件並加測試。
- 先查清楚今天讀了哪些事件：若事件已全部讀進來，就只改挑選；若讀取時就只取第一個，改成有關鍵字才讀全部，並給步數與位元組（1 筆 Session 1 個事件對 1,000 個事件）。單一 Session 的事件數沒有上限，回應要有界：沿用這個入口既有的內容預算或分頁機制；若沒有任何既有機制能用，停下回報，不要自己發明上限。
- 網頁：沒有關鍵字時，說明事件只顯示每筆 Session 的第一筆，輸入關鍵字會搜尋全部。匯出與畫面用同一組條件。繁中與英文。
- MCP 的報告來源頁若共用這支函式且沒有傳關鍵字，答案必須逐位元組不變。

### 必測（每項後面是抓它的錯版）
- #638 的例子：先 note「initial setup marker」、後 verification「canary matrix retry」，兩個關鍵字各找到自己那一筆，ID、類型、Session 正確 ← 先抽樣。
- 同一筆 Session 有三筆符合：全部回、順序不變；無命中回空；別的專案有同樣關鍵字不出現。
- 沒有關鍵字：與基準逐位元組相同（報告、匯出、MCP 來源頁）← 一律回全部。
- 標題符合 q 時事件只回第一筆 ← 倒出全部。
- 只選「事件」種類加關鍵字；分頁翻完的聯集 = 匯出的內容。
- 大量事件：回應大小有界，且說得出還有更多。


## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 通過；新測試與相關 storage 測試；apps/server、apps/web、apps/mcp 測試各一次（MCP 說明文字的閱讀預算 36,900 字不可放寬）；`packages/core` 覆蓋率 100%。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M` 各一次：**不改帳本與登記檔**，列「案例、欄位、基準 → 新」。既有案例的數字應該不變；有變就逐項說明。
- 新測試要能在 Node 24 跑（步數用 `it.skipIf(!vmStepsAvailable())`）與 Windows 跑（路徑比對用既有工具；測試直接開正在使用的資料庫要設 `timeout`；不用固定埠）；自己開的 store 要先 `buildProjections(store)`。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 提交訊息說明式子與成本，寫「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p28-search.md、S/redesign/advice-p28-search.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p28.out、S/wi-q/s-p638.out。
第二階段對照：
- 報告與知識頁的事實讀取：已覆蓋（report-presentation、knowledge-page 測試）
- 有關鍵字時的事件選取：缺（本批）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`（用到才讀）。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/p27-report-events`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 報告事件搜尋 回報」：起訖 SHA；做了什麼；介面改動全文；帳本與等價「基準 → 新」；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
