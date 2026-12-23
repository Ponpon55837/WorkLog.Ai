# 其他四種請求匯入後會不會復活：獨立驗收素材

#659 出口批次 b3 的同類搜尋。這一輪沒有改產品，基準是 `471ce8b419fd8b1fe65f69de6bdcf06a008e8739`。回補請求（`metadata_backfill_requests`）由 `../exit-open-requests/` 驗收，這裡只拿它問「一個函式夠不夠」。

```
層(r)   = 狀態所在的層；同 id 的本機操作不會從高層回到低層。層 0 = 還能往下走（進行中）
秩(r)   = max(requested_at, started_at, completed_at)
鍵(r)   = (層, 秩, 狀態順序, 整列的文字)          狀態順序：… < failed < cancelled < completed
merge(current, row) = 鍵較大的那一列                全序上的 max ⟹ 交換、結合、冪等
```

## 先看反例：「每表一組終止狀態」不夠

1. **報告請求要三層，不能是一個集合。** A、B 都有請求 r；A 在 t1 完成 r，存下摘要 s；B 在 t2 > t1 取消 r。`failed`、`cancelled`、`completed` 同層時比秩，B→A 讓 A 的 r 變 `cancelled`，但 s 還在；A→B 帶來 s，`completeRequestsOfSummaries` 又把 B 的 r 設成 `completed`。雙向各匯入一次後兩台仍不同，再匯入同一個檔案還會再寫入。`completed` 要高於 `failed`、`cancelled`，今天的 `compareCompletion` 就是這樣。
2. **審查與候選請求的 `failed` 不能算終止。** 逾時後再讀一次就用同一個 id 回到 `processing`。算成終止的話，舊的失敗會蓋掉新的嘗試。
3. **還差最後一個比較。** 兩台在同一毫秒取消同一筆，之前各自在不同時間讀過：層、秩、狀態都相同，`started_at` 不同，雙向匯入後仍不同。最後要比整列的文字。清理沒有 `started_at`，隨機順序找不到這種反例；其他四張表都有，五張一起比就不用特例。

改成「每表一個有序分層」並補上第 3 點後，同一個函式五張表都適用。

## 四個問題

| 表                             | 層 0（進行中）                    | 層 1                   | 層 2        | 會用同一個 id 重開嗎                                                                                |
| ------------------------------ | --------------------------------- | ---------------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| `agent_review_requests`        | `pending` `processing` `failed`   | `cancelled` `completed` |             | `failed` 會：`AgentReviewService.context`、`submit`                                                 |
| `outstanding_cleanup_requests` | `pending`（舊檔 `awaiting_review`） | `cancelled` `completed` |             | 不會；沒有 `processing`、`failed`                                                                   |
| `knowledge_candidate_requests` | `pending` `processing` `failed`   | `cancelled` `completed` |             | `failed` 會：`KnowledgeCandidateService.context`、`submit`                                          |
| `report_synthesis_requests`    | `pending` `processing`            | `failed` `cancelled`   | `completed` | 不會；`retryReportSynthesisRequest` 取消舊的，另建新 id。匯入的摘要能完成任何狀態的請求             |

每個轉移和它的產品函式在 `tables.mjs`。

今天的產品（檔案與串流兩個入口結果相同）：

|                              | 審查                                     | 清理                 | 候選                                             | 報告                         |
| ---------------------------- | ---------------------------------------- | -------------------- | ------------------------------------------------ | ---------------------------- |
| 已取消，另一台稍後讀過       | **復活**                                 | 不會                 | **復活**                                         | **復活**                     |
| 已完成，另一台稍後讀過       | **復活**，`completion_pages_json` 被清空 | 不會                 | **復活**，`candidate_count` 歸零，可重複提交候選 | 不會                         |
| 逾時失敗，另一台稍後讀過     | 本來就能重開                             | 沒有這個狀態         | 本來就能重開                                     | **復活**                     |
| 已重試，另一台稍後讀舊的     | 沒有這個操作                             | 沒有這個操作         | 沒有這個操作                                     | **新舊兩筆同時進行中**       |
| 雙向各匯入一次就相同         | 否                                       | 時鐘落後或同時就不同 | 否                                               | 否                           |
| 每個專案最多一筆進行中       | 守住（唯一索引、`OpenRequests`）         | 守住（同左）         | **破**：只有程式守，匯入會放進第二筆             | 沒有這個約定                 |
| 結論、候選、摘要那些列       | 都在                                     | 都在                 | 都在                                             | 都在                         |
| 預覽等於寫入                 | 是                                       | 是                   | 是                                               | **否**：摘要完成請求沒算進去 |

清理不會復活，是因為進行中的列只有 `requested_at`，秩不會變大，不是有人擋著。舊檔的 `awaiting_review` 遇到本機仍是 `pending` 的同一筆時，不會依升級規則關閉。

## 怎麼跑

先 `pnpm build`，在 repo 根目錄執行。資料全是合成的，暫存檔在系統暫存區，結束時刪除。

