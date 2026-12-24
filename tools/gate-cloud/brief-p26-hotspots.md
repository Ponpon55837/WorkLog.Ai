# 任務：熱點改讀路徑投影（#659，P2-6 b、c，雲端）

輪次：p26-hotspots 第 1 輪｜產品改動：有

不變式範圍：全部（任何寫入順序與投影狀態下：回報完整 ⟹ 熱點的答案 = 直接從 sessions 算；不可讀 ⟹ 不執行任何讀投影的敘述）

共用狀態：無（讀者只讀；試追與狀態用已完成的共用件）
欄位讀者：`HotspotResult` 多 `completeness`；讀者用 `git grep -nE "getHotspots|HotspotResult|withHotspotRisks|hotspots|SELECT \*" -- packages apps tests` 逐一核對（REST、網頁、報告、報告來源）。

基準：0fb1f0a5a959cb54a300283532cd54bef753fe05
分支：claude/p26-hotspots（從 origin/claude/exit-read-gate-r2 的上述提交開）。
**同時進行中**：另一位實作者在同一個基準上改檔案歷史（file-history-service.ts、query-contract.ts 的寬度預留、context 的提示）。你不要動這些檔案，也不要動 `hotspotHints`（context 用的提示）；需要共用函式時先查有沒有，沒有就放在自己的檔案並在報告註明。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口與變更佇列造成的寫入點增減，全部經過同一批 trigger；本任務不改寫入點，不影響。

## 背景
`session_paths`（一列 = 一筆有效 Session 的一個路徑拼法）與 `path_stats`（每專案每 path_key 的計數）由投影維護，見 `packages/storage/src/projector/session-paths.ts`。讀者共用件在 `projector/read-gate.ts`：`catchUpForRead` 在交易外試追一次，`projectionReadState` 在讀資料的同一個交易裡回答可不可讀與完整度。目前還沒有產品讀者呼叫它們。

## 根因
今天的熱點每次讀取都從搜尋的路徑表把範圍內的列全部接上 Session 再分組，全期熱點在 2 萬筆合成資料要 1,368 萬步。計數已經由投影逐筆維護，全期排名只要讀計數；期間則由 Session 的時間索引帶出各自的列。

## 規格
```
可讀、完整度、試追：照 read-gate.ts。readable = false ⟹ 不執行任何讀投影表的敘述，回空清單加該 completeness
readable = true ⟹ 回投影的列；預覽列出的每筆 Session 在同一快照以事實核對（存在 ∧ 未作廢 ∧ project_id 相符），不符的不列；數字照投影；completeness 合入
入口固定形狀：試追（交易外）→ runReadTransaction（狀態 → 全部讀取）

6b 排名(Π)      對每個已追蹤專案 p ∈ Π：path_stats WHERE project_id = p ORDER BY session_count DESC, failed_count DESC,
                last_changed_at DESC, path_key ASC LIMIT N；各專案的 N 列在 JS 合併取前 N（再以 project_id ASC 決勝）
   預覽          每條上榜路徑一次 idx_session_paths_narrow seek：ORDER BY completed_at DESC, session_walk_seq DESC LIMIT 5（#637）
   顯示路徑      預覽第一列的 path_exact（目錄分組取它的目錄部分）
   步數          不建排名索引 = 10·P_Π + c；建 = 12·N·|Π| + c
   建排名索引 ⟺ 10·P_L > 1.25·(10·P_S + c) + 500 ⟺ 約 P_L > 1.25·P_S + 50      （P_x = bench 第 x 層範圍內的 path_stats 列數；growth 閘門原式）

6c 期間(Π, [a, b), 分組)   sessions 經 idx_sessions_project_voided_completed 取 [a, b) 內有效的 Session，
                各自經主鍵讀 session_paths 的列，過濾 符合(r)（key_head = 1 ∧ role = 'changed' ∧ file_count ≤ 20），
                檔案：GROUP BY (project_id, path_key)；目錄：先 DISTINCT (project_id, dir(path_key), session_id) 再 GROUP BY
                dir(k) = k 最後一個 '/' 之前；沒有 '/' ⟹ '.'（現行 rtrim 式子，換成 path_key）
   步數          ≤ 60·R + c，R = 期間內 Session 的 session_paths 列數；回 Node 的列 = N·5
   全期 × 目錄   同一句，[a, b) 取全域；全期 × 檔案才走 6b
成員清單（#637） 檔案：6b 預覽的同一句加游標與期間 [a, b)。
                目錄：子檔 P = path_stats 主鍵上 dir 的直接子檔（跳過子目錄；數到 P_max + 1 就停）
                |P| ≤ P_max = 20,000 ⟹ 單一 seek 敘述的 heap 合併，相鄰同 Session 去重；一頁 ≤ 26·|P| + 26·20·(頁 + 1) 步
                |P| > P_max          ⟹ 6c 期間句的驅動（依 Session 由新到舊），每筆查有沒有落在目錄內的符合列；用既有的工作量上限，可續讀
                兩種做法的游標相同：(completed_at, walk_seq)，綁 { projectId, groupBy, 鍵, a, b }；不回總數（熱點列上已有）
```

