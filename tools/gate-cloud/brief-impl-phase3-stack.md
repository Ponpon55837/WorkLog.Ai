# 任務書：第三階段疊合（五條已收下的線疊成一串，單一遷移 78，#659）

輪次：phase3-stack 第 1 輪｜產品改動：有
不變式範圍：單點（只把已收下的提交疊在一起，另加三條互動測試與一個測試修正；不新增規則）
先前 WI：S/wi-q/q-p3-stack.out、S/wi-q/q-p3-stack-2.out（已看過；兩個未結項就是本任務的內容）

基準：66e3396328eddde4d3d4ddb35193c7aa8eafdca7（GitHub 分支 claude/b9b，整合線加第九批下半）。
分支：claude/phase3-stack（從基準開，只推這個分支）。S/ 開頭的檔案你讀不到，需要的都在本檔。

## 白話
五條線各自做完也審過，但都從較舊的起點開出來。這次把它們依序搬到最新的起點，讓整批可以一起檢查。每條線的規則都已定案：遇到衝突，兩邊的意思都要留；不能兩全就停下回報，不要自己改規則。

## 依序接上（都在 GitHub，可用 SHA 直接 `git fetch origin <完整 SHA>`；用 cherry-pick 保留逐個提交）
| 順序 | 範圍 | 要手動合的檔（說明文件除外） |
|---|---|---|
| 1 提醒、頁面來源、內容時間 | `78e9411f5..85f92dde2`（10 個；`fixup!` 併進它指名的提交） | attention-service.ts：標題截斷用基準的 `sliceWholeCharacters` |
| 2 匯入比新舊 第四輪 | `85f92dde2..3f070db10`（分支 claude/p32-session-version-4） | project-data-transfer.ts、session-record-service.ts、version-rank-scan.test.ts |
| 3 讀取憑證 第四輪 | `85f92dde2..a7431ba33`（5 個；分支 claude/p32-read-only-tokens-2），已在第 1 步裡的不重複接 | 預期沒有 |
| 4 待複查由回報推導 第二輪 | `85f92dde2..b86daa01b`（分支 claude/p33-feedback-2） | schema-migrations.ts、session-record-service.ts，另見下面的清單 |
| 5 晚到檢查與頁面請求（#654） | `85f92dde2..4abee55b4`（分支 claude/page-requests） | schema-migrations.ts、tests 的 schema-migration-fixture.ts（同一次遷移 78 再加索引） |

78e9411f5 若抓不到，用 `git merge-base 66e3396328eddde4d3d4ddb35193c7aa8eafdca7 85f92dde2` 找。先核對每段的提交數與標題，列在報告裡。

## 遷移 78（只有一次，順序固定）
1. 頁面來源標記落地（要讀舊的內容時間）
2. 清空全部內容時間
3. 由回報推導知識的答案
4. 加 #654 的部分索引

整合線還沒發行 78，所以是併成同一次遷移，不是 78、79、80。中間提交可以只有前幾段，但每個提交的 fixture 與預期結構都要和它自己的遷移一致。

## 第 4 步要另外換掉的舊讀法（上一輪試合併時找到的）
- `session-record-service.ts`：`advancedAtSql` 會重複匯入，git 不標衝突，但建置會失敗；刪掉單獨那一行。
- `attention-service.ts`：匯入處兩邊都留；標題用 `sliceWholeCharacters(row.title, 0, 500)`；提醒版本用依事實計算的版本。
- `version-rank-scan.test.ts` 的帳本：保留 `advances(...)`，加上基準的更正證據、作廢證據兩列，遮蔽計數改 2 次。
- `knowledge-service.ts`、`knowledge-repository.ts`、`session-record-codecs.ts`、`knowledge-review-hint.ts`：直接讀舊欄位的地方改讀 `KNOWLEDGE_ANSWERS_SQL`、`lastConfirmationOf`、`IN_DOUBT_SQL`；寫舊欄位的地方改成只寫回報。
- `search-repository.ts`：排序係數用 `IN_DOUBT_SQL` 加計入的使用次數。
- `agent-review-service.ts`：改用推導答案的雜湊。
- `query/validity.ts`：有效條件加上「來源沒作廢、沒刪除」；刪除 `isLiveFeedback`、`reversedConfirmations`、`revertConfirmations`。
- `project-data-transfer.ts`、`stored-time-hashes.ts`：換成合併回報加 `plannedDoubts`；時間雜湊以第 4 條線的做法為準。
- 基準新增的「開工索引共用」（`read-scope.ts`、`withLaterIndexes`）不可丟：待複查改推導後，同一次讀取仍只建一份索引。

