# 其他四種請求匯入後會不會復活：獨立驗收素材

#659 出口批次 b3 的同類搜尋。這一輪沒有改產品，基準是 `a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6`。回補請求（`metadata_backfill_requests`）的產品案例在 `../exit-open-requests/`，這裡用模型一起驗。

合併與收斂只有一份：`../exit-open-requests/merge.mjs`。規則、收斂、已知限制、b3 的讀寫點清單都在那邊的 README。

## 每一層擋下什麼

1. **`completed` 要高於 `failed`、`cancelled`。** A、B 都有請求 r；A 在 t1 完成，B 在 t2 > t1 取消。同一層時比秩，完成的會變成取消，寫在請求列上的 `completion_pages_json`、`candidate_count` 就沒了；報告還會因為摘要又把請求設成完成，永遠不收斂。
2. **審查與候選請求的 `failed` 是進行中。** 逾時後再讀一次就用同一個 id 回到 `processing`。算成終止的話，舊的失敗會蓋掉新的嘗試。
3. **最後要比整列的文字。** 兩台在同一毫秒取消同一筆，之前各自在不同時間讀過：層、秩、狀態都相同，`started_at` 不同，雙向匯入後仍不同。
4. **匯入不帶進行中的列。** 本機沒有的請求也不帶，否則兩台會做同一件工作，候選還會有第二筆進行中。

## 四個問題

| 表                             | 進行中                            | 終止                   | 完成        | 會用同一個 id 重開嗎                                                                                |
| ------------------------------ | --------------------------------- | ---------------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| `agent_review_requests`        | `pending` `processing` `failed`   | `cancelled`            | `completed` | `failed` 會：`AgentReviewService.context`、`submit`                                                 |
| `outstanding_cleanup_requests` | `pending`（舊檔 `awaiting_review`） | `cancelled`            | `completed` | 不會；沒有 `processing`、`failed`                                                                   |
| `knowledge_candidate_requests` | `pending` `processing` `failed`   | `cancelled`            | `completed` | `failed` 會：`KnowledgeCandidateService.context`、`submit`                                          |
| `report_synthesis_requests`    | `pending` `processing`            | `failed` `cancelled`   | `completed` | 不會；`retryReportSynthesisRequest` 取消舊的，另建新 id。匯入的摘要能完成任何狀態的請求             |

每個轉移和它的產品函式在 `tables.mjs`。

今天的產品（檔案與串流兩個入口結果相同）：

|                              | 審查                                     | 清理                 | 候選                                             | 報告                         |
| ---------------------------- | ---------------------------------------- | -------------------- | ------------------------------------------------ | ---------------------------- |
| 已取消，另一台稍後讀過       | **復活**                                 | 不會                 | **復活**                                         | **復活**                     |
| 已完成，另一台稍後讀過       | **復活**，`completion_pages_json` 被清空 | 不會                 | **復活**，`candidate_count` 歸零，可重複提交候選 | 不會                         |
| 已完成，另一台稍後取消       | **變成取消**，`completion_pages_json` 沒了 | **變成取消**         | **變成取消**，`candidate_count` 沒了             | 仍是完成                     |
| 逾時失敗，另一台稍後讀過     | 本來就能重開                             | 沒有這個狀態         | 本來就能重開                                     | **復活**                     |
| 已重試，另一台稍後讀舊的     | 沒有這個操作                             | 沒有這個操作         | 沒有這個操作                                     | **新舊兩筆同時進行中**       |
| 雙向各匯入一次就相同         | 否                                       | 時鐘落後或同時就不同 | 否                                               | 否                           |
| 每個專案最多一筆進行中       | 守住（唯一索引、`OpenRequests`）         | 守住（同左）         | **破**：只有程式守，匯入會放進第二筆             | 沒有這個約定                 |
| 結論、候選、摘要那些列       | 都在                                     | 都在                 | 都在                                             | 都在                         |
| 預覽等於寫入                 | 是                                       | 是                   | 是                                               | **否**：摘要完成請求沒算進去 |

清理不會復活，是因為進行中的列只有 `requested_at`，秩不會變大，不是有人擋著。舊檔的 `awaiting_review` 遇到本機仍是 `pending` 的同一筆時，不會依升級規則關閉。

