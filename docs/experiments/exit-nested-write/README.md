# 巢狀寫入「丟錯就沒寫入」：獨立驗收素材

#659 出口批次 D 的第一步。素材寫成時沒有改產品，基準是 `471ce8b419fd8b1fe65f69de6bdcf06a008e8739`；之後產品改了兩次：巢狀寫入用保存點（c0），兩個批次整批一個交易、環境類錯誤整批丟出、寫入後的讀回移進交易（c1）。本頁的「今天」是 c1 之後的結果；「候選」欄、〈先看這三件事〉第 1 點、〈既有測試與工作量〉與 `baseline.json` 是素材寫成時的紀錄。

```
P1  ∀ 深度：runImmediateTransaction(op) 丟錯 ⟹ op 的寫入為空，它登記的提交後動作只執行 abandoned、各一次
P2  引擎退回整個交易 ⟹ 之後的寫入都不留下，整次呼叫丟出第一個原因
P3  op 成功 ⟹ 寫入與提交後動作的順序和現在相同
```

## 先看這三件事

1. **候選有一個漏洞：第二次失去交易時沒有重開注定退回的交易。** 最小反例（`run-trees.mjs` 縮出來的）：

   ```
   外層
     巢狀 A（錯誤被接住，繼續）
       巢狀 B（錯誤被接住，繼續）
         RAISE(ROLLBACK)          第一次失去交易，候選 BEGIN 了一個注定退回的交易
       RAISE(ROLLBACK)            這個交易也被引擎退回，錯誤穿過 A
     寫入 x                       autocommit：x 留在資料庫，外層仍丟出第一個原因
   ```

   原因：`runNested` 的 catch 用 `!lostTransactions.has(db)` 同時決定「記原因」和「重開」。原因只記一次是對的，重開要看 `db.isTransaction`。這不是候選註解寫的已知界線，因為兩次錯誤都穿過了巢狀邊界。`run-mutants.mjs` 的第二個對照把兩件事分開，漏洞就消失。產品裡目前沒有找到會這樣巢狀兩層再直接寫入的呼叫（讀碼）。

2. **已知界線在產品裡走得到，但只會遺失原因，不會留下寫入。** 今天只剩交接檔匯入一處，見〈已知界線〉。
3. **`carry_time_hashes` 曾蓋掉原因**（磁碟滿時丟出 `no such savepoint: carry_time_hashes`），c0 已修：只在交易還在時退回保存點。

## 怎麼跑

先 `pnpm build`，在 repo 根目錄執行 `node --no-warnings docs/experiments/exit-nested-write/<腳本>`。資料全是合成的，暫存檔在系統暫存區，結束時刪除。

| 腳本                 | 證明什麼                                                     | 今天        | 候選       | 時間  |
| -------------------- | ------------------------------------------------------------ | ----------- | ---------- | ----- |
| `run-trees.mjs`      | 20000 棵隨機巢狀樹，產品與真值模型相同；紅的附最小反例       | 21 綠 2 紅  | 20 綠 3 紅 | 12 秒 |
| `run-flows.mjs`      | 兩個真實流程：第二筆中途失敗、交易被退回、迴圈的讀取失去交易 | 27 綠 0 紅  | 24 綠 2 紅 | 2 秒  |
| `run-savepoints.mjs` | 自己開保存點的那一處，磁碟滿時丟出什麼                       | 4 綠 0 紅   | 3 綠 1 紅  | 1 秒  |
| `run-mutants.mjs`    | 9 個錯版各自讓它破壞的性質變紅，2 個對照沒有多出紅的         | 11 綠       | （同一份） | 16 秒 |

- `--candidate <packages/storage/dist 的路徑>`：驗收套了候選並建置過的另一份程式。`run-trees.mjs --embedded` 用這裡附的 `candidate.mjs`（候選經 tsc 的輸出）。
- `--baseline`：紅的和 `baseline.json` 完全相同時結束碼 0。結束碼：0 全綠，1 有紅，2 腳本自己失敗或超過 55 秒（印出卡在哪一步）。
- `--seed N`、`--count N` 給 `run-trees.mjs`。
- 腳本全部同步執行，沒有等待、沒有子行程。

`model.mjs` 是真值模型，不匯入產品、不執行 SQL；`trees.mjs` 產生、縮小、印出一棵樹；`driver.mjs` 在真的 `node:sqlite` 連線上執行同一棵樹。

## 性質怎麼分

