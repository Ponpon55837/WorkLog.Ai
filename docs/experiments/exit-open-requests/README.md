# 回補請求每個範圍最多一筆進行中：獨立驗收素材

#659 出口批次 b3。這一輪沒有改產品，基準是 `a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6`。

```
契約 1：∀ 範圍 s：Σ 占用名額(r) ≤ 1，而且任何可重試的 r 重試後仍成立      s = project_id，NULL 也是一個範圍
契約 2：closed(r) 在匯入前 ⟹ closed(r) 在匯入後
契約 4：apply(requestId) 寫入 Session x ⟹ request.project_id IS NULL ∨ x.project_id = request.project_id
```

## 定案的規則

五張請求表共用 `merge.mjs` 的一個函式，這個資料夾和 `../exit-request-revival/` 都匯入它，沒有第二份。

```
層(r)   進行中 < {failed, cancelled} < completed          進行中 = 本機還有路徑用同一個 id 往下走的狀態
秩(r)   = max(requested_at, started_at, completed_at)
鍵(r)   = (層, 秩, 狀態順序, 整列的文字)
占用名額(r)          = 層(r) = 0
可用同一 ID 重試(r)  = 有一個本機步驟，用同一個 id 從 r 走到層 0
merge(a, b) = 鍵較大的那一列                              全序上的 max ⟹ 交換、結合、冪等；每次 O(列長)
```

- 進行中：回補與報告是 `pending`、`processing`；審查與候選再加 `failed`；清理是 `pending` 與舊檔的 `awaiting_review`。
- 兩個判定都由既有的狀態算出，沒有新欄位或例外。可重試的一定占用名額（五張表逐一檢查），所以重試不會多出一筆。
- 匯入檔中進行中的列一律不寫，不論本機有沒有這一筆、策略、入口。
- `newer-wins` 用 `merge`；`merge` 策略不改既有列，唯一例外是匯入的候選或摘要會讓它的請求完成（由新列推出的事實，和策略無關）。所以「雙向各匯入一次後，終止的列兩台相同」只對 `newer-wins` 成立。
- 只有一邊完成：完成的那一列整列保留，不論另一邊是失敗、取消或進行中。
- 兩邊都完成：請求列依鍵取其中一份，另一份的請求列不保留；候選與摘要那些列取聯集。
- 還在進行中的請求是那台機器自己的工作，不要求兩台相同。
- 同一把 idempotencyKey 在兩台各建一筆不同的請求，匯入會回報衝突，永遠不會相同。這是現有行為，隨機順序不產生這種情況。

引用請求的列（結論、候選、摘要、審查與清理的子列）另有規則，見 `../exit-request-revival/README.md` 的「引用請求的列」。

**已知限制**：候選請求兩台都完成後，`candidate_count` 可能和實際的候選列數不同，因為列取聯集、請求只留一份。

「匯入不帶進行中」與「層優先於秩」是兩道獨立的防線。拿掉任一道，終止的列仍不會復活；所以錯版各看自己的性質（`no-open-one-carried`、`completed-stays-completed`）。

## 升級時的收斂

回補與候選兩張表加唯一索引之前，每個範圍只留一筆進行中：

```
先補完成 = 有候選（報告是摘要）的請求，和每一項都有結論的審查，就是 completed，見 ../exit-request-revival/references.mjs 的 completionSql
留下   = 進行中的列裡 (requested_at, id) 最大的一筆
其餘   = 回補寫 failed；候選寫 cancelled；completed_at = NULL、固定的 failure_reason，其他欄不動
必要條件：寫入的狀態，層 > 0
```

- **候選不能寫 `failed`**：它在候選表是進行中（逾時後用同一個 id 再讀），寫了等於沒關，索引建不起來。最小反例：一個專案兩筆進行中，升級後仍是兩筆。這個錯版固定在兩份 `run-mutants.mjs`。
- 只看列，不看時鐘，所以兩台有相同的列就寫出相同的結果，再跑一次零寫入。SQL 用一次 `ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY requested_at DESC, id DESC)`，O(k log k)，k 是進行中的筆數。`PARTITION BY` 把 NULL 當成同一組。
- 不先跑逾時。最新的一筆若早已沒有回應，會被留下，下次讀取時再逾時。
- 手上拿著被關掉的 requestId 的 Agent：回補的工作照樣寫入，但請求仍是 `failed`；候選的讀取與提交得到 `request_not_open`，它的 Session 可以重新要求。`../exit-request-revival/run-upgrade.mjs` 對每一個舊 id 走過每一個入口，都不會重新占用名額。

