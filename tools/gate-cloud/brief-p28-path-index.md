# 任務：召回的檔案路徑比對改成每個不同路徑只判一次（#659，P2-8 8.3，雲端）

輪次：p28-path-index 第 1 輪｜產品改動：有

不變式範圍：單點（只改 search_paths 的路徑比對怎麼找到候選列；比對規則、計分、答案不變）

共用狀態：無（只換讀取的找法與一個索引；投影框架與寫入不變）

基準：fa06c42e581a0d450e2b005762accfffce2521d6
分支：claude/p28-path-index（從 origin/claude/exit-search-r9 的上述提交開）。
欄位讀者：不改回應欄位；引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改寫入點，都不影響。

## 背景與根因
召回（`work_recall`、`work_get_context` 帶 `paths`）用 `packages/storage/src/search-repository.ts` 的 `scorePaths` 比對檔案路徑。它對**每一條**查詢路徑整表掃一次 `search_paths`，成本是「查詢條數 × 全部歷史列數」：合成 100,000 筆 Session、20 條路徑約 1.81 億步、約 11 秒。規模量測的召回案例沒有帶路徑，所以一直沒抓到。

比對結果只由路徑文字決定，所以同一條路徑判一次就夠。實驗（`git show origin/claude/p28-tails-need:docs/experiments/p28-tails-need/README.md`，做法 e）：索引改成以 `path` 開頭，先走不同的路徑、再讀符合的列；同條件 81 萬步、約 0.24 秒，4,000 次隨機比對答案全部相同。段尾表不做（整庫多 33%，好處要不同路徑超過約 55,000 條才看得出來）。

## 規格
```
D(T)        = search_paths 裡（限定的 doc_type 內）不同的 path，沿新索引跳著走（遞迴 CTE，每步一次 seek）
候選(q)     = { p ∈ D : 現在的 match 條件(p, q) }           條件同今天：basename 相等 ∨ instr(lower(p), lower(q || '/')) > 0
列(q)       = 沿新索引讀 path ∈ 候選(q) 的列，套今天的 scope（專案、類型、期間、追蹤中、Knowledge 狀態）
計分        = 今天的 pathMatchStrength、namesBefore、weight，一個字都不改
步數        ≤ c₁·|D| + c₂·P·|D| 的純 JS 或 SQL 比對 + c₃·M；不得再出現 P × N（N = 總列數、M = 符合的列數）
```
- 不同路徑只走一次，P 條查詢共用；比對放在哪一邊（SQL 或 JS）以量測決定，只能有一份規則。
- 保留 4,096 位元組的列上限與 `search.pathRowBytes` 的回報：同樣的資料要得到同樣的 `overBound` 與 completeness。說明不同路徑走一次之後，這個數字怎麼算才和今天一致；如果不可能一致就停下回報。
- 只查 Knowledge 時（寬鬆搜尋，最多 5 條）改成共用一次掃描，不走全部路徑。
- 索引寫在 migration 77 的搜尋段（還沒發行）與 `database-schema.ts`。`idx_search_paths_basename` 先留著：另一位實作者正在移走 `hotspotHints`；`weightedKnowledgeRows` 若能用新索引、答案相同且不變慢就一起改，讓主會話之後能刪掉舊索引。
- 規模基準補一個「帶 20 條路徑的召回」案例（S、M、L），既有案例不動。它的上限要由式子推出來，不要抄量到的數字；登記檔需要新增就只新增這一個案例，並在報告列出。

### 必測（每項後面是抓它的錯版）
- 舊寫法留在測試裡當真值：隨機資料（含同檔名很多、資料夾規則、專案名稱開頭、行號、連續斜線、大小寫、NFD、寬 Session、作廢、多個專案、Knowledge）2,000 次查詢，命中、分數、順序、matchedPaths 全部相同 ← 漏掉資料夾規則；多撈列。
- 超過 4,096 位元組的路徑：completeness 與今天相同 ← 拿掉上限。
- 索引落後、重建中：照既有三態。
- 步數：N 由 1,000 到 20,000、不同路徑數固定時，路徑比對的步數只隨 M 變；P 由 1 到 20 時不成倍數 ← 每條查詢重走一次。
- `only 檔名` 且命中很多列時不得比今天慢超過 1.5 倍；若超過，附數字與原因。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`；搜尋、召回、脈絡、migration、索引計畫、投影相關的 storage 測試；apps/server、apps/mcp 測試各一次。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work`、scale `--tier=S,M --check`、equivalence `--check --tier=W,S,M` 各一次：列「基準 → 新」，不改既有登記值。
- 新測試在 Node 24 也要能跑（步數用 `it.skipIf(!vmStepsAvailable())`）。每個錯版實際改壞變紅。
- 一個提交，訊息寫 `#659`、式子與成本、「不得單獨發行」。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：第二階段對照：
- 投影 = 從事實重建：已覆蓋（session-paths、search-projection、projector 測試）
- 讀者狀態與試追：已覆蓋（projector-read-gate 測試）
- 本任務的主題：缺（本批）
設計紅隊：S/redesign/rt-p28-design-disposition.md（設計結論：H 0 M 0）；實驗報告 S/redesign/cloud/rep-p28-tails-need.md；S/redesign/ruling-p28-search.md、S/redesign/ruling-p2-path-tails.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；工作記錄查詢 S/wi-q/s-p28.out。
前例：S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；測試與量測腳本用 `timeout` 包起來，結束後確認沒有留下行程。
- **開工第一步**：本檔提到的欄位、函式、檔案逐一在基準上核對（`git grep` 或實際 prepare）；不符的先列成表，依現況修正後再做。只有會改變結論的才停下回報。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔。只推 `claude/p28-path-index`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 路徑比對 回報」：起訖 SHA；一句結論；總表；實際輸出；要主會話裁定的（每項附建議）；## 四問；## 同類；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`）；## 未查。
