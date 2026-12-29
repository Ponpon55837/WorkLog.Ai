# 同一檔匯第二次又寫一次：根因與入口

基準 `2483ad8be`；行號與下面的「缺陷」都是基準的樣子。

- 缺陷 1（檢查進度）已修：`pageBodyOf` 先問是不是同一版，再看歷史。
- 缺陷 2（更新請求）這裡沒有修，測試留著 `it.fails`。遷移 94 把請求改成一列一筆，答覆寫在那一列上，同一檔再匯一次就不會寫；疊合後改成 `it`。

- 疊合：`p4-reimport-stack-3.diff` 以 `claude/phase4-stack-3` 的 `71d74e134` 為底，`f3cd71f8c` 也直接套得上，測試在 `f3cd71f8c` 上跑過，直接 `git apply --index` 就好，不必先合併本分支。內容是檢查進度、版本先後、同一把鍵重送與它們的測試；`project-data-transfer.test.ts` 的兩處測試資料也改了（頁面文字原本不在任何一版裡，產品不會存出這種頁面）；`tests/helpers/export-of-17.ts` 之後和基準相遇時取 diff 裡這一份（多匯出舊欄位）。
- Windows：`p4-windows-stack-3.diff` 以 `claude/phase4-stack-3` 的 `c1bee3302` 為底，直接 `git apply --index`。測試改成像使用者一樣先對應專案資料夾；`rt-p4-core/world.ts` 刪暫存夾前先關資料庫（本分支沒有這個檔，所以只在 diff 裡）。
- 模型：`node docs/experiments/p4-reimport/p4-reimport.model.mjs`，輸出在 `p4-reimport.model.out`。
- 重現：`tests/storage/knowledge-page-reimport.test.ts`，物件與串流兩條路徑。

不變式：適用對象＝每一張知識頁｜時間點＝任一次匯入完成後，同一檔再匯一次｜正確答案＝新增、更新、衝突都是 0，資料庫內容逐位元組不變。

## 根因

`pageBodyOf`（`project-data-transfer.ts:1234`）先看「這次匯入有沒有補進歷史」，再看「補完之後是什麼」。第一次匯入把歷史補齊，第二次就沒有東西可補，走的分支不同，答案就不同。同一個原因有兩個結果：

1. **檢查進度**。兩邊目前是同一版（版本列 id 相同），檔案另外帶來一份較舊的歷史，並因為來源改過而帶較早的查核時間。第一次走 `history.added.length > 0` 那一支，回答「內容不同，保留本機」，進度不動；第二次才走到 `sharesCurrentVersion`，回答「同一版」，進度推進。
2. **更新請求**。`newest` 只在有補歷史時才有值。第一次知道最新一版是網頁存的，請求算已答覆，清掉；第二次 `newest` 是空的，檔案裡的請求又寫回來。

原先推論的原因不成立：`sharesCurrentVersion` 比的已經是版本列的 id，兩次匯入都回答 true。只把它改成在補完歷史之後判斷，四個進度測試仍然全紅。

正確的公式只看補完歷史之後的狀態，所以匯入一次和兩次的答案相同：

```
同一版 ⟺ id(本機目前的版本) = id(檔案目前的版本)          先問，和有沒有補歷史無關
請求已答覆 ⟺ 最新一版(本機 ∪ 檔案的歷史) 由網頁存 ∧ 它的時間 ≥ 請求的時間
```

## 入口對照表

「進度」是 `covered_through_completed_at`、`covered_through_session_id`（位置）、`reviewed_through_revision`（核對到的修訂）、`review_basis_json`（依據），加上標籤 `checked_through_session_id`。檔名省略 `packages/storage/src/`。

### 匯入

物件（`importProjectData` 收 bundle）與串流（`readProjectDataImportBytes`）在 `ValidatedProjectDataImport` 之後是同一條路，下面各列兩條都適用；差別只有大的欄位先放在暫存檔，由 `hydrateRow` 讀回。

