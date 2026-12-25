# 任務：工作詳情：驗證修改紀錄看得出缺口新增與移除（#587，雲端）

輪次：w1-gap-history 第 1 輪｜產品改動：有

不變式範圍：單點（只決定歷程列怎麼顯示；儲存與回傳格式不變）

共用狀態：無（純函式加一個展開區；沒有共用狀態）

欄位讀者：不增減欄位；用 `git grep -nE "verificationHistory|VerificationUpdateRecord|SELECT \\*" -- packages apps tests` 核對兩側 gaps 在現在的讀取裡仍然回傳

基準：2f5c64f963bdede52e8a00074f71c10a40d1add1
分支：claude/w1-gap-history（從 origin/claude/exit-p2-b3-r1 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上逐條重現 issue 的現象；重現不了就停下回報。設計原文寫在較早的版本上，和現在的程式或下面的裁定不一致時，以現在的程式與裁定為準，並在回報列出每一處不一致。

### #587 驗收清單
- [ ] 修改紀錄在確有缺口變動時，顯示新增的項目與從記錄移除的項目，並維持既有狀態、摘要、時間和來源。合成例應清楚指出新增 Windows 桌面端、移除 Safari 真實用戶端。從記錄移除只代表該欄位的變動，語句應保留補驗、修正描述或範圍變更等可能。
- [ ] 能辨認舊資料省略 `gaps`（未填報）、明列空清單、以及有缺口的差異。兩側缺口相同時維持簡潔列；只有摘要改動、缺口從空清單變省略、以及失敗且有缺口的狀態也有可理解的結果。沿用既有歷程讀取與資料格式。
- [ ] 用 Web 與 Agent 各產生一次更新，核對畫面與詳情回傳一致。測試換行與 Markdown／HTML 字樣、長缺口及多筆歷程，確認展開後能用鍵盤讀取，亮暗主題都清楚。
- [ ] 比較兩種補驗追溯情境，確認使用者能在歷程中指出哪些範圍變了。如果逐項差異在長紀錄中太占空間，先採可展開的「變更前／後」明細。歷史資料缺少原值時，顯示未填報。

### #587 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 建議做法（顧問設計，已對照 `2ab4231d` 的程式碼）

**現況**：資料已經齊全，只差顯示。

- 寫入：`insertVerificationUpdate`（`packages/storage/src/session-record-service.ts:304-325`）把更新前後的整個 `VerificationSummary` 存進 `previous_json`、`resulting_json`，包含 `gaps`。
- 讀取：Web 的 Session 詳情與 MCP 的 `verificationHistory` 欄位都回 `VerificationUpdateRecord { previous?, resulting }`，兩邊是同一個 mapper。
- 顯示：`SessionPanelActivity.vue:345-372` 每列只畫「前狀態 → 後狀態」與 `resulting.summary`，沒有讀 `gaps`。

所以這張卡只改 Web，不改儲存層、REST、MCP 與資料格式。

**一、差異計算放在純函式**

新增到 `apps/web/src/utils/status.ts`（`hasVerificationGaps` 旁）或獨立的 `utils/verification-history.ts`：

```ts
type GapDeclaration = "undeclared" | "none" | "listed";   // 省略 gaps／[]／有項目

interface VerificationGapChange {
  before: GapDeclaration;
  after: GapDeclaration;
  added: string[];      // 只在 resulting
  removed: string[];    // 只在 previous
  changed: boolean;     // added、removed 非空，或 before !== after
}

function verificationGapChange(entry: VerificationUpdateRecord): VerificationGapChange
```

- 比對用去頭尾空白後的完整字串。儲存層已經把 `" A 未測 "` 與 `"A 未測"` 視為相同，這裡採同一規則，順序不同不算變動。
- `entry.previous` 整個不存在（歷史資料 `previous_json` 為 NULL）時，`before` 為 `undeclared`。
- 三態分開：`gaps` 省略是「未填報」，`[]` 是「明列沒有未驗證範圍」，兩者之間的轉換算變動，但 `added`、`removed` 都是空的。

**二、歷程列的呈現**

- `changed === false`：維持現在的單行，不多佔空間。
- `changed === true`：在摘要下方加一行可展開的摘要，用原生 `<details>`／`<summary>`（鍵盤與螢幕閱讀器直接可用）：
  - 摘要行：「未驗證範圍：新增 2 項、移除 1 項」。只有宣告狀態改變時顯示「未驗證範圍：由『未填報』改為『無』」這類句子。
  - 展開後兩個清單，各有文字標題「新增」「從記錄移除」，項目前用 `+`／`−` 符號加文字，不只靠顏色區分；顏色用既有的語意色 token，亮暗主題都走同一組。
  - 「從記錄移除」標題下固定附一句說明：「可能是已補驗、改寫描述，或範圍有調整。」不寫成「已驗證」。
  - 狀態離開「通過／失敗」而使缺口一併被清掉時（儲存層的既有行為），說明改為「狀態改變後不再記錄未驗證範圍。」
- 文字用一般插值輸出，Vue 會跳脫，Markdown 與 HTML 字樣原樣顯示。樣式加 `white-space: pre-wrap; overflow-wrap: anywhere;`，處理換行與 300 字的長項目（上限來自 `VERIFICATION_GAP_MAX_LENGTH`，每次最多 10 項）。
- `VirtualList`（`apps/web/src/components/VirtualList.vue`）會記錄每列實際高度，展開後高度改變可以處理；`estimate-item-height="72"` 不必改。超過 4 筆才啟用虛擬化的條件不變。
- 失敗且有缺口：照同一套規則顯示。`hasVerificationGaps` 只把「通過且有缺口」稱為部分驗證，歷程這裡不重新定義，只列出項目。

