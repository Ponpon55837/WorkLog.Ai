# 任務：從檔案熱點查閱計入它的全部工作紀錄（#637、#659，P2-6 c4，雲端）

輪次：p26-members 第 1 輪｜產品改動：有

不變式範圍：全部（任何寫入順序、投影狀態與翻頁時機下：回報完整 ⟹ 逐頁接起來 = 期間內計入該熱點的 Session，不重不漏；不可讀 ⟹ 不執行任何讀投影的敘述）

共用狀態：無（讀者只讀；試追與狀態用已完成的共用件）
欄位讀者：新增一個回應型別，沒有既有讀者；`Hotspot`、`HotspotResult` 的既有欄位不變。用 `git grep -nE "getHotspots|HotspotResult|HotspotList|recentSessions|SELECT \*" -- packages apps tests` 確認。

基準：4fe4da6a0633ca92b1add6edec40b4788691e6bc
分支：claude/p26-members（從 origin/claude/backend-redesign-1.8 的上述提交開）。
**同時進行中**：搜尋索引投影在另一個分支改 search-repository.ts、projector/search.ts、migration 77、`/api/search`。你不要動這些檔案。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務只讀，不改寫入點，都不影響。

## 背景
圖譜的「熱點」列出最常被修改的檔案，每列顯示 Session 數與最近 5 筆。使用者想看計入這個數字的**全部** Session，今天只能開最近 5 筆（#637「從檔案熱點查閱計入該熱點的全部工作紀錄」）。
`session_paths`（一列 = 一筆有效 Session 的一個路徑拼法）由投影維護。熱點讀者已在 `packages/storage/src/hotspot-repository.ts`，讀者共用件在 `projector/read-gate.ts`。

## 根因
預覽的查詢（`addNewest`）本來就沿 `idx_session_paths_narrow` 由新到舊取前 5 列。缺的只是同一句加上「上一頁最後一列之後」的條件。所以不需要新索引、新表或另一種算法。

## 規格
```
計入(P, k, [a, b))  = { r ∈ idx_session_paths_narrow : key_hash = h48(P, k) ∧ COUNTED ∧ project_id = P ∧ path_key = k ∧ a ≤ completed_at < b }
一頁(c, n)          = 計入上 (completed_at, session_walk_seq) < c，ORDER BY 兩欄 DESC，LIMIT n + 1；多出的一列只決定有沒有下一頁
游標                = 最後「讀到」的列的 (completed_at, session_walk_seq)，綁 { projectId, k, a, b }；綁定不符 ⟹ 既有的無效游標錯誤
                      下一頁的條件由掃描位置決定，不由列出的筆數決定：核對時剔除的列也往前走
事實核對            = 頁內 Session 一句取回（存在 ∧ 未作廢 ∧ project_id 相符），不符的不列；與預覽同一段程式，抽成一支
入口固定形狀        = 試追（交易外）→ runReadTransaction（狀態 → 全部讀取）
readable = false    ⟹ 空頁、該 completeness、帶原游標（第一頁沒有游標）；不執行任何讀投影表的敘述
步數                ≤ c·(n + 1)，與檔案的 Session 總數無關
```
- **首版只做檔案熱點**（#637 原文）。目錄熱點不提供這個入口；不要為目錄加任何程式。
- 不回總數：總數就是熱點列上已顯示的 `sessionCount`。
- 期間 [a, b) 是**絕對時刻**，第一頁決定、之後由游標帶著，「近 90 天」翻頁中不會滑動。用熱點回應對應的同一期間（看 `HotspotResult` 已經回什麼；網頁用查熱點時送出的同一組 from、to、timeZone，走同一支期間換算）。
- 路徑參數收畫面上顯示的拼法，伺服器用投影同一支函式算出 `path_key`；同一檔案兩種大小寫拼法進到同一個清單。
- REST：`GET /api/insights/hotspots/sessions`，參數 projectId（必填）、path（必填）、from、to、timeZone、cursor、limit（預設與上限照既有分頁慣例）。回應 `{ outcome, items: HotspotSession[], completeness }`，續頁用 `completeness.nextCursor`，照既有「partial 帶 nextCursor」的合約；專案不存在或已停止追蹤照熱點既有的回法。MCP 不加工具。
- 網頁：檔案熱點每列（`HotspotList.vue`）保留最近 5 筆，加「查看這個熱點的工作紀錄」。畫面形式照 `worklog-ui` 的明細規則選既有元件（側邊面板），顯示檔案、專案、期間與熱點列上的總數，按需載入下一頁，每筆可開啟 Session。只在開啟後才讀第一頁。狀態提示用熱點已有的那個小元件（整理中、更新中、版本較新、有略過），pending 的重取規則相同。鍵盤可操作、關閉後焦點回到按鈕。文案繁中、英文都要。

