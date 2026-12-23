# 顧問複核：b3 請求表設計第 2 版

結論：第 2 版可以照做，不必停止，也沒有新的高風險矛盾。合併鍵是全序上的 max，模型跑 2 萬組都收斂、同檔重匯零寫入。要先改七句話（下面可直接貼），其中第 1、6 句會影響實作結果，其餘是把沒寫明的先後寫死。可以刪兩個機制（未帶入數量進 digest、「completed_at 已有值就保留」）。

要改的句子：

1. 第 4 節 completed_at 那一行，換成：
   「completed_at：狀態已是 completed 的列整列不動；其餘一律取 max(子列 created_at) − 1 ms，審查取 max(項目結論時間) − 1 ms，並把 failure_reason 設成 NULL。推回的完成因此排在任何一台真正的完成之前。candidate_count = 候選列數。」
   （刪掉「已有值且狀態不是 cancelled 就保留」。若不想用 − 1 ms，就把「推回的完成與真正的完成同秩時由整列文字決定，可能留下推回的那筆」寫進已知限制。）
2. 第 1 節層那一行的最後兩句，換成：
   「舊檔的正規化都在判斷層之前做，結果與來源電腦就地升級後再匯出相同：清理的 awaiting_review 改成 completed、沒有日曆的報告 pending／processing 改成 failed（`legacyReportRequest`）、第 4 節讀檔時的補完成。第 2 節的『進行中』指正規化之後的狀態；舊檔報告以 failed 帶入不算繞過第 2 節，因為升級後本機不會有同 id 的進行中報告。」
3. 第 2 節，換成：
   「對方進行中的請求不帶，不論本機有沒有那一筆。預覽回報未帶入的數量；這個數量只由檔案決定，不進 planDigest，另有測試證明同一檔案對不同本機資料庫回報相同數量。」
4. 第 4 節使用處那一行，在「取代寫入後才跑的 completeRequestsOfSummaries」後面加：
   「做法照 `planKnowledgeTail`：列為計畫尾段的效果，請求不在檔案裡也列入，本機列的 localVersion 進 planDigest，預覽算成更新。」
5. 第 4 節公式後面加一句理由：
   「候選與摘要是產出，有一筆就證明有一台做完，聯集只會讓它更成立，所以 cancelled 也推回；審查項目是建立請求時就有的輸入，『每項都有結論』在刪掉未裁決項目的 Session 後會憑空成立，所以審查排除 cancelled。」
   已知限制加一條：「進行中的審查，未裁決項目的 Session 被刪光後，本機仍是進行中（`session-deletion-service.ts:118` 只刪項目），匯出後在另一台會被推成 completed。」
6. 第 7 節第 1、2 步，換成：
   「1. 第 5 節的 SET NULL 那一半、匯入端的補完成（第 4 節）、合併鍵（第 1 節）；鍵只用在至少一邊不在層 0 的配對，兩邊都在層 0 時仍走現有路徑。
   2. 匯入不帶進行中的列（第 2 節）、第 5 節的 CASCADE 那一半、預覽欄位；刪掉層 0 對層 0 的現有路徑與佔位機制（OpenRequests、orderOpenRequests）。」
7. 第 6 節最後加：
   「這筆 migration 不還原 data_revision（不照 migration 42、44），讓觸發器照常推進。稽核列的 occurred_at 與撤回標記的 at 都用同一個『秩 + 1 ms』；稽核 id 照舊隨機，兩台各寫一筆，和現在匯入尾段各自封存時相同。只有一台升級時，另一台之後的編輯以 newer-wins 匯入會讓該筆回到有效，由匯入尾段既有的 `supersededKnowledge` 再封存。」

## 逐題回答

