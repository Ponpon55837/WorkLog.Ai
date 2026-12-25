# 任務：工作報告：匯出前看得到仍生效的證據篩選（#631，雲端）

輪次：w1-evidence-scope 第 1 輪｜產品改動：有

不變式範圍：單點（只決定匯出與預覽用哪個證據範圍並顯示出來；報告期間、專案與總數口徑不變）

共用狀態：無（篩選是分頁內的狀態，匯出是一次唯讀請求；沒有新的共用狀態）

欄位讀者：匯出回應只加選填欄位；用 `git grep -nE "evidenceKind|evidenceQuery|evidencePageInfo|ReportExport|SELECT \\*" -- packages apps tests` 逐一處置

基準：2f5c64f963bdede52e8a00074f71c10a40d1add1
分支：claude/w1-evidence-scope（從 origin/claude/exit-p2-b3-r1 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上逐條重現 issue 的現象；重現不了就停下回報。設計原文寫在較早的版本上，和現在的程式或下面的裁定不一致時，以現在的程式與裁定為準，並在回報列出每一處不一致。

### #631 驗收清單
- [ ] 在任何可複製或匯出的分頁，送出前能辨識來源證據是否受關鍵字或類型限制，並能清除限制或明確選擇完整證據範圍。
- [ ] 相同報告與證據範圍下，基本報告預覽和 Markdown 下載的來源證據一致，JSON 也採用相同範圍。清除篩選後，示範週報可重新輸出原有 4 筆。
- [ ] 證據篩選維持現有的報告期間、專案與總數口徑。以同一份週報覆蓋無篩選、關鍵字、類型，以及從證據分頁切回總覽後匯出的流程。

### #631 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 建議做法（設計草稿，基準 `2ab4231d`）

##### 現況與成因

- 證據篩選（`reportEvidenceKind`、`reportEvidenceQuery`）存在 `stores/reports.ts:55-57`，是整個工作報告頁共用的狀態，切換分頁不會清掉。
- 搜尋欄只在證據分頁出現（`views/ReportsView.vue:123-131`），類型選單只在 `ReportEvidencePanel.vue:48-55`。離開證據分頁後，畫面上沒有任何地方顯示篩選仍生效。
- `prepareMarkdown`（`stores/reports.ts:483-496`）與 `exportReport`（`:498-511`）都把這兩個值送給 `/api/reports/export`，後端以 `includeAllEvidence: true` 加上篩選輸出（`packages/storage/src/report-service.ts:394-415`、`:636`）。
- 另有兩個小落差：
  1. 清單用的是送出後的 `appliedReportEvidenceQuery`（`:91`），匯出用的是輸入中的 `reportEvidenceQuery`（`:490`、`:510`）。在 300 ms debounce（`composables/useReportsView.ts:216-219`）內按匯出，檔案內容會和畫面清單不同。
  2. `ReportCopyButton.vue:81-92` 的關閉條件沒有包含證據篩選。

##### 設計

1. **單一來源**：在 `stores/reports.ts` 加一個 `evidenceExportFilter()`，回傳 `{ evidenceKind, evidenceQuery }`，一律取「已套用」的值。`evidenceScope()`、`prepareMarkdown`、`exportReport` 三處都改用它，清單、預覽、Markdown、JSON 的範圍才會一致。
2. **篩選狀態在所有分頁可見**：在 `ReportsView.vue` 的 `PageToolbar` 下方放 `UiFilterChips`（`clearable`），條件是篩選有值，不看目前分頁。chip 有兩種：「證據關鍵字：…」「證據類型：…」，各自可移除，也可一次清除。清除後回到證據第 1 頁。
3. **送出前說明範圍**：store 加 `evidenceExportScope` computed：`{ filtered, matched, total }`。`total` 取未帶篩選的 `baseReport.evidencePageInfo.total`，`matched` 取帶篩選的 `evidenceQuery` 結果。
   - 「匯出」`UiActionMenu` 在有篩選時帶 `header`：「來源證據：符合篩選的 {matched}／{total} 筆」。
   - 「複製基本報告」的 `UiDialog` 在預覽上方加一則 `UiFlash tone="attention"`，同一句話，附「清除篩選並重新產生」按鈕（清除後重跑 `prepare()`）。
   - 沒有篩選時兩處都不多顯示任何東西。
4. **檔案本身也要能看出不是完整證據**（建議一併做，屬於「看起來確定、其實不完整」）：`ReportBuilder.toMarkdown` 的「## 來源證據」標題下，在有篩選時加一行「已依關鍵字／類型篩選：列出 {matched}／共 {total} 筆」。`exportReport` 已經知道 `options.evidenceKind`、`options.evidenceQuery`，需要另外算一次未篩選的總數傳給 formatter。JSON 維持現有欄位，另加選填的 `evidenceFilter: { kind?, query?, total }`，舊讀者忽略即可。這一步和 #626 改的是同一個 formatter，建議同一個 PR 或緊接著做。
5. `ReportCopyButton` 的 watch 清單加入已套用的證據類型與關鍵字，篩選改變時關閉舊預覽。
6. 不把證據篩選寫進網址（目前就不在網址裡，`useReportsView.ts:64-72`）。要不要加入列為待決。