主會話定案（優先於上面）：
- 期間的步數上限：檔案 ≤ 60·R + c；目錄 ≤ 120·R + c（紅隊實測）。檔案的預覽走 `idx_session_paths_narrow`。
- 排名索引：先數規模基準 S、M、L 的 `path_stats` 列數代入式子。式子成立（要建）⟹ **停下回報數字，不自己加索引**（migration 由主會話改）；先以不建索引的寫法完成。
- 落後時預覽一列都不剩：顯示 path_key。同一目錄有多種拼法：最新一筆 Session 中位元組序最前的那條。
- 目錄分組沒有變快是已知的，不要為它加表。
- 成員清單（#637）不在本批。

#### 3 6b 全期熱點

- 不建排名索引的實測：1,000／10,000／100,000 條路徑是 10,467／100,691／1,000,935 步；建了是 250 步（`cost.out`）。今天 L 是 1.28 億步。
- **寬 Session**：`符合` 已排除，排名、計數、預覽、成員清單都不含；檔案歷史照列並計入 `broadChanges`。只被寬 Session 改過的路徑不會上榜（和今天 `weight >= 1` 相同）。
- 回應加 `completeness`（`HotspotResult` 的 hotspots 分支）。讀者：REST `/api/insights/hotspots`、網頁 `stores/hotspots.ts` 與 `GraphHotspotsBox.vue`；MCP 沒有熱點工具。

#### 4 6c 期間、目錄分組、成員

- 沒有以時間開頭的路徑索引，所以期間由 `sessions` 的（專案、作廢、完成時間）索引帶出。實測 2,000／20,000／200,000 列：檔案 12.3 萬／99 萬／787 萬步（不用 DISTINCT，`key_head = 1` 已保證一筆 Session 一個鍵一列），目錄 11.9 萬／115 萬／1,145 萬步（`cost2.out`）。
- **全期的目錄分組不能用 `path_stats`**：同一筆 Session 改同目錄兩檔只算一次，檔案計數相加會重複算。它走期間句、範圍取全域，成本隨全部列數成長；今天也是全掃，scale 沒有這一格的案例。要不成長就得加一張目錄統計表，本輪不建議（沒有違規項要求它），寫成限制。
- **成員清單不回總數**：素材的結論是精確總數比分頁先撞上限（100 萬列 1–2.3 秒）。#637 的規則是「總數 = 熱點列上已顯示的數」，清單不必再算一次。
- **門檻**：合併的成本只有 `|P|` 一項會大；重複那一項因為只讀符合的列（一筆 Session 在目錄內最多 20 列）有上界。所以素材的「`|P|` + 重複 > 20,000」簡化成 `|P| > 20,000`。超過時的做法不需要新索引，就是期間句的驅動。若主會話認為超過 2 萬個直接子檔的目錄太罕見，可以改成回 `partial`（work_budget）列為限制，少一條路徑；我傾向留，因為它和期間聚合是同一句驅動。

### 入口對照表