| 入口 | 判斷用什麼 | 存下什麼 | 匯第二次 |
| --- | --- | --- | --- |
| 同一版：`planKnowledgePage` → `PageImport.sameContent`、`settle`（`kind: "same"`） | `pageBodyOf` 說內容相同，而且 `sharesCurrentVersion`；只在 `newer-wins`；檔案的 schema ≥ 72 且有位置；本機沒有要重新列出的 Session | 位置沿本機的 Session 往前走到檔案沒有作保的第一個；修訂同理；依據換成現在的 | **會再寫**：第一次有補歷史時跳過這一支（缺陷 1） |
| 取用檔案的正文：`PageImport.adopted`、`settle`（`kind: "adopted"`） | 補完的歷史裡最新一版是檔案帶來的；只在 `newer-wins` | 位置、修訂、依據、標籤全部重算；`source_marks_json` 由 `land` 重寫 | 不寫：第二次已是同一版 |
| 新的頁面：`planNew` → `adopted` | 這台沒有這一頁 | 同上 | 不寫 |
| 進度欄的合併：`mergedProgressColumn` | 上面 `sameContent` 算出的位置 | 位置與標籤 | 跟著缺陷 1 |
| 更新請求：`mergedUpdateRequest` | 兩邊較晚的請求；`body.newest` 是不是網頁在那之後存的 | `update_requested_at` | **會再寫**：第二次 `newest` 是空的（缺陷 2） |
| 版本號：`syncPageVersionCounters` | 歷史裡最大的號碼 | `version`，不碰進度 | 不寫 |
| 放回被清掉的標籤：`returnReferences`（`deletion-record.ts:308`） | 被指到的 Session 回來了，而且正是目前的位置 | `checked_through_session_id` | 不寫：放回後記錄就刪掉 |

### 服務（都在 `knowledge-page-service.ts`，除非另寫）

這些入口不讀檔案。會影響這個不變式的只有它們留下的狀態。

| 入口 | 判斷用什麼 | 存下什麼 |
| --- | --- | --- |
| 標記已核對：`advanceChecked`（:2261）、`progressWithoutChange`（:2037）→ `advance`（:2305） | 讀取憑證的依據摘要和現在相同；游標不在位置之前 | 位置、修訂、依據、標籤；不動版本與正文 |
| 儲存整頁，第一版：`progressOfVersion` → `startProgress`（:2397） | 頁面還沒寫過 | 起始位置、修訂、依據（含 `h`、`w`） |
| 儲存整頁，有憑證：`progressOfVersion` → `advance` | 同「標記已核對」 | 同上；標籤先清空（:2740） |
| 儲存整頁，沒有憑證的 Agent | 只有保留核對點的寫法 | 進度不動；標籤清空 |
| 在網頁編輯：`updatePage`（:1613）→ `moveByWebEdit`（:2773） | 沒有其他 Session 等著列出 | 位置移到存檔時間；修訂、依據 |
| 更新一節：`applySectionUpdate`（:2047）→ `startProgress` 或 `advance` | 有沒有寫過；憑證 | 起始或依據；不清標籤 |
| 收尾時宣告維護過：`acknowledgeMaintenance`（:1583） | 這個 Session 緊接在位置之後，而且沒有晚到的 | 位置、修訂、依據、標籤 |
| 永久刪除 Session：`session-deletion-service.ts:127、130、137` | 標籤、來源記號或依據提到它 | 標籤清空；`shrinkReviewBases` 把它從依據拿掉；位置不動 |
| 刪除頁面或專案：`knowledge-page-deletion-service.ts:69`、`project-deletion-service.ts:523` | 使用者確認 | 整列刪除 |
| 升級：`schema-migrations.ts:2910–2919`（72）、`:3196` | 還沒有位置的舊資料 | 位置、標籤；來源記號 |

匯出（`exportedPageRow`）只讀：位置停在第一個還沒看的之前；來源要重新查核時，把那一節的查核時間調早。缺陷 1 需要的「同一版但查核時間不同」就從這裡來。

### 怎麼列出來的

```
git grep -nE "UPDATE knowledge_pages|INSERT INTO knowledge_pages|DELETE FROM knowledge_pages" 2483ad8be -- packages/storage/src
git grep -nE "covered_through_|reviewed_through_revision|review_basis_json|checked_through_session_id" 2483ad8be -- packages apps
git grep -nE "writeProgress\(|advance\(|startProgress\(|moveByWebEdit\(" 2483ad8be -- packages/storage/src
```

表名是變數的寫入另外看過：`project-data-transfer.ts` 的 `insertStatement`、`updateStatement`（上面的匯入），`deletion-record.ts` 的 `returnReferences`，`database-redaction.ts`（只改文字欄）。

## 模型的範圍

Session 都當成和頁面有關，晚到的用集合記，只有 `newer-wins`，一張頁面。時鐘準的設定才算不變式；慢的時鐘與同一刻另外印出，現況與建議都有反例（見輸出的「時鐘不準」），那是「歷史依寫入時間重新編號」的另一個問題，見 `p4-page-order.md`（規則已改成「倒退就問」）。
