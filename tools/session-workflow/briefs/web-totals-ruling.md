# web-totals 裁定：兩個缺的後端資料由這條自己補

規則模型：無新規則（只多記筆數、把讀不到的那一筆標出來）
例外：無
基準 50ec5f117df3dc7f6498b1c846240f6a1a0a4ffa。任務書的「不改 REST 形狀」放寬到下面兩處，都只多欄位；不加資料庫欄位、不加遷移。

## 1 匯入紀錄（圖上兩句照做）
- 寫入：project-data-transfer.ts 寫稽核那一格 JSON（remapped_paths_json，現在已放 updates、keptLocal 等筆數）多三個：`taken`（和回應同一個 countTaken，沒有不同的紀錄就不寫）、`deletedHere`（各專案加總後的各表筆數）、`deletedAlone`。只有筆數，不放名稱、路徑、內容。
- 讀取：ProjectDataImportHistoryItem 多三個同名欄位，沒記的是 null，沿用「null＝那次匯入沒有記」。壞掉或不是整數的同樣是 null，不讓整筆變 unreadable。
- 畫面：null 就不出那一句，**不寫 0**；兩個筆數都是 0 也不出那一句。taken 有 undecided 時用現有的 tookSome。
- 匯入結果畫面與匯入紀錄對同一次匯入，數字要相同：用同一個函式算一次，測試比兩邊。
- 收回過的專案（takeBack）不算在「沒有匯入」裡。

## 2 知識歷史讀不到的那一筆
- toKnowledgeAudit 不再丟錯：after_json 讀不出或不是物件時，那一筆回 id、knowledgeId、projectId、action、occurredAt、changedFields 與 `unreadable: true`，沒有 before 與 after；型別用聯集，讓讀的人一定要處理。before 讀不出時照你說的標「變更前的內容讀不到」。changed_fields_json 不是清單時當空清單。
- 筆數與翻頁不變：壞的那筆照算、照列。
- 所有用到 KnowledgeAuditRecord 的地方（REST、網頁、Agent 的歷史）逐一列出怎麼處理。Agent 的歷史若走另一個讀取，確認它也不會整頁失敗，並說得出那筆讀不到。
- 匯出檔不變。

## 後端四問（回報逐項寫）
1 掃多少：兩處都不多讀一列；歷史每頁列數不變。2 同時與重送：稽核和匯入在同一個交易，中斷就一起沒有。3 舊資料：舊稽核列與第一版的陣列格式答 null。4 出錯：三種壞值（不是 JSON、null、型別不對）各一例，頁面都讀得到。

## 測試
- 匯入：兩種都有、只有一種、都沒有、有沒選的、收回過的；舊稽核列；真的 REST 讀回。
- 歷史：三種壞值 × after、before、changed_fields；壞的那筆在第一頁中間、剛好在分頁邊界。
- 故意寫錯都要紅：把 null 當 0、漏掉 deletedAlone、壞的那筆整頁丟錯、壞的那筆被跳過（筆數少一）。