| 入口 | 位置（基準） | 讀什麼 | 不可讀時 | 階段 |
|---|---|---|---|---|
| MCP `work_get_file_history` | apps/mcp/src/server.ts:1390 → `store.getFileHistory` | `session_paths`（key、exact 索引） | `files: []` 或 `items: []` 加 pending | c1 |
| REST `/api/insights/hotspots` | apps/server/src/routes/insights.ts:82 → `store.getHotspots` | 全期檔案：`path_stats` + narrow；其餘：sessions → `session_paths` 主鍵 | `items: []` 加 pending | c2、c3 |
| 網頁熱點框 | apps/web/src/stores/hotspots.ts、GraphHotspotsBox.vue、HotspotList.vue | 上一列的回應 | 「整理中」 | c2 |
| MCP `work_get_context`、REST 同名 | context-recall-service.ts:1374 → `store.hotspotHints` | narrow 索引（30 天）、key 索引（總數） | 不回 hints，回應的 completeness 合入 pending | c2 |
| 報告（REST、網頁） | store.ts:1576 `getReport` → `withHotspotRisks` | 期間句（檔案分組，N = 報告上限） | 不加熱點風險，報告的 completeness 合入 pending | c3 |
| 報告來源（MCP） | store.ts:1629 `getReportSources`（只有第一頁） | 同上 | 同上 | c3 |
| 熱點成員（新） | 新 REST 路由與網頁清單 | narrow 索引；目錄另讀 `path_stats` 主鍵 | 空頁加 pending（帶原游標） | c4 |
| bench 與等值 | scale.bench.mjs:355–368、read-paths.bench.mjs:2055、equivalence/cases.mjs:649、690 | 同產品入口 | 量測前先追平，斷言 completeness 是完整 | 各提交 |


## 交付（每個提交自己能建置、過型別、相關測試全綠；當下刪掉它取代的舊程式）
1. **全期檔案熱點**：改讀 `path_stats` 加 narrow 預覽；預覽順序 `(completed_at, walk_seq)`；`HotspotResult.completeness`；REST 與網頁 store 接上。
2. **期間與目錄分組**：Session 時間索引帶出；報告與報告來源的熱點風險（不可讀時不加風險，報告的 completeness 合入 pending）。刪掉 `touchedSessionsSql`、舊的目錄鍵、不再有人用的讀前同步。`idx_search_paths_*` 若還有人用就不要動。
3. **網頁提示**：落後顯示「更新中」、不可讀顯示「整理中」、有略過、版本較新，四種共用一個小元件，中英文都要；不可讀時不顯示「沒有資料」。落後或整理中每 2 秒重取到不是 pending，離開畫面就停。照 `worklog-ui`、`worklog-web-code-style`。

不變的：REST 路徑與既有欄位；使用者設定的時區與期間界線語意；20 檔以上的 Session 不進熱點。

### 必測（每項後面是抓它的錯版）
- 四種不可讀狀態各一：沒有執行讀投影的敘述（敘述計數）、回 pending ← 重建中回殘缺的列；版本較高當成目前。
- 落後且有一筆未套用的作廢：該 Session 不在預覽、回應 pending ← 落後仍報完整；不核對事實。
- 六筆同刻的預覽順序；20 檔計入、21 檔不計入；兩個專案同路徑同計數的順序 ← 預覽用 session_id；寬 Session 進統計。
- 目錄：同一筆 Session 改同目錄兩檔算一次；根目錄 `.`；`src/sub`、`src/sub0.ts`、`srcx/`；跨時區的期間邊界前後 1 毫秒 ← 目錄用 path_stats 相加；不跳子目錄。
- 步數：全期 ≤ 10·P + c；期間照上限；1,000 與 20,000 筆各量一次。
- 隨機歷史（產品寫入入口、投影隨機停在五種狀態、期間與分組隨機）對獨立真值，五千步內、十秒內 ← 每個錯版。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 通過；新測試；熱點、報告、graph 相關 storage 測試；apps/server、apps/web、apps/mcp 測試各一次；apps/web 既有熱點 e2e（`--trace off`）一次。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check`、`node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M` 各一次：**不改帳本與登記檔**，數字列「案例、欄位、舊 → 新」，等價差異逐筆說明屬於哪一類（修正／規則不同／錯誤）。基準本身的帳本就紅（等核准），請先在基準跑一次區分。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 提交訊息說明式子與成本，寫 `#659` 與「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。設計原型與真值可讀：`git show origin/claude/p26-readers:docs/experiments/p26-readers/README.md` 與同資料夾 readers.mjs、reader-truth.mjs、run-cases.mjs（只搬用到的，改成專案風格）。
設計紅隊：S/redesign/rt-p26-design-disposition.md。
依據：S/redesign/ruling-p26-readers.md、S/redesign/advice-p26-readers.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p26q.out。
第二階段對照：
- 投影 = 從事實重建：已覆蓋（session-paths 測試、獨立真值 32,800 步）
- 讀者狀態與試追：已覆蓋（projector-read-gate 測試，玩具投影）
- 熱點在每一種狀態的答案：缺（本批）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json` 等凍結檔，不改 migration。只推 `claude/p26-hotspots`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 熱點讀者 回報」：起訖 SHA；做了什麼；公開介面全文；等價差異與帳本「舊 → 新」；`path_stats` 列數與排名索引的判斷；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