### 入口對照表
| 入口 | 讀什麼 | 不可讀時 |
|---|---|---|
| REST `/api/insights/hotspots/sessions`（新） | `idx_session_paths_narrow`、sessions 主鍵 | 空頁加 pending，帶原游標 |
| 網頁熱點列的面板（新） | 上一列 | 「整理中」 |
| REST `/api/insights/hotspots` 的預覽 | 不變（共用核對那段） | 不變 |
| bench 與等值 | 同產品入口 | 量測前先追平 |

## 交付（每個提交自己能建置、過型別、相關測試全綠）
1. storage、core、schema、REST：讀者、型別、路由、測試；`docs/rest-api.md` 對應段落；bench 新增一個案例（工作帳本與規模案例的登記檔不要改，報告附數字）。
2. 網頁：面板、store、文案、元件測試；熱點 e2e 加一條（開面板、載入下一頁、開啟一筆 Session）；使用者文件提到熱點的地方補一句；`docs/1.8.0-notes` 若存在就照格式加一條。

### 必測（每項後面是抓它的錯版）
- #637 的示範資料：同專案 7 筆近期加 1 筆 125 天前，另一專案同路徑、修改 21 檔的一筆：近 90 天 7 筆、全部期間 8 筆，和熱點列的數字相同 ← 不加 COUNTED；漏掉專案條件。
- 六筆同刻、頁大小 2：接起來不重不漏，前五 = 預覽 ← 游標只比 completed_at。
- 期間兩端前後 1 毫秒；翻頁途中時間前進，期間不變 ← 每頁重算 a、b。
- 翻頁途中作廢一筆未讀、一筆已讀，投影停在落後：不列作廢的、不漏其他、回應 pending ← 用列出的最後一筆當游標；整頁被剔除時停止續頁。
- 四種不可讀狀態各一：沒有執行讀投影的敘述、帶原游標 ← 不帶游標。
- 兩種大小寫拼法、改名（`role = 'rename'` 的舊端不計入） ← 路徑直接當 key。
- 游標換專案、換路徑、換期間都被拒 ← 不綁其中一項。
- 步數：同一檔案 1,000 與 20,000 筆 Session，第一頁與中段一頁差距在常數內 ← 用 OFFSET。
- 隨機歷史（產品寫入入口、投影隨機停在五種狀態、期間與頁大小隨機）對直接從 sessions 算的真值，五千步內、十秒內。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 通過；新測試；熱點與 insights 相關 storage 測試；apps/server、apps/web、apps/mcp 測試各一次；`packages/core` 覆蓋率 100%；熱點 e2e（`--trace off`）一次。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work` 與 `TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check` 各一次：既有案例的數字必須不變。
- 新測試要能在 Node 24 跑（步數用 `it.skipIf(!vmStepsAvailable())`），也要能在 Windows 跑（只差大小寫的路徑用 SQL 寫入，不走 finalize；固定埠不可用）。直接開正在使用的資料庫要設 `timeout`。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 提交訊息說明式子與成本，寫 `#637`、`#659` 與「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
設計紅隊：S/redesign/rt-p26-design-disposition.md（設計結論：H 0 M 0）。
依據：S/redesign/ruling-p26-readers.md、S/redesign/advice-p26-readers.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p26q.out、S/wi-q/s-p637.out。
第二階段對照：
- 投影 = 從事實重建：已覆蓋（session-paths 測試）
- 讀者狀態與試追：已覆蓋（projector-read-gate 測試、熱點測試）
- 熱點預覽的順序與核對：已覆蓋（hotspots 測試）
- 成員清單的續頁：缺（本批）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/p26-members`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 熱點成員清單 回報」：起訖 SHA；做了什麼；公開介面全文；新 bench 案例的數字；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
