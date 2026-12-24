# 任務：MCP 讀取介面三張卡（#553、#635、#526）

輪次：exit-p19-reads 第 1 輪｜產品改動：有

不變式範圍：單點（三張卡各改一組讀取入口；#553 由測試走完伺服器註冊的全部讀取操作，不靠手寫清單）

共用狀態：無（只改讀取的輸入與輸出形狀）
欄位讀者：讀取查詢只取要回傳的欄位；核對指令 `git grep -nE "SELECT \*" -- packages/storage/src`，不新增。

本任務是第一階段結案稽核後的補件，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-p19-reads。

不做前例研究：理由是這張 issue 已有前例研究與設計（見「依據」），本任務只照裁定實作。

## 根因
- #553：每個讀取操作各自宣告專案與查詢參數，所以同一個意思在不同操作叫不同名字，Agent 常常第一次就被拒。
- #635：未結項清單每一筆都重複帶同一個來源 Session 的欄位（約 350 字元），一頁裝不下多少筆；也不能只看某一筆 Session 的未結項。
- #526：歷史事件帶整份改前與改後，正文出現三次；沒有「依 ID 讀現行內容」的讀法。

## 式子
```
#553
別名表 A = { q ↔ query, projectRoot | projectId }          只有一張，放在輸入層（apps/mcp/src/input.ts）
N(input)：別名只給一個 ⇒ 改成該操作的正規名；兩個都給 ⇒ 拒絕並點名兩個鍵      N 冪等，在未知鍵檢查之前
專案：|{projectRoot, projectId} ∩ 有值的鍵| = 1，否則拒絕；選填的操作 ≤ 1
#635
頁 = 最長前綴 k，使 框架 + Σ |項目_i| + Σ |字典項(s)|（s ∈ 本頁出現的 Session，各算一次）≤ 回應預算，k ≥ 1
字典項只在本頁有項目引用時出現；走訪順序與游標不變
#526
current = 現行一筆 + 信任狀態                                 讀取量與歷史長度無關
changes(a) = { 動作, 時間, 變更欄位 C(a), 每個 f ∈ C(a) 的前後值 }；建立事件回傳初始內容
```

## 要做
1. **#553**（先讀 issue 本文與留言；兩者不一致時以本檔為準）
   - 所有讀取操作都接受 `projectRoot` 或 `projectId`（擇一；都給就拒絕）；用 `q`／`query` 的操作兩個名稱都接受（都給就拒絕，值相同也拒絕，規則才只有一條）。
   - 公告的工具說明與 JSON Schema 維持一個正規名稱；別名不進公告，只在操作索引寫一句規則。工具清單的大小上限不可調高。
   - 改名後用正規名稱走原本的流程：專案政策、未記錄專案回 `skipped`、錯誤分類都不變。
   - `work_get_knowledge_history` 改成只要 `knowledgeId`，專案選填；給了不相符的專案回 `not_found`；未記錄專案的 ID 回 `skipped`。
   - `work_get_context` 傳 `q` 時，錯誤要說改用 `task`，≤300 字元，不列整串可接受的鍵。`task` 不是別名。
   - 做完後刪掉因此多餘的改正提示條目（`CONFUSED_KEY_CANDIDATES`）。
2. **#635**
   - `work_list_outstanding_items` 的回應在頁層級加一份本頁來源 Session 的字典（以 Session id 為鍵，放標題與完成時間等同一 Session 相同的欄位），項目只留 `sourceSessionId`。清單只會有單一狀態，每筆的 `status` 拿掉、改放頁層級一次。文字不截短。
   - 頁大小用現有的 `KeysetBudget.exact`（`work_list_sessions` 已這樣用）算確切大小，不另寫一套預算。`LIGHTEST_OUTSTANDING_ITEM` 與 `OUTSTANDING_ITEMS_PAGE_LIMIT` 依新形狀重算。
   - MCP 與 REST 都支援 `sourceSessionId` 篩選：走以 `source_session_id` 開頭的既有索引；找不到或專案不符回 `not_found`；游標綁定篩選條件。
   - 原 issue 的 `view:"compact"`、截 240 字、上限 50 筆作廢（游標加預算已取代）。