## 引用請求的列

規則只有一份：`references.mjs`。

```
完成(r)        = status 是 completed ∨ 存在 request_id = r 的候選或摘要
                 ∨ r 是審查、有項目、而且每一項都有結論
completed_at   = max(那些列的時間)        candidate_count = 候選的數目
可用(x)        = x 在本機，或這次會寫入
同一個裁決(l, r) = 狀態、裁決時間、reviewed_by、knowledge_id 都相同
ref'           = 可用(row.ref) ? row.ref : 同一個裁決(本機, row) ? 本機.ref : NULL
```

- **補完成**：升級時在收斂之前跑（`completionSql`），讀檔時也用同一條。先收斂再補，已完成的那筆會占掉名額，真正等著做的那筆反而被關掉；`run-upgrade.mjs` 有兩個對照。
- **匯入帶來候選或摘要**：它的請求就完成，不論本機那筆是什麼狀態、用哪一種策略。這是由新列推出的事實，不是改寫既有內容；和報告的 `completeRequestsOfSummaries` 相同，但時間取最晚的子列（今天取最早的）。
- **`ON DELETE SET NULL`**：列照收。請求還沒關閉時引用留空；請求關閉後再匯入一次就補上。同一個裁決裡引用只會從空變成有值，所以不怕匯入的順序。
- **`ON DELETE CASCADE`**：跟著請求走。請求沒帶就一起不帶，算在「未帶入的進行中請求」，不算衝突。

| 外鍵 | 指向 | ON DELETE | 規則 |
| --- | --- | --- | --- |
| `session_decisions.review_request_id` | 審查請求 | SET NULL | 留空或補上 |
| `knowledge_candidates.review_request_id` | 審查請求 | SET NULL | 留空或補上 |
| `knowledge_candidates.request_id` | 候選請求 | CASCADE | 補完成 |
| `report_summaries.request_id` | 報告請求 | CASCADE | 補完成 |
| `agent_review_submissions`、`agent_review_request_items` 的 `request_id` | 審查請求 | CASCADE | 跟著請求走 |
| `outstanding_cleanup_submissions`、`_request_items`、`_proposals` 的 `request_id` | 清理請求 | CASCADE | 跟著請求走 |
| `outstanding_item_events.cleanup_request_id` | 清理請求 | CASCADE | 跟著請求走 |
| 上面四種列彼此的引用：`examined_submission_id`、`request_item_id`、`submission_id`、`outstanding_cleanup_proposal_evidence.proposal_id`、`outstanding_item_events.cleanup_proposal_id` | 清理的子列 | CASCADE | 跟著請求走 |

沒有任何表引用 `metadata_backfill_requests`。清單由 `run-references.mjs` 從真實的結構讀出來核對，多一個外鍵就紅。

**審查請求被弄回進行中，由項目推回完成**：能推回一部分，定案採用。`allJudged` =「有項目，而且每一項都有結論」。

- 清理不會被弄回進行中：進行中的列只有 `requested_at`，秩不會比完成的大。
- 審查由最後一項完成的，公式找得到。
- 審查用 `complete: true` 提早完成的，找不到（已知限制）：弄回進行中以後，它和從來沒完成過的請求是同樣的狀態、同樣的項目結論。案例「review completed with items left」量到留在原機器的是 1 筆提交、3 筆項目，沒有事件；決策都到得了。那台再完成一次就會一起帶過去。
- 反例：最後一項的 Session 被刪除，剩下的都有結論，但請求從沒完成過。公式會說完成；這時已經沒有東西可審，所以沒有損失。

**已知限制**

- 清理的裁決已套用、請求還沒完成時，另一台看得到新的狀態，但少一筆事件。來源機器在完成之前就不用了，那筆事件就永遠缺。
- 另一台在引用補上之前改了同一筆決策的其他欄位時，要「去、回、去」三次檔案才補上；沒有改就只要一次。
- 沒有交出任何候選就完成的候選請求，被弄回進行中後看不出來。沒有列會失去，只是會再做一次。

## 怎麼跑

