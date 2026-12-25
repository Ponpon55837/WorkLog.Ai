# 匯入不套用過期的延後：規則、模型與修正檔

基準 `6132d54dc06164c3b3de9e9937503ad32c00eedb`。這裡只有模型、原型與修正檔，沒有改產品。

## 規則

```text
merge(L, F) = L          這台電腦有那一列（同 ID，或同一組 專案＋類型＋來源）
            = visible(F) 這台電腦沒有
hidden(L)   = L.source_revision = 目前版本 ∧ (L.state = hidden ∨ (L.state = snoozed ∧ L.snoozed_until > 現在))
```

一列偏好是「這台電腦的使用者對他看到的版本做的選擇」，`state` 離開 `source_revision` 就沒有意義。現在的程式（`project-data-transfer.ts:195`）只留 `state` 與 `snoozed_until`，`source_revision`、`revision`、`updated_at` 換成檔案的，等於把舊選擇改貼到新版本。

## 入口對照表

行號為基準上的位置，未標目錄者在 `packages/storage/src/`。

| 入口 | 判斷用什麼 | 存下什麼 |
| --- | --- | --- |
| 延後、隱藏、恢復（`attention-service.ts:211`） | 目前版本＝送來的版本，且 `revision`＝預期值 | 整列：目前版本、狀態、到期、`revision+1`、現在 |
| 讀取判斷（`attention-service.ts:163`） | 版本相等，且隱藏或未到期 | 不寫 |
| 匯入新增 | 本機沒有同 ID，也沒有同一組鍵 | 檔案的列，狀態改為可見 |
| 匯入 `merge`，同 ID 不同內容 | 比 `updated_at` | 不寫，但較新的檔案列報成 `newer_content` 衝突 |
| 匯入 `newer-wins`，同 ID 且檔案較新 | 比 `updated_at` | **混合列**：本機的狀態與到期＋檔案的版本、`revision`、時間（本題） |
| 匯入，不同 ID 同一組鍵 | 唯一鍵 | 不寫，但報成 `unique` 衝突，重匯仍在 |
| 匯入時決定換 ID（`project-data-decision-sets.ts:301`） | 同文字的第 k 筆 | 只改 `source_id`；版本含舊 ID，所以不再適用 |
| 匯入改寫時間寫法（`stored-time-hashes.ts:191`） | 寫法還原後是否為目前版本 | 只對剛新增的列；它們都是可見，沒有作用 |
| 舊資料升級（`schema-migrations.ts:670`、`:846`） | 升級前版本相等且不是可見 | 升級後的目前版本；本來就過期的不動 |
| 還原備份 | 不看這張表 | 整個資料庫一起換，選擇與內容同時回去 |
| 匯出（`project-data-export.ts:390`） | 專案 | 不寫；原樣帶出 |
| 刪除來源（觸發器，`schema-migrations.ts:1730-1746`） | 類型＋來源 ID | 刪列；`outstanding` 與 `metadata` 沒有觸發器，來源是專案 |
| 永久刪除專案 | 外鍵 `ON DELETE CASCADE` | 刪列；`project-deletion-service.ts:278` 只計數 |
| 刪除知識頁（`knowledge-page-deletion-service.ts:54`） | 同上的觸發器 | 只計數 |

查全的方法：`git grep -n "attention_preferences" 6132d54d -- packages apps`，加上以表名變數讀寫的 `git grep -nE '(FROM|INTO|UPDATE) \$\{table\}' 6132d54d -- packages/storage/src`。唯一的 `SELECT a.*` 在 `attention-service.ts:163`。

## 檔案

| 指令 | 內容 |
| --- | --- |
| `node model.mjs [--trace]` | 廣度優先走完所有可達狀態，兩種正確規則與 15 個錯版；`--trace` 印出最短反例 |
| `node histories.mjs [段數] [步數] [種子]` | 兩個真實儲存層的隨機歷史，和只由使用者動作寫成的真值比對 |
| `node cases.mjs` | 具名情境，含同類表與刪除後的殘列 |
| `git apply fix.patch` | 建議的產品修正與測試 |

先執行 `pnpm install --frozen-lockfile` 與 `pnpm build`。`WI_STORAGE=<別處>/packages/storage/dist/index.js` 可以改跑套用修正檔後建置的版本。`histories.mjs` 與 `cases.mjs` 在基準上會以 1 結束，這是預期的。工作紀錄的 ID 是隨機的，所以同一種子的「SAME REVISION」筆數會變。

模型範圍：兩台電腦、一個來源（一種由較新的取代，一種是兩邊聯集）、兩個版本、兩次使用者動作、一次時間前進、每台一份可重複使用的檔案、各升級一次。模型假設不同內容一定有不同版本；真實的未結項版本不滿足這點，見下。

## 限制

- **版本雜湊會相撞**：未結項的版本是「筆數、最晚更新、最大 ID」加上最晚完成時間（`attention-service.ts:418`）。先關掉一筆，再匯入一筆較舊、沒看過的，三個值都不變，整個提醒仍被藏著。這和合併規則無關，修正檔不處理。`cases.mjs` 的 REVISION 可重現（必要時會改一個合成 ID，讓最大 ID 落在該落的地方）。
- 預覽之後、確認之前改了同一筆偏好，匯入回 `import_plan_changed`，重新預覽即可。
- 檔案裡進行中的請求不帶入，它的可見偏好列仍會新增；沒有來源，不影響任何讀取。
- 決定被換成檔案的 ID 時，隱藏失效而重新出現；方向是多看一次。
