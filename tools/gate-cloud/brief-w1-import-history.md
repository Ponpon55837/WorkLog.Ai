# 任務：資料備份頁：重看最近的匯入結果（#575，雲端）

輪次：w1-import-history 第 1 輪｜產品改動：有

不變式範圍：單點（讀既有的本機稽核列；匯入規則與寫入的專案資料不變）

共用狀態：無（稽核列在匯入交易內寫一次，之後只讀；多行程只會多出新的列）

欄位讀者：只在既有 JSON 欄位多寫 `changed`、`backedUp`；用 `git grep -nE "project_data_import_audits|remapped_paths_json|SELECT \\*" -- packages apps tests` 逐一處置

基準：2f5c64f963bdede52e8a00074f71c10a40d1add1
分支：claude/w1-import-history（從 origin/claude/exit-p2-b3-r1 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上逐條重現 issue 的現象；重現不了就停下回報。設計原文寫在較早的版本上，和現在的程式或下面的裁定不一致時，以現在的程式與裁定為準，並在回報列出每一處不一致。

### #575 驗收清單
- [ ] 用合成 JSON 驗證成功匯入、確認送出的同一份檔案全數略過、含衝突但其他資料成功寫入。歷程顯示的可用數字與匯入實際結果一致。只預覽、取消或交易失敗不應當成已提交匯入。
- [ ] 離開頁面、重新載入、重啟服務後，最近匯入仍可讀。顯示順序穩定、有讀取上限，可處理空歷程和部分舊欄位未記錄。
- [ ] 測試舊版陣列、現行物件與無法讀取的稽核資料。舊欄位缺失時顯示「未記錄」，仍可讀其他列。API 僅回白名單的匯入時間及彙總欄位，匯出可攜式專案 JSON 不含這份本機歷程。
- [ ] 用「匯完先去專案頁」「隔天核對哪批資料有衝突」兩個流程驗收，應能不重新匯入、不查 SQLite，就找回結果。如果舊資料可靠度不足，先顯示近期匯入時間及確定的計數，延後細項與任何備份對應。

### #575 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 建議做法（顧問設計，已對照 `2ab4231d` 的程式碼）

**現況**：每次已提交的匯入都會在 `project_data_import_audits` 留一列（`packages/storage/src/project-data-transfer.ts:2952-2977`），但整個程式碼裡沒有任何讀取它的地方。Web 的結果只存在 Pinia store 的 `importResult`（`apps/web/src/stores/project-data-transfer.ts:58`），離頁就清掉。所以這張卡是補一條唯讀查詢與一個顯示區塊，不需要 migration。

**稽核列裡實際有什麼**

| 欄位 | 內容 | 舊資料 |
| --- | --- | --- |
| `imported_at` | 匯入時間 | 都有 |
| `additions_json`／`skipped_json`／`conflicts_json` | 依資料表的筆數 | 都有 |
| `remapped_paths_json` | 現行是物件：`strategy`、`updates`、`keptLocal`、`renumbered`、`replacedLocal`、路徑轉換計數 | 初版是計數陣列，沒有策略與更新數 |
| `source_digest` | 來源檔雜湊 | 都有，不對外 |

沒有記錄的：是否真的寫入（`changed`）、是否建立匯入前備份。

**儲存層：新增一個唯讀查詢**

`ProjectDataTransferService.listImportHistory(limit = 10)`：

```sql
SELECT imported_at, source_digest, additions_json, skipped_json, conflicts_json, remapped_paths_json
FROM project_data_import_audits
ORDER BY imported_at DESC, id DESC
LIMIT ?
```

- 明列欄位、固定上限（最多 10）、排序鍵尾端是唯一的 `id`，既有索引 `idx_project_data_import_audits_imported_at` 可用。讀 `limit + 1` 列，只用來算下面的 `sameSourceAsPrevious` 與 `hasOlder`。
- 每列各自解析，一列壞掉不影響其他列。回傳型別（`packages/core`）：

```ts
interface ProjectDataImportHistoryItem {
  importedAt: string;
  strategy: ProjectDataImportStrategy | null;          // null = 未記錄
  additions: ProjectDataCounts;
  skipped: ProjectDataCounts;
  conflicts: ProjectDataCounts;
  updates: ProjectDataCounts | null;                    // null = 未記錄（初版格式）
  keptLocal: ProjectDataCounts | null;
  renumbered: ProjectDataCounts | null;
  replacedLocal: ProjectDataCounts | null;
  changed: boolean | null;                              // null = 未記錄
  sameSourceAsPrevious: boolean;                        // 和上一次匯入的 source_digest 相同
  unreadable?: true;                                    // JSON 解析失敗，只剩時間可信
}
```

- 白名單：計數物件只保留 key 屬於 `PROJECT_DATA_TABLES`、值為非負整數的項目。`source_digest`、稽核列 id、路徑轉換明細都不回傳。`sameSourceAsPrevious` 在 server 端比對後只回布林值，回答 issue 的「是否只是重送同一批資料」。
- `remapped_paths_json` 是陣列時視為初版格式：`strategy`、`updates` 等回 `null`。

**寫入端的小補充（不需 migration）**

在現有的 `remapCounts` 物件多寫 `changed`（即 `planWritesData(plan)`）與 `backedUp: boolean`。只記布林值，不記備份檔名：備份可能已被輪替刪除，issue 也要求不顯示猜測的備份連結。舊列沒有這兩個 key，讀取時回 `null`。

**REST**：`GET /api/import/history` → `{ items: ProjectDataImportHistoryItem[]; hasOlder: boolean }`，掛在 `apps/server/src/routes/system.ts` 現有匯入路由旁。不開 MCP operation。

