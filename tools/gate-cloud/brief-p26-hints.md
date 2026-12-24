# 任務：開工脈絡的檔案熱點提示改讀路徑投影（#659、#572，P2-6 6b hints，雲端）

輪次：p26-hints 第 1 輪｜產品改動：有

不變式範圍：全部（任何寫入順序與投影狀態下：提示的數字 = 直接從 sessions 算；不可讀 ⟹ 不執行任何讀路徑投影的敘述、不回提示）

共用狀態：無（讀者只讀；試追與狀態用已完成的共用件）
欄位讀者：`HotspotHint` 欄位不變。用 `git grep -nE "hotspotHints|HotspotHint|\.hints\(|hotspots|SELECT \*" -- packages apps tests` 逐一核對（MCP `work_get_context`、REST 同名、網頁）。

**同時進行中**：另一位實作者在同一個檔案 hotspot-repository.ts 加成員清單的讀者與共用核對函式。你只改 `hints` 那一段與它的呼叫處，不搬動其他函式。

基準：2a32c5504193f65852c8465f6ca1b65e9f5ddc1c
分支：claude/p26-hints（從 origin/claude/exit-search-r7 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（已在基準裡）。本任務只讀，不改寫入點，都不影響。

## 背景與根因
`HotspotRepository.hints` 是 hotspot-repository.ts 裡最後一個還讀 `search_paths`（搜尋的路徑表）的查詢：依檔名找出同名列再接 Session，成本隨同名檔的歷史總數成長，每次讀 `verification_json`。同一份數字已在路徑投影 `session_paths`，由投影逐筆維護。

## 規格
```
要求的路徑 K      照今天：normalizePath 去重；空的不算
30 天數字(k)      idx_session_paths_narrow 上 key_hash = h48(P, k) ∧ COUNTED ∧ project_id = P ∧ path_key = k ∧ completed_at ≥ since 的聚合：
                  COUNT、failed、not_run（和熱點預覽同一個條件與常數）
總數(k)           idx_session_paths_key 上 key_hash = h48(P, k) ∧ key_head = 1 ∧ role = 'changed' ∧ project_id = P ∧ path_key = k 的 COUNT（含寬 Session，和今天的 total_count 相同）
只算已追蹤專案；篩選（≥ 3 筆，或前 3 條明確要求的路徑）與排序、欄位、上限都照今天
步數              ≤ c·|K| + c′·(符合的列數)，與同名的其他檔案無關
readable = false  ⟹ 不回提示，回應的 completeness 合入 pending（用既有的 combineCompleteness）
readable = true 而落後 ⟹ 回投影的數字，completeness 合入
```
- 讀取的形狀：`getContext` 已有交易外試追與交易內狀態的地方就併進同一處（一次試追多個投影），**不要多開一個交易或多試追一次**。`getContext` 今天怎麼處理搜尋投影，就用同一個寫法。
- `path_key` 用投影同一支函式算；大小寫或拼法規則因此和檔案歷史一致，與今天不同的地方逐項列出（預期：只差大小寫的路徑合在一起）。
- 舊查詢在同一個提交刪掉；`idx_search_paths_basename` 若還有其他讀者就不要動，並列出剩下的讀者。
- 不改提示的文案、不加新欄位、不改 migration。

### 必測（每項後面是抓它的錯版）
- 對直接從 sessions 算的獨立真值：同名不同目錄、寬 Session（21 檔：不進 30 天數字、進總數）、改名舊端不計、作廢與還原、30 天邊界前後 1 毫秒、另一專案同路徑 ← 各漏一個條件。
- 四種不可讀狀態各一：沒有執行讀路徑投影的敘述、沒有提示、completeness 有說 ← 不看狀態。
- 落後且有一筆未套用的作廢 ⟹ completeness 是 pending ← 落後仍報完整。
- `getContext` 一次只試追一次、只有一個讀交易（計數）。
- 步數：同名檔 20 與 2,000 個時差距在常數內 ← 留著依檔名找。
- 隨機歷史（產品寫入入口、投影隨機停在五種狀態、要求的路徑隨機），五千步內、十秒內。


## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 通過；新測試與相關 storage 測試；apps/server、apps/web、apps/mcp 測試各一次（MCP 說明文字的閱讀預算 36,900 字不可放寬）；`packages/core` 覆蓋率 100%。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M` 各一次：**不改帳本與登記檔**，列「案例、欄位、基準 → 新」。基準本身的帳本與規模就紅（等核准），先在基準跑一次，只報你造成的差。
- 新測試要能在 Node 24 跑（步數用 `it.skipIf(!vmStepsAvailable())`）與 Windows 跑；自己開的 store 要先 `buildProjections(store)`。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 提交訊息說明式子與成本，寫「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
設計紅隊：S/redesign/rt-p26-design-disposition.md（設計結論：H 0 M 0）。
依據：S/redesign/ruling-p26-readers.md、S/redesign/advice-p26-readers.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p26q.out。
第二階段對照：
- 投影 = 從事實重建：已覆蓋（session-paths 測試）
- 讀者狀態與試追：已覆蓋（projector-read-gate 測試）
- 提示在每一種狀態的答案：缺（本批）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`（用到才讀）。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/p26-hints`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 脈絡提示讀者 回報」：起訖 SHA；做了什麼；介面改動全文；帳本與等價「基準 → 新」；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