表中「今天」欄是 2026-12-24 在 `30d3c955d59b61ec116296dbfa428c51a5af3133` 實跑的結果（Node 24.24.0）。b3 已完成，沒有紅的項目。下面「基準變了什麼」寫的是第一次的紅項。

先 `pnpm build`，在 repo 根目錄執行。資料全是合成的，暫存檔在系統暫存區，結束時刪除。

| 指令（`node --no-warnings docs/experiments/exit-request-revival/…`） | 證明什麼 | 今天 | 時間 |
| --- | --- | --- | --- |
| `run-join.mjs` | 合併在五張表上可交換、可結合、冪等：小的列全部窮舉，再加每表 5000 次五份隨機列任意順序；可重試的一定占用名額 | 47 綠 | 約 2 秒 |
| `run-model.mjs` | 五張表各 3000 個隨機順序守住全部性質；回補與候選再從舊庫、途中升級跑一次；合法重開仍可用 | 9 綠 | 約 15 秒 |
| `run-mutants.mjs` | 每個錯版在每張適用的表上都讓它破壞的性質變紅 | 57 綠 | 約 40 秒 |
| `run-references.mjs` | 外鍵清單和真實結構相同；引用的規則在兩台機器能到達的每一個狀態都成立；5 個錯版各自變紅 | 36 綠 | 約 2 秒 |
| `run-product-references.mjs` | 引用的具名案例 × 兩個入口：審查一部分、來回、補上、較新的列、由人改判、清理、補完成 | 122 綠 | 約 5 秒 |
| `run-upgrade.mjs` | 真實 store 上先補完成再收斂候選與回補：每個範圍只剩最新、索引建得起來、重跑零寫入；每一個被收掉的 id 走過每一個入口（讀取、提交內容；回補再加同一把 key 重建、取消），請求表一列都不變 | 69 綠 | 約 3 秒 |
| `run-product-cases.mjs --table agent_review` | 具名案例 × 兩個入口 | 178 綠 4 未涵蓋 | 約 8 秒 |
| `run-product-cases.mjs --table outstanding_cleanup` | 同上 | 118 綠 9 未涵蓋 | 約 5 秒 |
| `run-product-cases.mjs --table knowledge_candidate` | 同上 | 180 綠 5 未涵蓋 | 約 8 秒 |
| `run-product-cases.mjs --table report_synthesis` | 同上 | 172 綠 6 未涵蓋 | 約 8 秒 |
| `run-product-sequences.mjs --table agent_review` | 產品跑隨機順序（41 組 × 25 步），自動縮小反例 | 16 綠 | 約 35 秒 |
| `run-product-sequences.mjs --table outstanding_cleanup` | 同上；時鐘落後與同時的反例要靠具名案例 | 16 綠 | 約 20 秒 |
| `run-product-sequences.mjs --table knowledge_candidate` | 同上 | 17 綠 | 約 35 秒 |
| `run-product-sequences.mjs --table report_synthesis` | 同上 | 15 綠 2 未涵蓋 | 約 35 秒 |

- 結束碼：0 全綠，1 有紅，2 腳本自己失敗或超過 55 秒（印出卡在哪一步），3 沒有紅但有未涵蓋。
- `--baseline`：紅與未涵蓋和 `baseline.json` 完全相同時 0。`run-join`、`run-model`、`run-mutants`、`run-references` 應該全綠，沒有基準，不收這個旗標。`--record` 改寫它自己那一格，不要同時跑兩個。
- **修好以後不加 `--baseline`：全部不能有紅。** 有未涵蓋的那幾個以 3 結束（那張表沒有這個操作），其餘是 0。
- `--seed N`、`--count N` 給隨機腳本。`WI_PRODUCT_ROOT=<另一份已建置的 checkout>` 驗收別的工作目錄。
- 腳本全部同步執行，沒有等待、沒有子行程。

`tables.mjs` 是狀態與轉移的資料；`references.mjs` 是引用請求的列的規則；`truth.mjs` 是契約的純謂詞；`model.mjs` 是參考狀態機；`sequences.mjs` 產生、執行、縮小順序，模型與產品共用；`world.mjs` 接正式 store。除了 `world.mjs` 都不匯入產品。

