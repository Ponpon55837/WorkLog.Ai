# 任務：知識頁：下載所選版本的 Markdown，附段落來源（#586，雲端）

輪次：w1-page-markdown 第 1 輪｜產品改動：有

不變式範圍：單點（匯出內容只來自所選的那一版；報告匯出的輸出一字不變）

共用狀態：無（讀取沿用既有查詢；點擊當下就固定版本，沒有新的共用狀態）

欄位讀者：不增減資料欄位；用 `git grep -nE "reportMarkdownText|filenamePart|knowledge-pages|SELECT \\*" -- packages apps tests` 核對

基準：2f5c64f963bdede52e8a00074f71c10a40d1add1
分支：claude/w1-page-markdown（從 origin/claude/exit-p2-b3-r1 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上逐條重現 issue 的現象；重現不了就停下回報。設計原文寫在較早的版本上，和現在的程式或下面的裁定不一致時，以現在的程式與裁定為準，並在回報列出每一處不一致。

### #586 驗收清單
- [ ] 建立頁名、段落順序、正文和來源各有不同的兩個版本。分別在現行與歷史畫面下載，檢查 UTF-8、段落、版本與引用都對應所選內容。歷史版本的文件不混入後續版本才出現的段落或來源。
- [ ] 覆蓋已作廢或無法讀取的來源、只有部分來源名稱可見、含 Markdown 特殊字元或 HTML 字樣的標題／正文、沒有可匯出的空白頁，以及點擊下載後立即切換版本。匯出內容能辨認原始引用，檔名不採用路徑字元。
- [ ] 固定比較「交給同事」與「附到專案文件」兩個情境，確認直接下載能少掉手動整理步驟，且能從匯出檔指出版本與段落來源。若額外查來源名稱的成本太高，先保留已存引用識別碼及可讀的段落內容，再評估要不要加名稱。
- [ ] 1.7.16 的合成自檢確認現有段落輸出保留中文、清單順序與引用識別碼。另跑既有知識頁 Web 和儲存層測試，共 78 項通過。新增下載動作另以瀏覽器測試驗證。

### #586 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 建議做法（設計草稿，基準 `2ab4231d`）

##### 現況

- 知識頁面板用 `shownVersion` 記錄正在看的歷史版本，`shown` 從已載入的 `versions` 找那一版，找不到時**退回目前版本**（`components/domain/KnowledgePagePanel.vue:42-45`）。閱讀時這樣沒問題，下載時不能沿用，否則會交出標示錯誤的版本。
- `GET /api/knowledge-pages/:id/versions` 一次回傳最新 50 版的完整內容與 `sources`（未作廢來源的 `id`、`title`）（`packages/storage/src/knowledge-page-service.ts:1088-1122`）。面板再把 `reviewSections` 裡的標題併進 `sourceTitles`（`KnowledgePagePanel.vue:56-62`）。也就是說，下載所需的資料畫面上都已經有了。
- 段落正文是純文字，清單以行首的 `- `／`1. ` 表示（`utils/knowledge-page-text.ts:15-16`）。
- 可沿用的元件：`utils/download.ts` 的 `downloadText`、`utils/session-markdown.ts`（在前端組 Markdown 的先例）、後端的 `reportMarkdownText`（`packages/storage/src/report-presentation-export.ts:40-47`，Markdown／HTML 安全文字處理）。

##### 設計

1. **在前端產生，不新增 API**。新增純函式 `utils/knowledge-page-markdown.ts`：

   ```ts
   knowledgePageMarkdown(input: {
     projectName: string; slug: string;
     title: string; question: string;
     version: number; isCurrent: boolean; author: "agent" | "web"; savedAt: string;
     sections: readonly KnowledgePageSection[];
     sourceTitles: ReadonlyMap<string, string>;
   }): { content: string; filename: string }
   ```

   函式只吃傳入的那一版資料，不讀 store，之後換資料來源（見「與 #659 的關係」）不需要改它。
2. **輸出格式**：
   - `# {title}`，接著一段中繼資料清單：專案、版本（歷史版加註「歷史版本，非目前內容」）、作者類型、儲存時間、匯出時間、頁面問題。
   - 每段 `## {heading}`，正文逐行處理：符合清單樣式的行保留 `- `／`{n}. ` 前綴，其餘文字經安全處理後輸出，段落與空行照原樣。`資料不足` 這類資料標記原樣保留。
   - 每段之後是「來源」清單，一筆一行：`` `{sessionId}` — {標題} ``。沒有標題的寫 `` `{sessionId}` — 目前無法讀取（可能已作廢） ``。清單前加一句「標題為匯出當時可見的名稱」。沒有來源的段落不輸出這個清單。
   - 固定文字跟隨介面語言，走 `t()`。
3. **安全文字處理共用一份**：把 `reportMarkdownText` 搬到 `@work-intelligence/core`（Web 已相依 core），storage 改為從 core 匯入，行為不變。前端不要另寫一份規則。
4. **檔名**：`knowledge-page-{slug}-v{version}.md`。`slug` 只保留英數、連字號與 CJK，其餘換成 `-`，規則與 `ReportBuilder.filenamePart`（`report-builder.ts:29-36`）一致，可一併搬到 core 共用。
5. **面板上的入口**：在 `page-panel__actions` 加「下載 Markdown」（`Download` 圖示，`size="sm"`）。
   - 按鈕的 `title`／無障礙名稱帶版本：「下載第 {version} 版的 Markdown」。
   - 比較模式下仍匯出 `shown` 那一版（不是前一版，也不是差異），名稱同樣寫明版本。
   - 點擊當下同步取出「畫面所選版本」的資料並立刻產生檔案，沒有 `await`，所以點擊後馬上切換版本不會影響已產生的內容。
   - 所選歷史版本不在已載入的清單時（例如清單重新載入後該版已不在視窗內），按鈕停用並以 `disabled-reason` 說明「這個版本目前無法讀取，請重新選擇版本」。不可退回目前版本。
   - 頁面沒有任何段落（`version` 為 0 或 `sections` 為空）時停用，說明「這一頁還沒有可匯出的內容」。
   - 完成後 `showToast`。