| 指令（`node --no-warnings docs/experiments/exit-request-revival/…`） | 證明什麼                                                   | 今天                   | 時間     |
| -------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------- | -------- |
| `run-join.mjs`                                                       | 建議的合併在五張表上都是 join；原提案差在哪                | 30 綠                  | 約 1 秒  |
| `run-model.mjs`                                                      | 五張表各 3000 個隨機順序守住全部性質，合法重開仍可用       | 12 綠                  | 約 12 秒 |
| `run-mutants.mjs`                                                    | 每個錯版都讓它破壞的性質變紅                               | 18 綠                  | 約 8 秒  |
| `run-product-cases.mjs --table agent_review`                         | 具名案例 × 兩個入口                                        | 52 綠 16 紅 3 未涵蓋   | 約 5 秒  |
| `run-product-cases.mjs --table outstanding_cleanup`                  | 同上                                                       | 42 綠 6 紅 6 未涵蓋    | 約 4 秒  |
| `run-product-cases.mjs --table knowledge_candidate`                  | 同上                                                       | 48 綠 20 紅 3 未涵蓋   | 約 5 秒  |
| `run-product-cases.mjs --table report_synthesis`                     | 同上                                                       | 48 綠 16 紅 4 未涵蓋   | 約 4 秒  |
| `run-product-sequences.mjs --table agent_review`                     | 產品跑隨機順序（40 組 × 25 步），自動縮小反例              | 7 綠 4 紅              | 約 25 秒 |
| `run-product-sequences.mjs --table outstanding_cleanup`              | 同上；時鐘落後與同時的反例要靠具名案例                     | 11 綠                  | 約 15 秒 |
| `run-product-sequences.mjs --table knowledge_candidate`              | 同上                                                       | 6 綠 5 紅              | 約 25 秒 |
| `run-product-sequences.mjs --table report_synthesis`                 | 同上                                                       | 6 綠 5 紅 1 未涵蓋     | 約 35 秒 |

- 結束碼：0 全綠，1 有紅，2 腳本自己失敗或超過 55 秒（印出卡在哪一步），3 沒有紅但有未涵蓋。
- `--baseline`：紅與未涵蓋和 `baseline.json` 完全相同時 0。`--record` 改寫它自己那一格，不要同時跑兩個。
- **修好以後不加 `--baseline`：全部不能有紅。** 有未涵蓋的那幾個以 3 結束（那張表沒有這個操作），其餘是 0。
- `--seed N`、`--count N` 給隨機腳本。`WI_PRODUCT_ROOT=<另一份已建置的 checkout>` 驗收別的工作目錄。
- 腳本全部同步執行，沒有等待、沒有子行程。

`tables.mjs` 是狀態、分層、轉移的資料；`truth.mjs` 是契約的純謂詞；`model.mjs` 是參考狀態機；`sequences.mjs` 產生、執行、縮小順序，模型與產品共用；`world.mjs` 接正式 store。前四個都不匯入產品。

## 修法要守的事（由主會話定案）

1. `planExistingRow` 在 `newer-wins` 時對這些表用上面的鍵；`merge` 策略照舊不改既有列。
2. `knowledge_candidate_requests` 加進 `OPEN_REQUEST_STATUSES`：`pending`、`processing`、`failed`。
3. 摘要會完成的請求要在算 digest 之前就列為更新，並採用檔案裡的整列。
4. 如果定案是「匯入不帶進行中的列」，第 1 點仍然需要：兩邊都終止的列還是要比。

在暫存副本照 1 到 3 試改過已建置的產品（不在 repo 裡），四張表的具名案例與隨機順序都沒有紅。

代價：

- 報告的 `failed` 算終止，所以一台逾時會關掉另一台還在做的同一筆，那邊存摘要會被拒，要按重試。
- 審查、清理、候選若一台完成、另一台稍後取消，結果是 `cancelled`，完成的那台會失去 `completion_pages_json` 或 `candidate_count`；結論與候選的列還在。這是「先比秩」的結果，今天也是如此。三張表也把 `completed` 放到最高一層就能避免，而且五張表的規則會一致。
- 兩台各自重試同一筆報告會產生兩個 id、同一把 key，永遠不會相同。這是現有行為，不列入收斂。

## 前例

- **Kubernetes Job**（`ValidateJobStatusUpdate`）：終止條件設了就不能拿掉，重試在終止之前用 `backoffLimit` 處理。借「終止不可逆」；不借「寫入時拒絕」，因為匯入要合併兩份都合法的歷史。
- **Temporal workflow run**（`mutable_state_state_status.go`）：完成的 run 不能回到執行中，重試是新的 run id。報告的重試相同；審查與候選沿用同一個 id，所以 `failed` 不能照搬成終止。
- **Akka `LWWRegister.merge`**：時間相同時用節點位址決定，所以是全序。借「平手也要有固定順序」；不借「時間最先比」，那正是復活的原因。
