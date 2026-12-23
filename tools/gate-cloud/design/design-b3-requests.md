# 批次 b3 設計（合併版，第 3 版）：請求表的合併、收斂與引用，加上舊資料的取代鏈

這份把六次裁定與設計紅隊第 1 輪（rt-b3-design.md，H0 M6）、顧問複核（advice-b3-v2.md）收成一份，是實作與審查的唯一依據。名詞：`進行中的列` = 層 0 的列；`範圍` = 專案（`COALESCE(project_id, 0)`）。
五張表：回補 metadata_backfill_requests、審查 agent_review_requests、清理 outstanding_cleanup_requests、候選 knowledge_candidate_requests、報告 report_synthesis_requests。

## 1. 合併：全序上的 max，一個函式
- `鍵(r) = (層, 秩, 去掉衍生欄與引用欄的整列文字)`；`merge(a, b) = 鍵較大者`。completed 層 `秩 = completed_at`，其餘 `秩 = max(requested_at, started_at, completed_at)`。
- 衍生值不是事實，不進鍵也不比較：`candidate_count`（由候選列重算，放進 `LOCAL_DERIVED_FIELDS`）。否則聯集後重算成 10，檔案的 "5" 每次都贏，同檔重匯永遠不是零寫入（M4）。
- 層：`進行中 < {failed, cancelled} < completed`。審查與候選的 failed 會用同一個 id 重開，所以它們的 failed 屬於進行中。
- 舊檔的正規化都在判斷層之前做，結果與來源電腦就地升級後再匯出相同：清理的 awaiting_review 改成 completed（素材那兩案的預期跟著改）、沒有日曆的報告 pending／processing 改成 failed（`legacyReportRequest`）、第 4 節讀檔時的補完成。第 2 節的「進行中」指正規化之後的狀態；舊檔報告以 failed 帶入不算繞過第 2 節，因為升級後本機不會有同 id 的進行中報告。
- 已完成的不會變成未完成。兩邊都完成時，請求列是其中一份副本，候選與摘要的列取聯集。
- `merge` 策略不改既有列（第 4 節的補完成除外）；雙向匯入後終止列相同，只對 `newer-wins` 成立。

## 2. 匯入不帶進行中的列
- 對方進行中的請求不帶，不論本機有沒有那一筆。預覽回報未帶入的數量；這個數量只由檔案決定，不進 planDigest，另有測試證明同一檔案對不同本機資料庫回報相同數量。

## 3. 每個範圍最多一筆進行中
- 部分唯一索引，鍵 `COALESCE(project_id, 0)`，狀態寫常值。候選含 pending、processing、failed。新增索引的只有回補（鍵用 COALESCE）與候選（`project_id` 不為空，直接用）；審查與清理沿用既有索引，不重建（L1）。報告沒有這個約定。
- 升級收斂不讀時鐘：先做第 4 節的補完成，再每個範圍留最新建立（requested_at, id）的一筆，其餘寫成終止：回補 failed、候選 cancelled，completed_at = NULL，固定原因。留下的那筆若已逾時，由既有逾時處理收掉（M2）。
- 專案請求的 requestId 只能寫入同專案的 Session，交易內比對；不符的項目回 not_found，其餘照做。

## 4. 補完成：由子列推回，一個函式
- `完成(r) = 狀態是 completed ∨ 有候選或摘要列 ∨（審查：狀態不是 cancelled、有項目且每項都有結論）`。
- 理由：候選與摘要是產出，有一筆就證明有一台做完，所以 cancelled 也推回；審查項目是建立請求時就有的輸入，「每項都有結論」在刪掉未裁決項目的 Session 後會憑空成立，所以審查排除 cancelled。
- completed_at：狀態已是 completed 的列整列不動；其餘一律取 max(子列 created_at) − 1 ms，審查取 max(項目結論時間) − 1 ms，並把 failure_reason 設成 NULL。推回的完成因此排在任何一台真正的完成之前。candidate_count = 候選列數。
- 兩個使用處共用一個函式：讀入匯出檔時、匯入計畫裡會多出候選或摘要的請求（與策略無關，算 planDigest 前就列入計畫，取代寫入後才跑的 completeRequestsOfSummaries）。做法照 `planKnowledgeTail`：列為計畫尾段的效果，請求不在檔案裡也列入，本機列的 localVersion 進 planDigest，預覽算成更新。升級用同一條公式的 SQL，另有測試證明兩者選出相同集合。