**Web**

- 新元件 apps/web/src/components/domain/ImportHistoryDisclosure.vue（新檔），放在 `BackupSection.vue` 的匯入區塊下方，用 `UiDisclosure`，標題「最近匯入」，預設收合。`BackupSection.vue` 已有 934 行，不把邏輯加進去。
- Pinia Colada query，key `["import-history"]`；匯入 mutation 成功後 invalidate。重新整理、離頁再回來、重啟服務後都從資料庫讀。
- 每筆一列：時間、策略（「只新增」／「較新者優先」／「未記錄」）、新增／更新／保留本機／略過／衝突的合計。`changed === false` 標「沒有寫入任何資料」；`changed === null` 時不下結論，只顯示數字。`sameSourceAsPrevious` 標「和上一次是同一份檔案」。展開後顯示依資料類型的計數，沿用結果畫面現有的資料表標籤。
- `null` 一律顯示「未記錄」，不顯示 0。空歷程顯示一句說明；`hasOlder` 時註明「只顯示最近 10 次」。

#### 影響範圍

- `packages/storage/src/project-data-transfer.ts`、`store.ts`（轉接方法）、`packages/core/src/index.ts`（型別）
- `apps/server/src/routes/system.ts`
- apps/web/src/components/domain/ImportHistoryDisclosure.vue（新檔）（新）、`BackupSection.vue`、`apps/web/src/api/client.ts`、`apps/web/src/stores/project-data-transfer.ts`（invalidate）、`i18n/locales/*.json`
- `docs/user-guide.md`「備份、匯出與匯入」把「離開這個分頁後結果會清除」改寫；`docs/rest-api.md`

#### 測試與驗證方式

- `tests/storage/project-data-transfer.test.ts`：成功匯入、同一份檔案重送（全數略過、`changed: false`、`sameSourceAsPrevious: true`）、含衝突但部分寫入。歷程數字和 `importProjectData` 的回傳逐欄相等。只預覽、取消、交易失敗後歷程筆數不變（既有測試已確認失敗時稽核為 0 列）。
- 直接寫入三種稽核列：初版陣列、現行物件、損毀 JSON。確認分別得到 `null` 欄位、完整欄位、`unreadable`，且其他列照常回傳。
- 匯出的可攜式 JSON 不含歷程（`tests/storage/project-data-coverage.test.ts` 已把這張表列為非專案資料，補一條匯出內容斷言）。
- REST：回應 JSON 不含 `source_digest`、id 或任何路徑。
- e2e（`tests/e2e/large-import.spec.ts` 或新檔）：匯入 → 前往專案清單 → 回到資料備份 → 展開「最近匯入」看到同一組數字；重新載入後仍在。

#### 與 #659 的關係

- 不依賴任何投影，讀的是一張非專案資料表，階段 0 到 3 都不影響它。查詢照階段 0 的契約寫（不用 `OFFSET`、不用 `SELECT *`、排序鍵尾端唯一），不會進 lint 的允許清單。
- **階段 4 會改匯入**（記錄版本、匯入排序）。寫入端那兩個 key 和階段 4 動的是同一個函式，容易衝突。建議：唯讀查詢、REST 與 Web 可以在 main 解凍後先做；`changed`／`backedUp` 兩個 key 併進階段 4 的匯入 PR，或在階段 4 開工前先合。階段 4 若新增處置類別（例如依版本判定的更新），同一個 PR 把它加進稽核與這個型別。
- 階段 5 會把 `project-data-transfer.ts` 搬到 `platform` 資料夾，屬於單純搬移。

#### 風險或待決問題

- **舊列無法判斷是否寫入**。可以用「新增與更新合計為 0」推定只略過，但初版格式沒有更新數，推定不可靠。建議不推定，顯示「未記錄」。
- 稽核表沒有清理機制，會隨匯入次數成長。每次只讀 10 列不受影響，是否保留上限另議。
- `db:restore` 之後歷程會變成備份當時的內容，這是整份還原的正常結果，在手冊寫一句即可。
- 首版要不要同時顯示「這次匯入前建立了備份」：有 `backedUp` 之後可以顯示布林值，但不連到檔案。


~~~

## 主會話裁定（優先於設計原文）
- 先載入 `worklog-ui`、`worklog-web-code-style`、`worklog-code-layout`。
- 只驗深色主題：淺色主題即將移除，設計原文提到亮暗兩套的地方只做深色，不要為淺色加任何樣式。
- 介面即將整體重塑，所以邏輯放在純函式與獨立元件、樣式從簡並只用既有 token，不調整周圍版面。
- 也載入 `worklog-backend`。
- 不加 migration、不加資料表欄位、不開 MCP 操作。`changed` 與 `backedUp` 兩個布林值這次一起寫入，動 `project-data-transfer.ts` 的地方越少越好（別的工作之後會改同一個函式）。
- 舊列沒有的值一律顯示「未記錄」，不推定、不顯示 0。
- 新查詢只在這個頁面讀，不進工作量帳本；用查詢計畫測試確認走既有索引、沒有整表排序。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；storage 的 project-data 相關、apps/server、apps/web 測試；相關 e2e（`--trace off`）。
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
依據：上面的設計原文（主會話的 issue 分類把這幾張列為獨立項目，不屬 Phase 2–4）；工作記錄查詢 S/wi-q/s-importhist.out；盤點 S/redesign/research-p2-prestart-inventory.md。
不做前例研究：設計原文已由顧問對照過程式與前例，這輪只實作。

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/w1-import-history`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 最近匯入 回報」：起訖 SHA；逐張 issue 的重現與結果；驗收清單逐條對照；和設計原文不一致之處；介面改動全文；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
