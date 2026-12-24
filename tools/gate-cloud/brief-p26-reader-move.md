# 任務：第二階段讀取端開工前的兩個小搬移（行為不變，雲端）

輪次：p26-reader-move 第 1 輪｜產品改動：有

不變式範圍：單點（只搬程式，SQL 文字與答案逐位元組不變）

共用狀態：無（純讀取程式的搬移，不新增寫入、快取或模組狀態）
欄位讀者：不增減欄位讀取，不新增 SELECT *；核對 `git grep -nE "SELECT \*" -- packages/storage/src/graph-builder.ts packages/storage/src/graph-path-search.ts packages/storage/src/query`，搬移前後數目相同。

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
分支：claude/p26-reader-move。

不做前例研究：理由是沒有設計決定，只有搬移；範圍已由盤點與顧問定案。

## 根因
第二階段要把「檔案」與「關聯」的讀取各換到新的投影，兩件事可以由兩條線同時做。現在卻撞在一起：`graph-builder.ts` 的 `walkSession` 同一個函式裡既組檔案節點、又讀關聯；`CHANGED_FILES_ARRAY_SQL` 在兩個檔各有一份；`session_links` 的讀取散在多個服務。先讓每種讀取各有一個擁有者，之後換投影時只改一個檔。

## 要做（剛好兩個產品提交，順序固定）
**提交 1：圖的檔案讀取模組**
- 在 `packages/storage/src/query/` 開一個模組，擁有：`CHANGED_FILES_ARRAY_SQL` 唯一一份、圖取得 Session 檔案清單的讀取、「組檔案節點與邊」（含檔案節點代號）、圖總數裡檔案的計數。
- `graph-builder.ts` 的 `walkSession` 只呼叫它，不再自己解析檔案或組檔案節點代號；`graph-path-search.ts` 的檔案那一半也用它。
**提交 2：關聯讀取的唯一入口**
- `packages/storage/src/query/link-candidates.ts` 成為產品讀取 `session_links` 的唯一入口：補「兩筆 Session 有沒有活關聯」（`related-work-service.ts:83` 用）與活關聯計數（圖總數用），`session-record-service.ts:530` 的讀取也經過它。
- 不搬：寫入端自己的讀回（`session-record-service.ts:463`）、匯入（`knowledge-page-import.ts`）、刪除服務、`schema-migrations.ts`。每一處不搬的理由寫一行在報告。
- 加一個原始碼掃描測試：`packages/storage/src` 裡讀 `session_links` 的檔案清單 = 固定清單，多一個就紅。先看有沒有現成的掃描測試可以加一條，有就不要另開檔案。
兩條線之後要用的服務依賴，在提交 2 一次接好（`store.ts` 的建構參數），但不要加還沒人用的參數或匯出。

## 不變條件（每個提交都要成立）
- 送進 SQLite 的每一句 SQL 逐位元組不變，順序與次數不變。共用部分以匯出的 SQL 片段組合，不改寫法。驗法：寫一支不提交的腳本，在搬移前後各錄一次圖、路徑、相關工作、關聯頁的全部 SQL 與回應，比對完全相同，輸出貼進報告。
- `scripts/path-search-mutants.mjs` 要求比對的原始碼文字剛好出現一次；同一個提交更新它，並實跑證明錯版仍全部變紅。
- ESLint 例外名單、knip 或未使用匯出基準裡的檔名跟著走；不放寬任何門檻。
- 不改 `packages/storage/bench/work-baseline.json` 與任何凍結檔。數字變了就代表行為變了，停下回報。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/advice-p2-reader-scope-disposition.md、S/redesign/advice-p2-reader-scope.md 第 7 節、S/redesign/research-p2-reader-map.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；工作記錄查詢 S/wi-q/s-p2map.out。
第二階段對照：
- 圖總數與檔案邊：已覆蓋（tests/storage 的 graph 相關測試）
- 路徑搜尋預算：已覆蓋（graph-path.test.ts「reads at most maxEdges candidates at a hub of 5,000 live neighbours, and no more as the hub grows」）
- 關聯讀取只有一個入口：缺，本任務補

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-feedback`，`git switch -c claude/p26-reader-move 30d3c955d59b61ec116296dbfa428c51a5af3133`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、整套 tests/storage、tests/mcp 與 tests/server 中的圖與關聯測試、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`、`node packages/storage/bench/scale.bench.mjs --tier=S,M --check`。
- 測試斷言不改；若既有測試引用被搬走的符號，只改匯入路徑，逐一列出。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p26-reader-move；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 2.5 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 讀取端小搬移結果」：起始與結束 SHA；每個提交搬了什麼、淨增減行數；SQL 與回應逐位元組比對的輸出；錯版與掃描測試變紅的證據；不搬的位置與理由；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，沒有就寫本任務不做與理由）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