## 5. 引用請求的列：依外鍵的 ON DELETE 決定
- SET NULL（session_decisions、knowledge_candidates 的 review_request_id）：`ref' = 可用(row.ref) ? row.ref : (同一個裁決(本機, row) ? 本機.ref : NULL)`。`可用(x)` = 在本機或這次會寫入。`同一個裁決` = 狀態、裁決時間、reviewed_by、knowledge_id 都相同。同一個裁決內只會由空變有；引用不參與新舊比較，也排除在 equalRows 之外；補引用與策略無關，merge 也補；選出的引用值納入 planDigest（L4、L7）。
- CASCADE（審查與清理的提交、項目、提案、證據，以及 outstanding_item_events.cleanup_request_id）：跟著請求走；請求不帶就不帶，算進未帶入數量，不算衝突。

- 上面兩類由 `PRAGMA foreign_key_list` 推出，不寫手列表；完成證據推不出來，仍要宣告。

## 6. 舊資料的取代鏈（同一批的 migration）
- 不變式：一條鏈最多一筆有效。對同專案，封存「能從另一筆不在環上的有效項目，沿 supersedes_id 走到」的有效項目。規則與 knowledge-service.ts 的 `supersededKnowledge` 相同，migration 用遞迴 SQL，另有測試證明兩者選出相同集合。
- 分岔兩筆都留；單獨的環不動；環外有效項目取代環上一筆時，走得到的整個環封存（out→c、a→c、b→a、c→b ⇒ {a, b, c}）。封存時間是 `該列的秩 + 1 ms`，不讀時鐘：升級不是使用者的編輯，不能勝過另一台較早的真正編輯（M5）。稽核列、撤回慣例標記、原因代碼都照 `archiveKnowledge`。
- 這筆 migration 不還原 data_revision（不照 migration 42、44），讓觸發器照常推進。稽核列的 occurred_at 與撤回標記的 at 都用同一個「秩 + 1 ms」；稽核 id 照舊隨機。只有一台升級時，另一台之後的編輯匯入後由匯入尾段既有的 `supersededKnowledge` 再封存。

## 7. commit 切分（依資料相依）
1. 第 5 節的 SET NULL 那一半、匯入端的補完成（第 4 節）、合併鍵（第 1 節）；鍵只用在至少一邊不在層 0 的配對，兩邊都在層 0 時仍走現有路徑。
2. 匯入不帶進行中的列（第 2 節）、第 5 節的 CASCADE 那一半、預覽欄位；刪掉層 0 對層 0 的現有路徑與佔位機制（OpenRequests、orderOpenRequests）。
3. 請求表 migration：補完成 → 收斂 → 兩個唯一索引，一個交易。
4. requestId 的專案範圍（第 3 節最後一條，不符時用既有原因文字 "Session was not found."）；候選認領的 UPDATE 加狀態條件。
5. 取代鏈 migration。
每個 commit 單獨停住時，五張表與引用都必須一致。第 2 步先於第 1 步會讓裁決與決策變成衝突（M1）；第 3 步先於第 2 步會撞 UNIQUE。
素材的種資料步驟改成先卸掉這批所有的新索引（M6）；不為了素材把 migration 拆成每表一個。
檔案裡每一列在預覽都要有去向，不得在規劃前默默丟掉。
帳本：每多一筆 migration，work-baseline.json 的資料指紋與 recall 列數位元組會變，要使用者批准。
會紅的測試與寫入點清單：rt-b3-design.md。契約變更只改夾具與該契約的斷言，其餘斷言不動。

## 已知限制
- 兩台各自重試同一筆報告會得到兩個 id。報告 failed 是終止，一台逾時會關掉另一台還在做的同一筆，那邊按重試。
- complete:true 提早完成的審查被弄回進行中後推不回來；沒交出候選就完成的候選請求也看不出來。
- 清理請求完成前來源電腦就停用時，另一台少一筆狀態事件。
- 本機改過同一筆裁決的其他欄位時，引用要來回三次才補上。
- 進行中的審查，未裁決項目的 Session 被刪光後，本機仍是進行中（`session-deletion-service.ts:118` 只刪項目），匯出後在另一台會被推成 completed。

## 實作時要先驗證
- −1 ms 在 SQL 與 JS 兩邊算出相同字串。
- 第 1 步層 0 配對走舊路徑時，素材 `run-join` 全綠。
- 取代鏈 migration 後 data_revision 有增加；兩台都升級、只有一台升級、升級後又編輯三種情境各一支測試（目前只有推論）。