3. **#526**
   - 先照 issue 做量測：四類合成案例（只建立、只更新確認時間、正文修訂、封存後恢復）× 兩類問題（現行做法、最近變更），列出現行與新做法的呼叫次數與字元數，放進報告。
   - `work_get_knowledge_history` 加 `view`：預設不變（完整歷史）；`current` 只回現行一筆與信任狀態；`changes` 每個事件只帶變更欄位的前後值。變更欄位用已存的 `changed_fields_json`，值在 SQL 取，未變更的正文不進 Node。
   - 沒有歷史的舊資料：`changes` 回空清單，`current` 照常。
4. 文件：`docs/mcp-tools.md`、`docs/rest-api.md`、`.agents/skills/work-intelligence` 裡提到這些參數的地方（連同外掛複本）、`docs/releases/1.8.0-notes.md` 中英兩段（含「Agent 要重新連線」）。

## 不做
- 寫入類操作、`work_get_project_status`、用 sessionId／requestId 定位的操作、REST 的參數別名。
- REST 對其他未知參數的處理（另外排）。Web 改用新檢視。

## 要有的測試（每個都要單獨跑，證明拿掉對應改動會變紅，輸出貼進報告）
- 走完伺服器註冊的全部讀取操作：每個帶專案的操作，兩種專案參數結果相同、都給被拒、未記錄專案回 `skipped`；每個帶查詢的操作兩種名稱結果相同、都給被拒。新增一個讀取操作而沒接上時，這個測試要紅。
- #635：200 筆、每 Session 3 筆，呼叫次數 ≤4，每筆恰好一次；全部來自不同 Session 的最壞頁不超過預算；換成「只看單列大小」的錯版會超出而變紅。篩選：不同專案、游標換篩選條件被拒。
- #526：只更新確認時間的歷史在 `changes` 不含正文；`current` 的讀取列數在 1 筆與 200 筆歷史時相同；四類案例的前後值與完整歷史逐欄相同。
- 回應大小、工具清單大小、文件對照測試照常通過。
- 既有斷言不為過關而改。契約真的改變才改，逐一列出是哪一個、為什麼。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並在 commit 寫出名稱與成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：issue #553、#635、#526 本文與留言；#659 分階段計畫第一階段；工作記錄查詢 S/wi-q/s-lang0.out；前置研究 S/redesign/phase-0-1-plan.md 的 P1-9。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-p19-reads 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout` 的規範。
- 先寫出會失敗的測試，在基準上確認是紅的，再改產品。
- 分成三個提交，順序是 #553、#635、#526。 每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出。每完成一個提交就推送。
- 不改資料庫結構、不加 migration。不改 `packages/storage/bench/work-baseline.json` 與任何凍結的門檻檔（含工具清單與回應大小的上限）。數字變了，或新查詢需要登記，就停下回報數字。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、受影響套件各自的 `test:coverage`（逐套件跑，一個紅不要停）、tests/scripts、掃描原始碼的帳本測試（version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`pnpm test:response-size`（有的話）、等價測試 `TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`（回應形狀改變時照 body-differences.json 現有寫法如實登記，並在報告列出）。
- 長測試放背景並每隔一段時間看一次；不要同時跑兩個套件的覆蓋率。
- 測試資料全部合成。只推 claude/exit-p19-reads；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 4 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# MCP 讀取介面三張卡（#553、#635、#526）結果」：起始與結束 SHA；每個提交做了什麼；式子落在哪個檔案哪一行；issue 驗收條件逐條對照（成立／不成立／不適用與理由）；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令，路徑寫資料夾本身）；`## 測試`；`## 四問`；`## 未查`。