### 1. completed 層的秩與推回的 completed_at
- 可交換、可結合、冪等：成立。`merge` 是全序上的 max，補完成只作用在還不是 completed 的列，合併後的列若是 completed 就不再動，所以不會來回寫。［實測，模型］`node S/redesign/b3-adv/q1-model.mjs`：三種變體各 20000 組，`notConverged` 0、`reimportWrites` 0。
- 新問題一（低）：L2 的修法在常見情況變成平手。產品完成請求時，completed_at 與子列的 created_at 是同一個 now（`knowledge-candidates.ts:549、587`，`report-synthesis-service.ts:1249–1252`，`agent-review-service.ts:1306–1310`）。推回的 completed_at = max(子列 created_at) 就和真正的相同，勝負落到整列文字，和哪一筆是真的無關。模型裡 20000 組有 61 組最後留下推回的那筆（例：`["completed",100,null,200,null]` 勝過 `["completed",100,195,200,null]`）。減 1 ms 後是 0 組。
- 新問題二（低）：「已有值且狀態不是 cancelled 就保留」對產品寫出的列是空條件。failed 不寫 completed_at（`report-synthesis-request-repository.ts:43` 明寫 `completed_at = NULL`，審查與候選的逾時只改 status 與 failure_reason）。只有舊資料或外來檔會踩到，踩到時失敗時間會變成完成時間並勝過真正的完成（`node S/redesign/b3-adv/q1-failed.mjs`：兩台都收斂到 completed_at 500，真正的是 200）。刪掉這個條件，公式少一個分支。
- 減 1 ms 的殘餘（推論）：審查完成後又推翻項目，max(項目結論時間) 可能晚於真正的 completed_at，推回的仍可能贏。只影響 started_at 與 completion_pages_json 的快照。

### 2. cancelled 只在審查排除
合理，但要把理由寫進設計（第 5 句）。候選與摘要是「存在一筆」的證據，對聯集單調；審查是「全部都有」的證據，對刪除不單調。本機取消後不會再收到子列（`knowledge-candidates.ts:611–614` 對 completed、cancelled 直接回覆），所以「cancelled 且有子列」只會來自另一台真的做完。同一個不單調也發生在沒取消的審查（第 5 句的限制），這是既有行為，不是 b3 造成的。

### 3. 取代鏈「秩 + 1 ms」
- 兩台都升級：同步過的兩台算出相同的時間與相同的列；沒同步的，有編輯那台秩較大，newer-wins 取它，內容是編輯後再封存。收斂。［推論，由 `versionRank` 的定義］
- 只有一台升級：舊版不能匯入新版的檔（`assertImportableSchemaVersion`）。新版匯入舊版：對方沒編輯就保留本機封存；對方有編輯（時間 > 秩 + 1 ms）就取編輯，匯入尾段 `planKnowledgeTail` → `supersededKnowledge` → `archiveKnowledge(now)` 再封存一次。這次用時鐘是對的，因為它是一次真正的匯入。［讀碼 `project-data-transfer.ts:3133、3474`］
- 升級後使用者再編輯：`advancedAtSql` 給 max(now, 秩 + 1 ms)，一定大於 migration 寫的時間。收斂。
- 其他讀者：沒有找到用 knowledge.updated_at 當時間游標的讀取（搜尋指令在「四問」）。清單只拿它排序，快取靠 data_revision，搜尋靠 search_dirty 觸發器。所以不讀時鐘不會漏，前提是 migration 不把 data_revision 還原（migration 42、44 會還原，`schema-migrations.ts:1526、1581`），第 7 句寫明。
- 唯一的平手：另一台的真正編輯剛好落在秩 + 1 ms。機率可忽略，不處理。

### 4. 報告舊檔先正規化
保留「先正規化」，用一條規則涵蓋三處（第 2 句）。它和就地升級用同一個 `legacyReportRequest`（`schema-migrations.ts:1853`），所以「匯入舊檔」等於「來源升級後匯出再匯入」。第 2 節要防的是進行中的列佔住範圍或把終止的列弄回進行中；failed 的報告是終止，報告也沒有每範圍一筆的約定。它不會關掉本機正在做的同 id 報告：本機那筆若建立於日曆之前，升級時已被同一個函式收掉，重試會換 id（`report-synthesis-service.ts:867`）。［讀碼＋推論］

### 5. 未帶入數量進 planDigest
刪。它是檔案的函式（層在正規化後只看檔案的狀態與檔案的子列），digest 要防的是預覽與寫入之間本機變了。會隨本機變的是第 5 節選出的引用值與補完成的對象，這兩樣已在 digest。