## 三處互動，疊完各要有一條測試（先看到錯版變紅）
1. 遷移順序：清空內容時間若排在頁面來源落地之前，既有頁面會漏掉該核對的來源。
2. 寫內容時間只有 `holdSessionContent` 一個入口；改完成時間與作廢時另呼叫 `withdrawConventionsInDoubt`。兩者要在同一筆交易，中途失敗要一起退回。
3. 匯出用 `COALESCE(content_updated_at, updated_at)`；清空後只會多標要核對，不會漏標。

## 另修一個測試
`tests/storage/reminder-seen-records.test.ts` 的「comparison that runs out of budget」把比對額度寫死 500，暫存資料夾路徑長時就失敗。改法：先量單獨比一條的單位 u，再用 u 的倍數當額度，不寫死數字。在一般路徑與 50 字元以上的 TMPDIR 各跑一次。不可用放寬期望值的方式過關。

欄位讀者：sessions、knowledge、knowledge_page_sections 用 `git grep -nE "SELECT [a-z]+\.\*|SELECT \*" -- packages/storage/src` 列出每個讀者，核對新欄位沒有默默進到不需要的讀取。
盤點處置：W1、W2、W4、W6、W8、W9、N1、T1、C2、E1 的處置在各線都已定案，本任務不改。
不做前例研究：理由：規則都已研究、審查並定案，本輪只疊合。Phase 3 的外部反例裁決在 S/redesign/ruling-external-prior-art-659.md，已由各線涵蓋；下面「必測」是其中要整批驗的部分。
共用狀態：無（理由：不新增存下的狀態；各線已有的狀態與規則原樣搬過來）

## 必測（整批才驗得到）
- 同一來源被甲、乙兩段引用；匯入較早編輯、較晚抵達的該來源；只讀甲後更新 → 乙仍待核對；再匯入同版本 → 乙仍在；完整讀取並核對後不再提醒。清單、需要處理、Agent 三處判斷一致。
- 1.7.36 的合成資料庫直接升到 78：至少 200 個，沒有外鍵違規；升級後的答案差異逐條歸因，無法解釋的要是 0。
- 兩台與三台電腦隨機匯出、匯入：與疊合前各線自己的結果相比，沒有新的遺失。每種至少 300 段。

## 規則
- 不可更新任何登記值、上限或允許清單（`work-baseline.json`、scale 上限、`read-budget-known-growth`、`body-differences`、回應大小）。列出每個和基準不同的格子，變少的也列。
- 不放寬、不跳過、不刪除既有測試；期望值改了哪一條、為什麼，逐條列。
- 提交說明用英文一句話開頭，不加 `docs:`、`fix(storage):` 這類前綴，結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。任何地方都不寫模型名稱。
- 每接完一條線推一次，並用一句話通知上層工作階段。

## 驗收（貼實際輸出）
- 每個提交：build、typecheck、lint、相關測試。
- 最後提交：`pnpm build`、`typecheck`、e2e 的 tsc、`lint`、`format:check`、未使用匯出；storage、server、mcp、schema、web 的 `test:coverage`；storage 全套在 50 字元以上的 TMPDIR 用 Node 26.15.1 再跑一次。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與 `TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check --report=<檔>`，基準與最後提交各一次。
- 長指令放背景，彼此不相干的一起跑，但不要超過機器的核心數。

## 退路
同一處改兩次還錯，或兩條線的規則互相矛盾，就停下回報是哪兩條、各自的例子，其餘先推。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md（你讀不到，重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。從 nodejs.org 下載 Node 26.15.1 與 24.24.0（核對 SHASUMS256.txt）。儲存庫是淺層複製，先 `git fetch --unshallow`。
- 不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。

## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# 第三階段疊合 第一輪回報」：第一行寫結論與最後提交的完整 SHA；每段的提交對照；每處衝突怎麼解；三條互動測試與錯版；必測結果；登記值差異表；驗收輸出；改過的既有測試逐條說明；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。