#### 影響範圍

- 新增 apps/web/src/utils/knowledge-page-markdown.ts（新檔）
- `apps/web/src/components/domain/KnowledgePagePanel.vue`
- `apps/web/src/utils/knowledge-page-text.ts`（匯出清單行的判斷式供新函式使用）
- `packages/core`（搬入安全文字處理與檔名片段函式）、`packages/storage/src/report-presentation-export.ts`、`report-builder.ts`（改匯入來源）
- `apps/web/src/i18n/locales/zh-TW.json`、`en-US.json`
- 文件：`docs/user-guide.md` 的知識頁段落

#### 測試與驗證方式

- 單元（`tests/web/utils/knowledge-page-markdown.test.ts`）：
  - 兩個版本的頁名、段落順序、正文、來源各不相同，分別輸出後互不混入。
  - 中文標題、有序與無序清單、清單編號從非 1 開始。
  - 標題與正文含 `# * _ [ ] ( ) | < >`、`<script>` 字樣、行首 `-`／`=`。
  - 來源有標題、沒有標題、兩者混合、完全沒有來源。
  - 檔名不含路徑字元，`slug` 含 `/`、`..`、空白、emoji 時仍安全。
- 單元（`tests/web/components/knowledge-page-panel.test.ts`）：目前版與歷史版各下載一次，傳給 `downloadText` 的內容對應所選版本；比較模式；空白頁停用；所選版本不存在時停用且不退回目前版本。
- 單元（`tests/storage`）：搬動函式後既有報告匯出快照不變。
- e2e（`tests/e2e/knowledge-reading.spec.ts`）：建立兩個版本的合成知識頁，分別下載，讀回檔案檢查 UTF-8、版本標示與來源識別碼；下載後立刻切換版本，檔案內容仍是點擊當時的版本。
- 版面：面板操作列在 375 px 寬度與英文介面下會換行，不產生水平捲動；亮暗主題各看一次。

#### 與 #659 的關係

沒有新的後端欄位或查詢。#659 把這張列在「獨立功能」。但資料的載入方式會被階段 1 改掉：#532／#655 要把「版本清單」與「單版內容」分開讀取，屆時 `versions` 不再帶 `sections`，`VERSION_HISTORY_LIMIT = 50` 的視窗也會換成游標。

建議排在階段 1 之後。那時下載流程是「依 ID 讀取所選版本 → 交給 `knowledgePageMarkdown`」，純函式與面板入口都不必重做；50 版以外的舊版本也能下載。如果要提前做，純函式與測試可以先完成，只有面板取資料的那幾行在階段 1 需要調整，並且要改成先 `await` 讀取、以版本號核對回應後再下載。

#### 風險或待決問題

- 來源狀態目前只能分辨「有標題」與「沒有標題」，無法區分已作廢、已刪除或屬於已停止追蹤的專案。首版統一寫「目前無法讀取」。階段 2 的 `record_refs` 上線後可以補上確切狀態。
- 是否同時提供「複製 Markdown」。Session 面板有複製、報告有下載與複製。首版建議只做下載，與 issue 一致。
- 把 `reportMarkdownText` 搬到 core 會動到 storage 的匯入，階段 5 也會搬動同一批檔案，需留意合併順序。
- 匯出檔含 Session 識別碼與標題，交給他人前使用者應知情。按鈕說明或文件需寫明匯出內容包含來源標示。


~~~

## 主會話裁定（優先於設計原文）
- 先載入 `worklog-ui`、`worklog-web-code-style`、`worklog-code-layout`。
- 只驗深色主題：淺色主題即將移除，設計原文提到亮暗兩套的地方只做深色，不要為淺色加任何樣式。
- 介面即將整體重塑，所以邏輯放在純函式與獨立元件、樣式從簡並只用既有 token，不調整周圍版面。
- 基準的版本清單已經和單版內容分開讀取，以現在的讀法為準：依版本編號讀到內容，核對回來的就是點擊時那一版才產生檔案；讀取中切換版本，仍下載點擊的那一版。
- 來源標題沿用畫面上已有的資料；不為了標題多加查詢或端點。
- 安全文字處理只留一份，搬到 core 共用（core 測試覆蓋率要維持 100%）。
- 匯出檔含工作記錄識別碼，使用手冊要寫明。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；packages/core、apps/web 測試全套；報告匯出相關 storage 測試；`tests/e2e/knowledge-reading.spec.ts`（`--trace off`）。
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
依據：上面的設計原文（主會話的 issue 分類把這幾張列為獨立項目，不屬 Phase 2–4）；工作記錄查詢 S/wi-q/s-pagemd.out；盤點 S/redesign/research-p2-prestart-inventory.md。
不做前例研究：設計原文已由顧問對照過程式與前例，這輪只實作。

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/w1-page-markdown`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 知識頁下載 回報」：起訖 SHA；逐張 issue 的重現與結果；驗收清單逐條對照；和設計原文不一致之處；介面改動全文；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