`run-consolidation.mjs` 列出四種做法在今天的產品上各自讓誰看到什麼；定案的做法沒有矛盾的顯示。

## 怎麼跑

表中「今天」欄是 2026-12-24 在 `30d3c955d59b61ec116296dbfa428c51a5af3133` 實跑的結果（Node 24.24.0）。b3 已完成，全部是綠的，不加 `--baseline` 也是結束碼 0。下面「基準變了什麼」寫的是第一次的紅項。

先 `pnpm build`，在 repo 根目錄執行。資料全是合成的，暫存檔在系統暫存區，結束時刪除。

| 指令（`node --no-warnings docs/experiments/exit-open-requests/…`） | 證明什麼 | 今天 | 時間 |
| --- | --- | --- | --- |
| `run-model.mjs` | 參考模型在 8000 個隨機順序（舊庫、新庫）後守住全部性質 | 2 綠 | 約 5 秒 |
| `run-mutants.mjs` | 每個錯版都讓它破壞的性質變紅；共用的 `merge.mjs` 也被改錯 | 24 綠 | 約 40 秒 |
| `run-index.mjs` | 兩張表：索引前提、NULL 的寫法、查詢計畫、收斂 SQL 等於 `consolidate` | 23 綠 | 約 9 秒 |
| `run-consolidation.mjs` | 四種收斂做法各自讓誰看到什麼；定案的那種沒有矛盾 | 5 綠 | 約 2 秒 |
| `run-product-cases.mjs` | 具名案例 × 兩種範圍 × 兩個入口；一台完成、另一台稍後取消或失敗再 × 兩種策略 | 159 綠 | 約 7 秒 |
| `run-product-sequences.mjs` | 產品跑同樣的隨機順序，自動縮小反例 | 8 綠 | 約 40 秒 |
| `run-preview.mjs` | 預覽數量、digest 等於實際寫入 | 92 綠 | 約 3 秒 |
| `run-scope.mjs` | 契約 4 | 10 綠 | 約 1 秒 |

- 結束碼：0 全綠，1 有紅，2 腳本自己失敗或超過 55 秒（印出卡在哪一步），3 沒有紅但有未涵蓋。
- `--baseline`：紅與未涵蓋和 `baseline.json` 完全相同時 0；應該全綠的 `run-model`、`run-mutants`、`run-index` 沒有基準，不收這個旗標。**b3 完成後不加這個旗標，全部要 0。**
- `--seed N`、`--count N` 給兩個隨機腳本。`WI_PRODUCT_ROOT=<另一份已建置的 checkout>` 驗收別的工作目錄。
- 腳本全部同步執行，沒有等待、沒有子行程。

`merge.mjs` 是合併與收斂的唯一一份；`truth.mjs` 是契約的純謂詞；`model.mjs` 是參考狀態機，只匯入這兩個；`sequences.mjs` 產生、執行、縮小順序，模型與產品共用；`world.mjs`、`product-world.mjs` 接正式 store；`index.mjs` 是索引與收斂的 SQL。

### 基準變了什麼

| 腳本 | 變動 | 原因 |
| --- | --- | --- |
| `run-consolidation` | 1 紅變綠 | 規則變了：檢查改問定案的「留最新建立、關成 `failed`」，注意清單顯示正確。產品沒變 |
| `run-product-cases` | 多 24 紅 | 新案例：一台完成、另一台稍後取消或失敗，`newer-wins` 今天讓完成的變成取消或失敗（2 種狀態 × 4 組 × 3 個檢查）。`merge` 策略的同一批是綠的 |
| `run-product-sequences` | 多 2 紅 | 新性質 `completed-stays-completed`、`no-open-one-carried`；`two-completed-one-by-key` 也是新的，今天是綠的 |
| `run-scope` | 多 1 紅 | 新檢查：範圍外的 Session 要回報找不到，今天是寫入 |
| `run-preview` | 不變 | |