## 基準變了什麼

沒有刪案例：舊的具名案例都還在，只有「completed there, cancelled here later」依策略拆成兩個，原來的檢查兩邊都有對應的。規則變了的：

- **每個帶著進行中列的舊案例多一條「no open request is written」**，因為現在連本機沒有的、範圍空著的都不能寫。
- 「failed on both, read again there」原本期望失敗與新的嘗試都帶過來（綠），改成「the new attempt is not carried」（紅）：`failed` 是進行中，現在都留在那台機器。
- 清理的「an old file whose review was still awaited」期望改了：那一列是進行中，所以本機那筆不動。原本「要被關閉」的 2 紅因此拿掉；另加「unknown here」，今天會被新增，2 紅。
- 隨機順序的 `settles-open` 拿掉：進行中的列不再要求兩台相同。改查 `completed-stays-completed`（只有一邊完成）、`two-completed-one-by-key`（兩邊都完成）、`one-open-after-a-retry`、`no-open-one-carried`、`results-united`、`upgrade-keeps-the-newest`（最後一個只有模型）。
- 隨機順序多了「兩台同一分鐘關閉」這一步，亂數序列因此改變，預設種子由 1–40 改成 22 與 61–100，已知會破的性質仍全部抓得到。

新案例與新性質帶來的：

- `two-completed-one-by-key` 在報告是紅的：摘要讓本機的請求也完成後，兩份完成同秩但內容不同，今天沒有最後的次序。和 `settles-closed` 同一個原因。
- `two-completed-one-by-key` 不比候選請求的 `candidate_count`：它是候選列的數量，兩台的候選取聯集後就跟著變。另查 `count-is-its-results`：完成的請求記的數量等於它的候選列數。
- `one-open-after-a-retry` 在候選是紅的：匯入放進第二筆。和 `one-open-per-scope` 同一個原因。
- 一台完成、另一台稍後取消或失敗：審查、候選、清理在 `newer-wins` 變紅；報告在 `merge` 時預覽少算一筆更新。
- 本機沒有的進行中請求：四張表都會被新增。
- 兩台都完成：請求列等於其中一份，結果列取聯集。全綠。
- 審查了一部分、還沒完成：引用它的決策要到得了。今天綠，b3 容易弄壞。
- 引用請求的列（`run-product-references.mjs`，新的一格）：32 紅都是新案例。今天會帶進行中的請求，所以引用不是空的、子列也跟著帶；較新的列會把引用清空；只差引用時不會補；被弄回進行中的候選請求仍以進行中帶過去。
- `run-upgrade.mjs` 多 11 綠：收斂前多一筆「有候選、卻是進行中、而且最晚建立」的請求，另加兩筆被弄回進行中的審查。舊的檢查名稱不變。
- 候選的「completed there, open here, merged」原本期望 `merge` 讓它維持進行中（綠），裁定後改成「its result completes it」（紅）。一台完成、另一台稍後取消或失敗，`merge` 之後也要是完成，再多 4 紅。隨機順序多 `published-is-completed` 一紅。

## 代價

- 報告的 `failed` 算終止，所以一台逾時會關掉另一台還在做的同一筆，那邊存摘要會被拒，要按重試。
- 兩台各自重試同一筆報告會產生兩個 id、同一把 key，永遠不會相同。這是現有行為，不列入收斂。

## 前例

- **Kubernetes Job**（`ValidateJobStatusUpdate`）：終止條件設了就不能拿掉，重試在終止之前用 `backoffLimit` 處理。借「終止不可逆」；不借「寫入時拒絕」，因為匯入要合併兩份都合法的歷史。
- **Temporal workflow run**（`mutable_state_state_status.go`）：完成的 run 不能回到執行中，重試是新的 run id。報告的重試相同；審查與候選沿用同一個 id，所以 `failed` 不能照搬成終止。
- **Akka `LWWRegister.merge`**：時間相同時用節點位址決定，所以是全序。借「平手也要有固定順序」；不借「時間最先比」，那正是復活的原因。
- **Akka cluster `Member.highestPriorityOf`**：先比狀態的固定順序，狀態相同才比新舊。借這個次序。