**三、Agent 端的一致性**

MCP 的 Session 讀取已經回 `verificationHistory`（含前後 `gaps`）。驗收要求「畫面與詳情回傳一致」，做法是 Web 的差異完全由這份資料推導，不另存、不在 server 另算。測試以同一筆紀錄的 MCP 回傳餵給 `verificationGapChange`，結果要和畫面相同。

**四、i18n**

`session.*` 新增：未驗證範圍變動摘要（新增／移除筆數）、「新增」、「從記錄移除」、兩句說明、三態名稱（未填報／無／有項目）。`zh-TW.json` 與 `en-US.json` 同步；沿用既有的 `session.verificationGaps`（「未驗證範圍」）用語。

#### 影響範圍

- `apps/web/src/utils/status.ts` 或新的 `utils/verification-history.ts`
- `apps/web/src/components/domain/SessionPanelActivity.vue`（範本與樣式）
- `apps/web/src/i18n/locales/zh-TW.json`、`en-US.json`
- `docs/user-guide.md`（Session 詳情的 Verification 修改紀錄）
- 不動：`packages/storage`、`packages/core`、`apps/server`、`apps/mcp`

#### 測試與驗證方式

- `tests/web/utils/verification-gaps.test.ts`：函式的案例表，包含新增加移除、只新增、只移除、相同（含空白與順序差異）、`undeclared → none`、`none → undeclared`、`previous` 不存在、狀態離開通過後缺口被清掉、失敗且有缺口。
- `tests/web/components/session-verification-gaps.test.ts`：渲染 `SessionPanelActivity`，issue 的合成案例（通過 → 通過，摘要相同，缺口各一項）要出現兩項文字與各自的標題；缺口相同時列的 DOM 和現在一致；含 `<b>`、`**`、換行與 300 字項目時原樣顯示且不撐破版面。
- `tests/e2e/work-intelligence.spec.ts`：用 Web 與 MCP 各更新一次，展開歷程，鍵盤（Tab、Enter／Space）可開合；亮暗主題各截一張圖；WebKit 手機寬度確認不橫向捲動。不需要實體手機驗證。
- `tests/storage/verification-gaps.test.ts` 既有 14 項維持通過，作為「前後資料可用」的基準。

#### 與 #659 的關係

- #659 把 #587 列為範圍外的獨立功能。這張卡不碰後端，main 解凍後可以直接做；若凍結只針對後端程式，也可以提早。
- **需要留意階段 1 的查詢契約第 3 條**（清單與內容分開、稽核的前後快照依 ID 讀取）。若階段 1 把 `verificationHistory` 的 `previous`／`resulting` 從 Session 詳情移成按需讀取，歷程列就拿不到 `gaps`。建議在階段 1 的 PR 註明：驗證歷程的清單檢視保留 `status`、`summary` 與 `gaps`。這三個欄位有明確上限（10 項 × 300 字），不屬於需要拆出去的大型正文。差異計算放在純函式，資料改由別的端點來時不必重寫。
- 與 #579（部分驗證篩選，階段 1 關閉）互不影響。

#### 風險或待決問題

- **改寫描述會同時出現一筆新增與一筆移除**。不做字串相似度配對，避免把兩件不同的事誤判成改寫；用「從記錄移除」的說明句涵蓋。
- 歷程很長時每列多一行摘要會增加高度。若實際使用覺得太佔空間，改成只在列尾顯示一個「範圍有變動」標記，點開才看到摘要與明細。
- 複製 Session 為 Markdown（`utils/session-markdown.ts`）目前只輸出最新缺口，不含歷程。是否一併輸出不在這張卡的範圍。
- 匯入自其他電腦的歷程列格式相同（`session_verification_updates` 會匯出 `previous_json`、`resulting_json`），不需要特別處理。


~~~

## 主會話裁定（優先於設計原文）
- 先載入 `worklog-ui`、`worklog-web-code-style`、`worklog-code-layout`。
- 只驗深色主題：淺色主題即將移除，設計原文提到亮暗兩套的地方只做深色，不要為淺色加任何樣式。
- 介面即將整體重塑，所以邏輯放在純函式與獨立元件、樣式從簡並只用既有 token，不調整周圍版面。
- 開工先確認目前詳情讀取仍帶 `previous.gaps` 與 `resulting.gaps`；若已改成按需讀取，停下回報，不自行加端點。
- 驗收清單最後一項「比較兩種情境」用兩筆合成歷程的瀏覽器測試與截圖回答。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；apps/web 測試全套；`tests/storage/verification-gaps.test.ts`；相關 e2e（`--trace off`）。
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
依據：上面的設計原文（主會話的 issue 分類把這幾張列為獨立項目，不屬 Phase 2–4）；工作記錄查詢 S/wi-q/s-gaphist.out；盤點 S/redesign/research-p2-prestart-inventory.md。
不做前例研究：設計原文已由顧問對照過程式與前例，這輪只實作。

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/w1-gap-history`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 驗證修改紀錄 回報」：起訖 SHA；逐張 issue 的重現與結果；驗收清單逐條對照；和設計原文不一致之處；介面改動全文；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