- `P2 (lost again)`：引擎退回了兩次以上，每次的錯誤都穿過巢狀邊界。
- `boundary`：退回的錯誤在穿過任何巢狀邊界之前就被接住（候選註解寫的界線）。只多要求一件事：整次呼叫不得回報成功，候選做到了。
- 失敗種類：一般錯誤、`RAISE(ABORT)`、`RAISE(ROLLBACK)`、`INSERT OR ROLLBACK`、磁碟滿（`max_page_count`）寫一列與寫多列。**磁碟滿有兩種結果**：寫一列時退回整個交易，會寫多列且可能中止的語句只退回自己。`run-trees.mjs` 開頭直接問引擎，和模型的表對照。
- 另外包含：提交時才發現的外鍵違反、會丟錯的 `abandoned`、自己開的保存點、每棵樹之後在同一條連線再做一次正常寫入。四十棵裡有一棵用 WAL 檔案，其餘在記憶體。

## 真實流程

外層是 `store.withCompatibleSchema(...)`，和 `apps/mcp/src/server.ts:744` 相同；REST 沒有外層交易，兩個批次函式自己開一個。今天的結果（`run-flows.mjs` 走的是 MCP 那一路；REST 那一路見 `tests/storage/batch-atomicity.test.ts` 與 `tests/server/batch-atomicity.test.ts`）：

- 匯入三個交接檔、第二個寫事件時 `RAISE(ABORT)`：只有第二筆失敗，什麼都不留下；第一、三筆完整保存。
- 同一情況換成 `RAISE(ROLLBACK)`：整批零寫入，呼叫丟出那個原因。
- metadata 回補第二筆中途失敗：回報失敗的那一筆沒有任何寫入。
- 忙碌、唯讀、磁碟滿、磁碟讀寫錯誤、不是資料庫檔：整批以原錯誤結束，什麼都不寫。

改前（基準）是：第二個 Session 留下 0 個事件且重試補不上；`RAISE(ROLLBACK)` 時第三個檔案以 autocommit 留下；回補回報失敗的那筆 verification 已經寫入。

## 已知界線：接住 SQL 錯誤後仍在交易裡繼續

```bash
git grep -nE "\bcatch\b" -- packages/storage/src apps/mcp/src
```

逐一看過，排除只包 JSON、路徑、Git、檔案的，剩下包到 SQL 的：

| 位置                                                                                                   | 判斷                                                                                                                          |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `store.ts` `importHandoffs` 的逐檔迴圈                                                                 | **走得到**。檔案與資料夾在交易之前就讀完（`observeHandoffImport`），迴圈內只有資料庫讀寫。下一個寫入一定先進巢狀入口，會被拒絕；沒有下一個時外層提交前會檢查。錯誤代碼屬於環境類時整批以原錯誤結束 |
| `metadata-backfill-service.ts` `applyMetadataBackfill` 的逐筆迴圈                                      | 走不到。寫入後的讀回在巢狀之內，之外沒有讀取。迴圈後的 `getMetadataBackfillContext` 先呼叫 `recoverStale`，也是巢狀入口 |
| `metadata-backfill-service.ts` `observeMetadataBackfill`                                               | 走不到。MCP 在交易開始前就呼叫，結果當參數傳入                                                                                |
| `recoverStale`（回補、報告、候選、審查）、`syncIndexForRead`、`syncPaths`                              | 走不到。只接 schema 改變，其他照丟；那個錯由外層的閘門產生，巢狀不跑閘門                                                      |
| `agent-read-audit-service.ts` `record`                                                                 | 走不到。寫入本身是 `runImmediateTransaction`，MCP 在交易之外、讀取回覆之後呼叫                                                |
| `attention-service.ts` `list`、`knowledge-candidates.ts` `contextBacklog`                              | 走不到。只由讀取工具呼叫，不在寫入交易裡                                                                                      |
| `store.ts` 提交後動作裡的各個 catch、`knowledge-service.ts` 的範圍提示                                 | 走不到。提交之後才執行                                                                                                        |
| `project-location-service.ts` `updateRootPath`                                                         | 不繼續：換成另一個錯丟出，整次呼叫失敗。交易被退回時原因也會被換掉                                                            |
| `store.ts` `withCompatibleSchema`、兩個刪除服務、`pre-write-backup.ts`、`database-initialization.ts`   | 不繼續：接住的是整個交易，或接住後重丟                                                                                        |
| `database-redaction.ts`、`database-open.ts`、`backup.ts`、`project-data-export.ts`、`upgrade-space.ts` | 不經過 `runImmediateTransaction`，或在它開始之前                                                                              |

所以留下寫入的情況是 0 處，遺失原因的情況當時是 1 處：匯入在兩筆之間讀取時失去外層交易，丟出 `The database rolled this transaction back.`，資料庫沒有變。那個損失是在讀取的位置植入一般錯誤；真的讀取要遇到 I/O 錯誤或記憶體不足才會讓 SQLite 退回交易，而 I/O 錯誤屬環境類，會帶原因丟出。

