# 任務：兩個有界讀取：連結候選上限、相關未結項窗口（#659，P2-7 b、c，雲端）

輪次：p27-bounded-reads 第 1 輪｜產品改動：有

不變式範圍：單點（兩個各自獨立的讀取上限；不改寫入、不改 schema、不讀投影）

共用狀態：無（都只讀事實表，在既有的讀交易裡）
欄位讀者：回應形狀不變；用 `git grep -nE "relatedPending|possiblyDone|possibleDuplicateOf|issueSpansIn|linkCandidates\(|anchoredLinkCandidates\(|SELECT \*" -- packages apps tests` 核對讀者。

基準：8d706656869b0518478f35faa0e769795968a72f
分支：claude/p27-bounded-reads（從 origin/claude/exit-projector-r5 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口與變更佇列造成的寫入點增減；本任務不改寫入點，不影響。

## 根因
- 連結頁與時間線：不合格的連結（對方作廢、專案沒追蹤、落在期間外）要讀了才知道，但「最多看幾條」用的是頁大小，所以一頁 50 條全不合格就會出現空頁。上限應該按工作量定，不是按頁大小。
- 相關未結項：SQL 先把範圍內全部未結項連同三個文字欄排序，再取 2,001 列，等於上限在工作做完之後才檢查。成本隨未結項總數成長（合成資料：1,000 筆 39,029 步；20,000 筆 574,474 步）。

## 規格
```
── 提交 1：連結候選上限 ──
K_link = 2,000            一個常數，註解寫式子與量到的每候選成本 c（用產品 Node 量；c > 3 µs 才往下調，並回報）
M_連結頁 = M_時間線 = max(頁大小, K_link)      是 max，不是相加
每個決定過的候選扣一，不論接受與否；收滿頁大小就停（readBounded 不改）

── 提交 2：相關未結項 ──
W = 2,000
窗口     = 每個範圍專案沿 idx_outstanding_items_project_status_walk 由新到舊取 W + 1 列；
           多專案時各取 W + 1，再以 walk_seq 合併取 W + 1；讀進來後排回今天的順序 (completed_at↓, source_session_id↓, position, id)
成本     ≤ c₂·(W + 1) + c₃·n_void            n_void = 來源已作廢的 pending 項目數
今天 = 改後 ⟺ N_p ≤ W                          N_p = 範圍內 pending 且來源 Session 有效的項目數；N_p > W 照既有做法標掃描不完整
possiblyDone(i) ⟺ spansOverlap(issueSpansIn(identifierText), issueSpansIn(i.text)) ∨ versions(i.text) ∩ versions(identifierText) ≠ ∅
           （和 possibleDuplicateOf 同一支 issueSpansIn；修正 #0571 與 #570-#572 這類寫法）
```
提交 1 的登記與文字（使用者已同意，照字面做）：
- `window-registry.ts`：`context.supplementLinks` 的 `removedIn` 由 2 改 `"kept"`，理由寫「不合格的連結（作廢、未追蹤、已出現）要讀了才知道；上限是 (limit + 已知) × 範圍數」；`graph.pathSearch` 的理由刪掉「第二階段的投影讓每個候選都是真的關係」那一句並改成保留；連結頁空頁與時間線的連結候選上限同樣改成保留（實際登記名用 git grep 找；若在登記檔裡找不到四項，停下回報）。這幾處的語言沿用該檔現況。
- `session-links.ts`、`timeline-repository.ts` 的註解不再說第二階段會拿掉。
- `docs/releases/1.8.0-notes.md` 加一條：同一筆 Session 有超過 2,000 個不合格的連結時，連結頁與時間線可能出現空頁，續頁仍能讀完。

不變的：`query/link-candidates.ts` 的句子、索引、合併；五個讀者各自的接受條件；游標版本與順序；圖、脈絡補充、路徑搜尋的上限。不做 `session_adjacency`、不做未結項的索引候選、不把有效性寫進 SQL 加 LIMIT。

### 必測（每項後面是抓它的錯版）
提交 1
- 一筆 Session 收到 1,000 與 20,000 條連結，鄰居全不合格、以及每 100 個有 1 個合格，原因各一組（作廢、專案暫停、另一個追蹤專案）：一個請求的 VM 步在兩個大小之間不成長；頁數 = ⌈N ÷ K_link⌉；各頁接起來 = 不用索引算出的參考清單 ← 不合格的候選不扣上限；空頁不前進游標；上限仍是頁大小。
- 時間線：鄰居全部有效但都在區間終點之後；錨點是較新的一端；同樣三個斷言 ← 把區間條件寫進 SQL 當過濾項。
- 連結頁仍列出作廢的鄰居並帶標記，另外四個讀者沒有 ← 五個讀者共用一個判斷。
提交 2
- 隨機未結項（含作廢來源、被排除的來源 Session、`excludeItemIds`、多專案範圍）在 N_p ≤ W 時，改前改後的 items、total、completeness 完全相同 ← 不排回原順序；窗口把被排除的列算進 W；多專案只取第一個專案。改前的算法放在測試裡當真值。
- N_p = W 與 W + 1：後者標掃描不完整。
- 20,000 筆 pending 的步數 ≤ 1.25 × 2,001 筆的步數 ← 仍用 ORDER BY completed_at。
- `#0571`、`#570-#572`、`/pull/571`、版本 `1.7.36`、`v1.7.36` 各一例 ← 號碼照原寫法比；版本號漏掉。
- 查詢計畫：`idx_outstanding_items_project_status_walk` 的一段，沒有排序器。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 通過；新測試、`tests/storage` 中 outstanding、session-links、timeline、graph、context、query-contract、cross-join-naming、project-data-coverage 相關檔；`pnpm test:path-search-mutants`；apps/mcp、apps/server 測試各一次。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與 `TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check` 各跑一次，L 另放背景跑一次；**不改帳本**：每個動到的數字列成「案例、欄位、舊 → 新」，紅了也照列。`node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M` 一次，差異逐筆說明。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 剛好兩個提交，各自能建置並通過測試；訊息說明式子與成本，寫 `#659`，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？（「先排序全部再 LIMIT」請對 packages/storage/src 全部找一次，只列出，不改）
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p27-ref-readers.md、S/redesign/advice-p27-ref-readers.md、S/redesign/ruling-p25a-adjacency.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p27.out。
第二階段對照：
- 連結讀取的游標與空頁：部分已覆蓋（session-links 與 timeline 的既有測試）；上限改大後的頁數：缺（本批）
- 相關未結項的窗口：部分已覆蓋（既有測試）；成本不隨總數成長：缺（本批）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改 `work-baseline.json`、`scale-known-violations.json` 等凍結檔。只推 `claude/p27-bounded-reads`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突時停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 兩個有界讀取 回報」：起訖 SHA；做了什麼；量到的 c；帳本與規模「舊 → 新」清單；等價差異；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