## 索引

| 寫法                                      | 結果                                                 |
| ----------------------------------------- | ---------------------------------------------------- |
| `(project_id) WHERE 進行中`               | 錯：NULL 互不相同，全部專案可以有兩筆                |
| `(COALESCE(project_id, '')) WHERE 進行中` | 錯：id 是空字串的專案會和全部專案相撞                |
| `(COALESCE(project_id, 0)) WHERE 進行中`  | **建議**：欄位是 TEXT 親和性，存不進整數 0，不會相撞 |
| 兩個部分索引，第二個只收 NULL             | 也對，但要兩個                                       |

- 查詢要用到部分索引，狀態必須寫成常值；用參數綁定會得到 `no query solution`。
- `project_id` 是 `ON DELETE SET NULL`。有了索引，刪專案時若留著它進行中的請求，會和全部專案那筆相撞而失敗。現在的刪除流程先刪請求，順序不能反過來。
- 候選表的條件是 `status IN ('pending', 'processing', 'failed')`，和審查既有的索引相同。它的 `project_id` 不可為 NULL，寫 `COALESCE` 或直接寫欄位都對。
- 收斂的 SQL 在兩張表各 300 個隨機資料表上和 `consolidate` 逐列相同，再跑一次零寫入。

## 範圍檢查

現在的 `applyMetadataBackfill` 不比對範圍：專案請求可以寫入另一個追蹤中專案的 Session，四個檢查是紅的；範圍外的要回報找不到，並且不寫。暫停的專案由既有政策擋下。產品沒有搬移 Session 的入口，「換專案」是直接改資料表模擬的。

「請求之後才建立、同專案的 Session」依契約屬於範圍內，所以預期可以寫入；若範圍要定義成請求保存的清單，這一條要改。

## 預覽

今天的預覽和寫入已經一致，紅的只有「進行中的列不該寫入」。b3 之後同一批檢查還要求：檔案的每一列都有一個去向（新增、更新、略過、衝突、保留其中之一），所以不能在規劃前默默丟掉進行中的列。

## b3 要改的讀寫點

在 repo 根目錄重跑，行號以上面的基準為準。

```bash
T='(metadata_backfill|agent_review|outstanding_cleanup|knowledge_candidate|report_synthesis)_requests'
P="packages/storage/src apps/server/src apps/mcp/src"; X=":!*.test.ts"
S="packages/storage/src/schema-migrations.ts"; D="packages/storage/src/database-schema.ts"

# 1 直接寫入：32 處，11 個檔案
git grep -n -E "(UPDATE|INSERT INTO|DELETE FROM) $T" -- $P "$X"
# 2 用變數組出表名的寫入：6 處，4 個檔案
git grep -n -E '(INSERT INTO|UPDATE|DELETE FROM) \$\{(table|read\.table)\}' -- packages/storage/src "$X" ":!$S"
# 3 讀取：51 處，16 個檔案
git grep -n -E "(FROM|JOIN) $T|(throughIndex|perTrackedProject)\(\"[a-z_]*($T|outstanding_cleanup_active_project)" -- $P "$X" ":!$S" ":!$D" | grep -v "DELETE FROM"
# 4 寫死「哪些狀態算進行中」的地方：57 處，14 個檔案
git grep -n -E "OPEN_STATUS(ES|_LIST)|OPEN_REQUEST_STATUSES|OPEN_CLEANUP_REQUESTS|status (NOT )?IN \('pending'" -- $P "$X"
# 5 匯入判斷請求列的地方：32 處，1 個檔案
git grep -n -E "openRequests|OpenRequests|OPEN_REQUEST_STATUSES|completeRequestsOfSummaries|normalizeLegacyCleanupRows|compareCompletion|versionRank\(table|review_request_id|MISSING_REQUEST_REASON|requestTable" -- packages/storage/src/project-data-transfer.ts
# 6 匯入讀到「引用請求的欄位」的地方：29 處，1 個檔案
git grep -n -E "review_request_id|cleanup_(request|proposal)_id|(submission|proposal|request_item)_id" -- packages/storage/src/project-data-transfer.ts
```