#### 影響範圍

- `apps/web/src/stores/reports.ts`、`composables/useReportsView.ts`、`views/ReportsView.vue`、`components/domain/ReportCopyButton.vue`
- `apps/web/src/i18n/locales/zh-TW.json`、`en-US.json`（chip 標籤、範圍說明、清除按鈕）
- 第 4 點另含 `packages/storage/src/report-builder.ts`、`report-service.ts`、`packages/core`（`ReportExport` 型別）
- 文件：`docs/user-guide.md` 的工作報告匯出段落

#### 測試與驗證方式

- 單元（`tests/web/stores`）：無篩選、關鍵字、類型三種情況下，`getReport`（證據頁）與 `exportReport` 收到的 `evidenceKind`／`evidenceQuery` 相同；debounce 期間按匯出，送出的是已套用值。
- 單元（`tests/storage`）：同一份合成週報，無篩選輸出 4 筆且沒有篩選說明；帶關鍵字輸出 1 筆並標示 1／4；期間、專案、`totals` 與檔名在兩種情況下相同。
- e2e（`tests/e2e/work-intelligence.spec.ts`）：照 issue 的四步驟重現。在證據分頁搜尋後切回總覽，chip 仍在；匯出選單 header 與預覽對話框顯示 1／4；按清除後預覽與 Markdown、JSON 下載都回到 4 筆。
- 版面：1440／960／375 三種寬度，中英文各一次。chip 列與選單 header 在 375 px 要能換行，不產生水平捲動；亮暗主題各看一次。

#### 與 #659 的關係

無相依。#659 把這張列在「純前端行為」。第 1–3、5 點只動 `apps/web`。第 4 點動 `report-builder.ts`／`report-service.ts`，不涉及任何階段的 schema、投影或查詢契約；階段 5 搬動檔案位置時只會有路徑上的合併衝突。不需要等。

#### 風險或待決問題

- 第 4 點是否納入首版。只做前端也能滿足驗收，但交出去的檔案仍看不出證據是部分。建議納入。
- 是否要在匯出當下提供「這次改用完整證據」的選項（選單變成格式 × 範圍四項）。驗收寫的是「清除限制或明確選擇完整範圍」擇一即可，首版建議只做清除，避免選單變長。
- 報告切換期間或專案時，證據篩選目前會保留。保留比較符合「同一組條件看不同期間」的用法，但 chip 必須持續顯示，否則又回到原問題。
- 英文字串約長 1.5 倍，選單 header 需要確認在 `align="end"` 的窄選單內不被截斷。


~~~

## 主會話裁定（優先於設計原文）
- 先載入 `worklog-ui`、`worklog-web-code-style`、`worklog-code-layout`、`worklog-backend`。
- 設計第 1–5 點都做；第 6 點不做（篩選不進網址）。
- 基準已把證據搜尋改成涵蓋同一筆紀錄的全部事件與檔名（#638），所以有關鍵字時「符合」的筆數可能多於沒有關鍵字時同一批紀錄列出的筆數。先查清楚 matched 與 total 各代表什麼，說法不得讓使用者看到「符合 5／共 4」；必要時只說「已依…篩選，列出 N 筆」。
- Markdown 的新句子跟著既有的報告文字語言機制走，不另做語言判斷；#626 不在本任務。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；apps/web、apps/server 測試與報告相關 storage、apps/mcp 測試；`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S` 一次（不改登記檔，列差異）；相關 e2e（`--trace off`）。
- 新測試要能在 Node 24 與 Windows 跑；不用固定埠、不量牆鐘時間；路徑比對用既有工具。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 使用者文件、`docs/releases/1.8.0-notes.md`（中英各一條）與 `CHANGELOG.md` 照現有格式更新；介面文字中英都要，繁中不用敬語。
- 一個 issue 一個提交，每個都能建置並過型別。訊息說明根因、式子與成本，寫「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：上面的設計原文（主會話的 issue 分類把這幾張列為獨立項目，不屬 Phase 2–4）；工作記錄查詢 S/wi-q/s-evfilter.out；盤點 S/redesign/research-p2-prestart-inventory.md。
不做前例研究：設計原文已由顧問對照過程式與前例，這輪只實作。

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/w1-evidence-scope`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 匯出前的證據篩選 回報」：起訖 SHA；逐張 issue 的重現與結果；驗收清單逐條對照；和設計原文不一致之處；介面改動全文；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
