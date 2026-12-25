# 任務：匯出得了的檔就匯得回來（雲端，#733）

輪次：export-row-limit 第 1 輪｜產品改動：有

不變式範圍：單點（一條規則：可攜式匯出只寫一個檔，在同一個寫檔函式裡判斷）

共用狀態：無（不加欄位、不改資料格式）

欄位讀者：不增減欄位；`git grep -nE "export_too_large|payload_too_large|MAX_PROJECT_DATA_ROWS|MAX_PROJECT_IMPORT_BYTES|writeProjectDataExport|SELECT \*" -- packages apps` 列全。

基準：78e9411f5cd86fe752312747dc6e4c706585c9a2（GitHub 分支 claude/backend-redesign-1.8）。從它開分支 claude/export-row-limit，只推這個分支。
S/ 與 redesign/ 的檔案你讀不到，需要的都寫在這裡。

不屬 Phase 2–4。使用者 2026-12-26 核准排入 1.8.0，並要求「記得一樣按照規則來 記得規格」。

## 規格
不變式：匯出成功 ⇒ 同版本匯入不會因為大小或筆數拒絕這個檔。
```
可匯回(檔) ⟺ 位元組(檔) ≤ B ∧ Σ_表 列數(表) ≤ R
B = MAX_PROJECT_IMPORT_BYTES（256 MiB），R = MAX_PROJECT_DATA_ROWS（200,000，所有表合計）
```
- 匯入端現況：`packages/schema/src/index.ts` 的 `checkProjectDataBundleSummary` 用合計列數；每表另有同值的上限，由合計涵蓋。
- 匯出端現況：`packages/storage/src/project-data-export-stream.ts` 的 `ExportFileWriter` 邊寫邊數位元組，超過就丟 `export_too_large` 並刪檔；沒有數列數。
- 做法：在同一處邊寫邊數列數，R 直接引用匯入端的常數，不寫第二份數字。計數跨主檔與側檔（工作記錄之後的表先寫側檔）合計。不另外查資料庫，不加新機制，成本 O(1) 每列。
- 丟錯時要分得出是大小還是筆數，但沿用現有錯誤代碼與 413；訊息由一處產生。
- 使用者看到的句子（中文語氣用「你」、不用行話，英文對應）：
  - 筆數：「資料超過 200,000 筆，匯出的檔案會無法匯入。請改為一次匯出一個專案，或用整份備份。」
  - 大小：「檔案超過 256 MiB，匯出後會無法匯入。請改為一次匯出一個專案，或用整份備份。」
  - 只匯出單一專案時，不再建議「一次匯出一個專案」。
  - 整份備份的說明若提到還原，要說會取代目的地的資料，不會合併。
- 網頁現況：`payload_too_large` 只顯示「資料超過可處理大小。」（`apps/web/src/utils/format.ts`），看不出該怎麼做；改成顯示上面的句子，其他用到這個代碼的地方（匯入太大）不可變成匯出的句子。
- CLI（`apps/server/src/cli-core.ts` 的 `writePortableExport`）現在寫完才比位元組；改成和 REST 同一條路，寫到一半就停，不留檔案，也不覆蓋既有檔案。
- 沒超過時，匯出檔逐位元組和之前相同（時間欄位除外）。

## 主會話已盤點的匯入端上限（逐條查證，結論寫進回報）
| 上限 | 值 | 匯出端現況 |
|---|---|---|
| 檔案 | 256 MiB | REST 邊寫邊擋；CLI 寫完才擋 |
| 所有表合計列數 | 200,000 | 沒擋（本任務） |
| 每個值的長度 | 2,000,000 字元 | 不確定：寫入端是否保證不可能超過 |
| 單列大小 | 32 MiB | 不確定：各欄上限加總是否可能超過 |
| JSON 巢狀層數 | 100 | 不確定 |
| 版本號 | schemaVersion ≤ 100 | 目前 77，不會超過 |
「不確定」的三項：列出每個欄位在寫入時的上限並推算最大值。能超過的附最小反例；不可能超過的寫出式子。要多改產品才能修的先回報，不自己擴大範圍。

## 前例
不做前例研究：理由：做法沿用本專案同一函式已有的位元組上限，外部常見處理已由主會話查過，如下。
- 本專案 1.6.48（提交 efbd48fa）建立位元組上限與邊寫邊數的做法，沿用它。
- 匯入上限造成匯出檔匯不回去，在其他產品也有，常見處理是請使用者分開匯出；這裡在匯出當下就說明，不等到匯入。

## 完成條件
- 先在基準看到紅，再修：剛好 R 列可匯出並匯回；R+1 列被拒、不留主檔與側檔；全部專案超過而單一專案沒超過時，單一專案可匯出。
- 測試不可真的建 20 萬筆才跑得完的慢測試；上限用參數或直接對寫檔類別測，產品值另有一支斷言確認匯出與匯入用同一個常數。
- 分支覆蓋：側檔裡超過、主檔的工作記錄裡超過、只差一列。
- 錯版至少 6 個，全部變紅：用 `>=`、漏算側檔、漏算主檔、逐表而非合計、寫第二份常數、超過後留檔。
- REST、CLI、內建備援（沒有背景子行程時）、背景子行程四條路各一支測試；網頁一支元件測試與一支 e2e（匯出與匯入各自的句子）。
- 未超過時的匯出位元組比對；`node apps/server/bench/project-transfer.bench.mjs --check` 改前改後各三次，時間與記憶體沒有變差。
- 不改帳本、上限與基準檔；`pnpm test:work` 有變就回報。
- `pnpm build`、`typecheck`、`lint`、`format:check`、`node scripts/check-unused-exports.mjs` 都是 0；schema、storage、server、web、desktop-core 整套與 tests/mcp/mcp-language.test.ts 通過；Node 24.24.0 跑新測試。
- 文件：docs/user-guide.md（匯出）、docs/rest-api.md、docs/releases/1.8.0-notes.md、CHANGELOG 中英文。

### #733 驗收清單
- [ ] 剛好 200,000 列可以匯出，也能再匯入；200,001 列匯出被拒絕，不留檔案 → 完成條件第 1、2 條
- [ ] 全部專案超過、單一專案沒超過時，單一專案仍可匯出 → 完成條件第 1 條
- [ ] REST、CLI、網頁顯示同一個原因，中英文都有 → 規格的句子與完成條件第 5 條
- [ ] 未超過時匯出的位元組與之前完全相同 → 完成條件第 6 條
- [ ] 匯入端其他上限逐條列出，匯出端會不會超過各有結論 → 盤點表的三項不確定

## 四個自查問題（逐題回答，附檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md 的內容（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。主會話依據：S/wi-q/q-export-rows-a.out、S/wi-q/q-export-rows-b.out。
先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`。

## 資源與固定規則
- 資源：可跑測試：從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，整套放背景。
- 只推 claude/export-row-limit；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。被拒的操作不繞過，回報即可。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。
- 提交訊息英文，寫根因、式子、成本，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 匯出上限 實作回報」：起訖 SHA 與每個提交；修前紅；錯版表；上限盤點表（含三項不確定的結論）；前後量測；改過的既有期望值與理由；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