第 1、3 項找不到匯入本身：它用變數組表名（第 2 項的 `project-data-transfer.ts:3424`、`:3437`，讀取在 `:518`、`:1028`、`:1050`）。

匯入要動的（`project-data-transfer.ts`）：

| 位置 | 今天 | b3 |
| --- | --- | --- |
| `:299` `OPEN_REQUEST_STATUSES` | 沒有候選請求 | 五張表的進行中狀態一份定義 |
| `:1042` `OpenRequests`、`:1082` `orderOpenRequests` | 範圍被占用才擋 | 進行中的列一律不寫，這層可以拿掉 |
| `:2204` `compareCompletion`、`:2270` `planExistingRow`、`version-rank.ts` | 只有報告分層，其他比秩 | 五張表同一個鍵 |
| `:2408` `normalizeLegacyCleanupRows` | 規劃前把 `awaiting_review` 改成 `completed`，所以本機沒有的會被新增 | 先判斷進行中，再改寫 |
| `:1415` 決策與候選的 `review_request_id` | 請求不在就是衝突 | 收下，引用依規則留空或保留本機的 |
| `:1434` 審查的提交與項目 | 請求不在就是衝突 | 請求沒帶就跟著不帶，不算衝突 |
| `:1457` 待結項事件的 `cleanup_request_id`、`cleanup_proposal_id` | 同上 | 同上；待結項的狀態照常帶過去 |
| `:1527`–`:1670` 清理的提交、項目、提案、提案證據 | 同上 | 同上 |
| `:1730` 候選與摘要的 `request_id` | 請求不在就是衝突 | 讀檔時先補完成，請求就會一起帶來（審查用它的項目補） |
| `:2150` `DECISION_REVIEW_COLUMNS`、`:2187` `keepLocalVerdict`、`:2214` `planExistingRow` | 較新的列整列覆蓋，引用會被清空；只差引用時略過（決策）或衝突（候選） | 引用由規則決定，不參與新舊比較；只差引用且本機是空的就補上 |
| `:3336`、`:3456` `completeRequestsOfSummaries` | 摘要在規劃之後才完成請求，預覽少算；時間取最早的摘要 | 候選也要；算 digest 之前就列為更新；時間取最晚的子列 |
| `:3424`、`:3437` | 實際寫入 | 不用改 |

**容易踩到的地方：審查了一部分、還沒完成的請求。** 匯入不再帶那筆請求後，`:1415` 會把引用它的決策當成衝突，使用者已確認的決策就到不了另一台。案例「partly answered there, still open」與 `run-product-references.mjs` 守著它。

其他寫入點：建立（`metadata-backfill-repository.ts:44` 等五處）、升級（`schema-migrations.ts`）、刪除專案（`project-deletion-service.ts:529`、`:213`，請求要先於專案刪除）、範圍檢查（`metadata-backfill-service.ts` 的 `applyMetadataBackfill`）。

## 前例

- **River**：部分唯一索引，條件包含狀態集合。借「唯一性由資料庫守，條件寫狀態」。不借可由呼叫端改的狀態集合，也不借預設把 `completed` 算進唯一範圍。
- **Oban**（`basic.ex`）：advisory lock 之後先查再插入。借「鎖內查、有就回傳既有的」，本機建立已是這樣。不借只靠鎖：匯入和升級不走那條路。
- **SQLite 部分索引、PostgreSQL `NULLS NOT DISTINCT`**：借一領隊一隊的部分唯一索引。SQLite 沒有 `NULLS NOT DISTINCT`，所以用運算式。
- **Kubernetes `ValidateContainerStateTransition`**：已終止不得轉回未終止，在寫入處驗證。借這條規則。不借它的例外（可重啟的容器）：回補請求要再做就建立新的一筆。
- **Akka cluster `Member.highestPriorityOf`**：先比狀態的固定順序，狀態相同才比新舊。借這個次序；它的狀態是叢集成員，不是工作請求。