2026-12-27 更新：MCP 寫入不再包外層交易，每筆的讀取在匯入的交易開始前各自完成，所以這個損失不再存在。`run-flows.mjs` 的「handoffs, a read between two items」改為斷言新行為：另一條連線在兩筆讀取之間提交，匯入正常完成，每次讀取都看到它之前已提交的內容。

## 自己寫 SAVEPOINT 的地方

```bash
git grep -nE "SAVEPOINT|ROLLBACK TO" -- 'packages/*/src/*' 'apps/*/src/*'
```

只有 `stored-time-hashes.ts` 一處（另一個命中是 `query/read-probe.ts` 的語句樣式）。改前它的 `finally` 在交易已不在時仍執行 `ROLLBACK TO`，新錯誤取代了 `database or disk is full`，`databaseUnavailableReason` 也就認不出磁碟滿；c0 之後只在交易還在時退回。

其他自己寫 `ROLLBACK` 的地方都有 `isTransaction` 判斷，或把 `ROLLBACK` 自己的錯接住，沒有同樣的問題。

## 既有測試與工作量

套上候選後變紅的既有測試：**0 個**。兩份各自建置的程式（基準、只多了候選的 `sqlite-transaction.ts`），Node v24.24.0：

| 套件                    | 沒套                                   | 套上 | 逐條狀態不同 |
| ----------------------- | -------------------------------------- | ---- | ------------ |
| `packages/storage`      | 4628 過、15 略過、1 個預期失敗（4644） | 相同 | 0            |
| `apps/mcp`              | 687 過、2 略過（689）                  | 相同 | 0            |
| `apps/server`           | 1207 過、15 略過（1222）               | 相同 | 0            |
| `packages/desktop-core` | 3305 過、9 略過（3314）                | 相同 | 0            |

```bash
cd <套件>
../../node_modules/.bin/vitest run --root ../.. --config <套件>/vitest.config.ts --maxWorkers=2 --reporter=default --reporter=json --outputFile.json=<檔案>
# desktop-core 另加 tests/desktop-core，和它的 test script 相同
```

比對的是 JSON 報告裡每個測試的狀態。`migration-interruption.test.ts` 有四個測試把隨機種子寫在名稱裡，比對時去掉種子；兩邊都通過。0 個變紅也表示：沒有既有測試記下舊的半套行為，也沒有測試看得到上面的漏洞。

工作量：`test:work` 在 v24.24.0 上一定失敗，因為基準要 Node 26.15.1，而 v24 沒有 `StatementSync.stat`，量不到 VM steps。改用同一個量測、不對照基準：

```bash
node packages/storage/bench/read-paths.bench.mjs 5000 --work --emit=<檔案>
node packages/storage/bench/read-paths.bench.mjs 5000 --work --verify-cold --emit=<檔案>
```

| 量測   | 案例 | 格數 | 不同 |
| ------ | ---- | ---- | ---- |
| 一般   | 104  | 743  | 0    |
| `cold` | 104  | 744  | 0    |

- 比的是語句數、列數、位元組、寫入列數、`appliesToUnits`、FTS 段數、連線數與結果雜湊。**VM steps 未查**，要在 Node 26.15.1 上補。
- 這個量測看不到保存點的成本：`read-probe.ts` 的 `TRANSACTION_CONTROL` 讓 `exec` 的 SAVEPOINT、RELEASE 不計入。

## 前例

- **SQLite〈Response To Errors Within A Transaction〉與 `vdbeaux.c`**：FULL、IOERR、NOMEM、INTERRUPT 可能退回整個交易，要用 autocommit 狀態判斷。借這個判斷方式。不借它建議的「一律再下 ROLLBACK」，因為內層失敗不該賠掉外層。
- **SQLite〈SAVEPOINT〉**：`ROLLBACK TO` 不會結束保存點，要再 `RELEASE`；釋放最外層的保存點等於 COMMIT。借前者。後者說明為什麼失去交易後自己開保存點會真的提交。
- **better-sqlite3 `transaction.js`**：巢狀用保存點，catch 裡先看 `inTransaction` 再退回。借這個結構。不借它對失去交易的處理：它只重丟，外層接住後的寫入會變成 autocommit。
- **Django `atomic` 的 `needs_rollback`**：內層退不回時標記外層只能退回，之後的查詢都拒絕。借「注定退回」的狀態。不借拒絕所有查詢：這裡的直接寫入不經過包裝，只能讓它寫進一個注定退回的交易。
