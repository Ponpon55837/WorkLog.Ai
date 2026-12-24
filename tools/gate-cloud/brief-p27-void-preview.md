# 任務：作廢 Session 前，顯示引用它的知識頁與報告（#571、#659，P2-7 a-2，雲端）

輪次：p27-void-preview 第 1 輪｜產品改動：有

不變式範圍：單點（新的唯讀預覽；不參與作廢的判斷，不改作廢流程）

共用狀態：無（只讀事實表，不讀任何投影）
欄位讀者：新增一個回應型別，沒有既有讀者。用 `git grep -nE "pagesCitingSessions|CITES_SESSIONS_SQL|source_session_ids_json|RecordVoidDialog|SELECT \*" -- packages apps tests` 核對共用處。

**同時進行中**：另有實作者改熱點、搜尋投影、報告的來源證據搜尋。你不要動 hotspot-repository.ts、search-repository.ts、report-source-evidence.ts。

基準：4fe4da6a0633ca92b1add6edec40b4788691e6bc
分支：claude/p27-void-preview（從 origin/claude/backend-redesign-1.8 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務只讀，不改寫入點，都不影響。

## 背景與根因
作廢確認框（`apps/web/src/components/domain/RecordVoidDialog.vue`）沒有說這筆 Session 被哪些知識頁與報告引用，使用者作廢後才發現（#571「作廢 Session 前，顯示引用它的知識頁與會受影響的工作報告」）。引用關係就在事實表裡，缺的只是一支讀取。不建新表、不用投影：這是偶爾點一次的動作，掃事實在五年量的合成資料是 50–130 毫秒。

基準已改變一件事：來源作廢後，報告**仍可開啟與匯出**，並會列出「來源已作廢」。所以文案是「這 N 份報告會標示來源已作廢」，不是「會無法開啟」；issue 內文的舊描述以現況為準。

## 規格
```
X = 要作廢的 Session；P = X.project_id
定義域          預覽(X) 有答案 ⟺ 作廢(X) 會被接受；否則回作廢本身會回的結果，不列清單
頁(X)          = pagesCitingSessions(P, [X])                    同一支函式；章節標題由同一次解析得到；同頁只計一次；總數 = 清單長度
報告(X)        = { r : r.is_current = 1 ∧ (r.project_id = P ∨ r.project_id IS NULL) ∧ X ∈ ids(r.source_session_ids_json) ∧ 看得到(r) }
ids(v)         = json_each(v) 的 value 中型別為文字者；v 不是合法 JSON ⟹ ∅
看得到(r)       = 產品呈現入口當時用的同一支判斷（不另寫條件）
工作上限        Σ 已讀報告列的位元組 ≤ 100 MiB；Σ 已核對報告的來源數 ≤ 40,000
說法            兩個上限都沒碰到 ⟹ 「N」（可以是 0）；碰到 ⟹ 「至少 N」加原因 work_budget
                沒有落後、略過、整理中這些狀態：不讀投影
```
```sql
-- 報告：一次讀交易內逐列迭代（iterate），JS 累加 bytes，超過上限就停
SELECT r.id, <各正文欄與 source_session_ids_json 的 octet_length 相加> AS bytes,
       r.is_current = 1 AND EXISTS (
         SELECT 1 FROM json_each(CASE WHEN json_valid(r.source_session_ids_json) THEN r.source_session_ids_json ELSE '[]' END) c
         WHERE c.value = ?) AS cites
FROM report_summaries r NOT INDEXED
WHERE r.project_id = ? OR r.project_id IS NULL;
```
- 判斷式與 `project-data-export.ts` 的 `CITES_SESSIONS_SQL` 同一個寫法，抽成一個常數共用，不留第二套。不用 `instr`（會漏跳脫過的字串）。`NOT INDEXED` 是刻意的（照檔案順序冷讀快 3–5 倍）；計畫檢查若要登記掃描，照既有格式寫理由並在報告列出，不要改凍結檔。
- REST：`GET /api/sessions/:sessionId/void-impact`，和既有的作廢路由相鄰。回應
  `{ outcome, pages: { items: [{ slug, title, sections: string[] }], total }, reports: { items: [{ id, title, period, rangeFrom, rangeTo }], count, completeness } }`，清單各最多回 50 筆，超過時數字仍是全部。已作廢、不存在、專案未追蹤：照作廢本身的結果。MCP 不加。
- 網頁：確認框打開時讀取，先顯示一句摘要（知識頁 N 頁需要核對、報告 N 份會標示來源已作廢），可展開看清單並前往。讀取中、讀取失敗、「至少 N」、「沒有被引用」四種要能分辨；失敗或還沒讀完都**不擋**作廢。不列出看不到的項目的標題或 ID。繁中與英文文案。只在作廢時顯示，還原時不顯示。

### 必測（每項後面是抓它的錯版）
- 引用 X 的頁與報告、只引用 Y 的對照；同頁多段引用只計一次；舊版本引用而現行版沒有 ← 不看 is_current。
- 全專案報告（project_id 是 NULL）；別的專案的報告；已因其他原因看不到的報告不列標題 ← 漏 NULL；不呼叫看得到。
- 清單欄不是合法 JSON、含數字與跳脫字元的 ID ← 用 instr。
- 兩個上限各一：回「至少 N」加 work_budget ← 碰到上限仍報確定數（上限做成可注入的參數，測試用小值）。
- 預覽與實際作廢之間新增引用：作廢照常成功；取消確認後資料庫沒有任何寫入（`total_changes` 不變）。
- 預覽清單 = 作廢後真的標示「來源已作廢」的報告與出現核對提示的頁（同一組資料實際作廢一次對照）。
- 網頁元件測試四種狀態；e2e 一條：打開確認框、看到清單、取消。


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
依據：S/redesign/ruling-p27-ref-readers.md、S/redesign/ruling-p25z-drop.md、S/redesign/advice-p25z-drop.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p27.out、S/wi-q/s-p571.out。
第二階段對照：
- 報告與知識頁的事實讀取：已覆蓋（report-presentation、knowledge-page 測試）
- 作廢前預覽：缺（本批）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`（用到才讀）。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/p27-void-preview`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 作廢前預覽 回報」：起訖 SHA；做了什麼；介面改動全文；帳本與等價「基準 → 新」；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