### 6. commit 切分
- 第 1 步之後、第 2 步之前不一致，兩處：
  1. 第 1 步就換成沒有狀態順序的鍵，但進行中的列還在帶，層 0 對層 0 仍會比較。紅隊拿掉狀態順序的依據正是「層 0 的列依 §2 不會被比較」，這在第 1 步還不成立，審查的 failed 與 processing 同秩時由文字決定。
  2. 第 5 節的 CASCADE 那一半是「請求不帶就不帶」，請求在第 1 步還會帶，放在第 1 步沒有對象。
  改法是第 6 句：鍵在第 1 步只管跨層的配對，CASCADE 那一半移到第 2 步。［推論，沒有跑原型］
- 第 2→3、3→4、4→5 步之間沒有找到不一致：第 2 步之後匯入不新增進行中的列；第 3 步在一個交易內；第 4、5 步與前三步沒有資料相依。

### 7. 還能刪的
- 未帶入數量進 planDigest（第 3 句）。
- 「completed_at 已有值就保留」（第 1 句）。
- 第 1 節的兩句舊檔規則併成一條（第 2 句），測試也併成一族：每個舊檔夾具，匯入檔案 ≡ 匯入「升級後再匯出」的檔案。
- 不能刪：migration 的遞迴 SQL 與「兩者選出相同集合」的測試。改成直接呼叫 `supersededKnowledge`、`archiveKnowledge` 看似少一份實作，但服務程式會讀到之後才加的欄位，舊 schema 升級時會壞。
- 不能刪：計畫尾段的補完成。newer-wins 走不到它，但預設策略 merge 會（本機進行中、檔案帶來子列）。
- 第 4、5 步與前三步沒有資料相依。時程緊時可各自成卡；留在同一批也一致。

## 四問
- 根因：第 2 版剩下的問題是同一個——衍生出來的值（推回的 completed_at）和觀察到的值（真正的 completed_at）放進同一個全序，卻沒有規定誰在前。紅隊的 M4、L2 是同一類，第 1 句用「推回的排在前面」一次處理。切分的問題仍是 M1 的根因：第 1 節的鍵依賴第 2 節，卻排在它前面。
- 同類：找過三類。
  - 完成時間與子列時間是否同一個 now：`grep -n "status = 'completed'" -A3 packages/storage/src/{knowledge-candidates,report-synthesis-service,agent-review-service,metadata-backfill-service}.ts`
  - failed 是否寫 completed_at：`grep -rn "status = 'failed'" -A2 packages/storage/src/*.ts`
  - knowledge.updated_at 的時間游標：`grep -rnE "updated_at *(>=?|<=?) *(\?|@|:)" packages/storage/src apps/*/src --include=*.ts`（只有 sessions 的三處）與 `grep -rnE "ORDER BY[^\"\`]*updated_at" packages/storage/src/knowledge*.ts`（只排序）
  - 刪項目後是否補完成：`grep -n "agent_review" packages/storage/src/session-deletion-service.ts`（只有 DELETE）
- 公式：`推回的 completed_at = max(子列時間) − 1 ms`；`鍵 = (層, 秩, 文字)` 不變；未帶入數量 = f(檔案)。都是資料算出來的，沒有新增狀態欄。演算法仍是全序上取 max，每列 O(1)。
- 測試：沒有動任何測試、產品碼或工作樹。兩支小實驗只在 S/redesign/b3-adv/。

## 主張分級
| 主張 | 級別 |
|---|---|
| 全序 max 加補完成：收斂、同檔重匯零寫入 | ［實測］顧問自己的模型，不是產品碼 |
| 推回與真正的完成常態同秩，由文字決定 | ［讀碼］同一個 now；［實測］模型 61／20000 |
| 減 1 ms 後真正的完成一定贏 | ［實測］模型 0／20000；審查推翻項目的殘餘是［推論］ |
| failed 不寫 completed_at | ［讀碼］ |
| 取代鏈三種情境收斂 | ［推論］加［讀碼］匯入尾段；沒有跑產品 |
| 沒有讀者用 knowledge.updated_at 當游標 | ［讀碼］grep，可能漏掉 web 端 |
| 舊檔報告以 failed 帶入不會關掉本機進行中的同 id | ［推論］ |
| 未帶入數量只由檔案決定 | ［推論］由設計文字；第 3 句要求補測試 |
| 第 1 步單獨停住時層 0 對層 0 不一致 | ［推論］依紅隊報告自己的說明 |
| Django、Rails、cr-sqlite 的行為 | ［前例］只讀了下面列的那幾行 |

待實作者驗證：減 1 ms 的 SQL 與 JS 兩邊算出相同字串（`strftime('%Y-%m-%dT%H:%M:%fZ', t, '-0.001 seconds')`）；第 1 步層 0 配對走舊路徑時素材 `run-join` 全綠；migration 後 data_revision 有增加。

## 反例嘗試
- 推回後來回寫：三台、四種起始狀態、真正完成與兩種策略的匯入隨機排 8 步，再輪流 newer-wins。沒有打破（0 不收斂、0 重匯寫入）。
- 推回的勝過真正的：打破了第 2 版（61 組），減 1 ms 後沒打破。
- 失敗時間當完成時間：打破了第 2 版（`q1-failed.mjs`，500 勝過 200），刪掉保留條件後沒打破。
- 取代鏈：另一台在升級前編輯、升級後編輯、只有一台升級再匯入，三種都推不出不收斂；沒有實跑。
- 舊檔報告 failed 關掉本機進行中的同 id：推不出這個狀態。
- 未帶入數量隨本機改變：照設計文字推不出。
- 沒試：串流入口、Node 24、真實資料。

## 前例搜尋紀錄
- 查詢：auto_now 與 QuerySet.update 不更新時間戳｜領域：資料遷移（django/django docs/ref/models/fields.txt 第 778–782 行）
- 查詢：update_columns、touch 選項與 updated_at｜領域：資料遷移（rails/rails activerecord/lib/active_record/persistence.rb 第 549、627 行；只讀到這兩行，update_columns 的說明沒有讀到）
- 查詢：SQLite CRDT 合併、last write wins、衍生值｜領域：分散式資料（vlcn-io/cr-sqlite README 第 177、206 行）
- 查詢：CRDT 合併後重算衍生值的直接論述｜領域：學術論文（沒有讀到來源，網路只允許清單上的網站；本報告相關說法都標推論）
- 紅隊引用的 Oban、SQLite 索引、CRDT 論文、PowerSync 沒有重新開連結核對，時間不夠。

## 與前例的差異
- Django 與 Rails：批次更新預設不推進時間戳，要推進得自己給值。這支持「migration 不是使用者的編輯」。差別是它們的時間戳只供顯示，本案的 updated_at 同時是合併的秩，所以不能完全不動（另一台會看不到封存），要給一個剛好大於舊值、小於任何真正編輯的值，就是秩 + 1 ms。
- cr-sqlite：每一欄各自 last write wins。本案是整列一起比，因為請求的狀態、時間、原因要來自同一份副本；所以才需要層與文字當決勝。它沒有談衍生欄。
- 本案的不變式自己推：真正的完成時間 ≥ 它產出的子列時間，所以 max(子列時間) − 1 ms 小於至少一台真正的完成時間；推回的值只在沒有任何真正副本時留下。這一步沒有前例，由產品碼的寫入順序推得。

## 參考資料對照
| 前例 | 對到本題 | 不同處 |
|---|---|---|
| Django auto_now（已讀） | 第 3 題：升級不推進使用者時間 | 本案時間也是合併秩，需最小推進 |
| Rails touch（只讀兩行） | 同上 | 同上；證據弱 |
| cr-sqlite LWW（已讀 README） | 第 1 題：合併規則 | 逐欄對整列 |
| 紅隊的 Oban、SQLite 表達式索引 | 第 3 節索引 | 未重查，沿用紅隊結論 |
| CRDT 衍生值重算 | 第 1 題 | 查不到直接來源 |

## 未查
- 沒有跑產品碼、素材腳本與任何測試（任務書限制）。
- web 端是否用 updated_at 做增量判斷，只 grep 了 storage 與 apps/*/src 的比較式。
- 用時約 25 分鐘。
