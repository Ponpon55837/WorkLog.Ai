# p40-rebase：第四階段整體原型搬到新基準

目的：第四階段（#659）的整體原型 `p40-whole` 建在舊基準 `44a4c76b6e56c7cff0b4747dd83d446219821fb8` 上。這裡把它接到新基準，找出過期的假設，重算成本，並把可以先做的三個提交做成 patch。

- 基準：`fa06c42e581a0d450e2b005762accfffce2521d6`；任務書：`251c411426728d509512fe68ff8acc2a290d164e:tools/gate-cloud/brief-p40-rebase.md`。
- 沒有改產品檔。`lab.mjs` 在載入時改字，每一處寫明的字必須剛好出現一次，產品變了就停下來。全部是合成資料。

## 準備

```
node --version            # v26.15.1
pnpm install --frozen-lockfile && pnpm build
cd docs/experiments/p40-rebase
```

第一次執行會用基準提交加 `request-rows.patch` 在系統暫存資料夾建一份產品（約 15 秒）。

## 指令

| 指令                                                                                           | 做什麼                                                                                               | 結果                                                            |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `node run-pairs.mjs ["4b"]`                                                                    | 20 對，每對一段歷史；各跑現在的產品、裁定的字面、採用的式子                                          | 只有 10c 壞（還在的限制），所以以 1 結束                        |
| `node run-random.mjs <台數> <步數> <每段長度> <起始種子>`                                      | 隨機歷史，最後互匯到不動再比較                                                                       | 兩台、三台各約 15,000 步；兩台的種子 1029 違反，見下面          |
| `node run-small.mjs <answers\|deletions> <深度> [第幾份 共幾份]`                               | 小範圍窮舉                                                                                           | 深度 4 分 24 份：answers 4,096 段、deletions 2,204 段，沒有違反 |
| `node run-limits.mjs`                                                                          | 已接受的限制有沒有變糟                                                                               | 10 條，變糟 0                                                   |
| `timeout 120 node run-variants.mjs wrong\|off [第幾批 共幾批]`                                 | 改壞一條式子、刪掉一條規則，看會不會紅                                                               | 隨機歷史抓不到的 8 個由下一列抓                                 |
| `node run-scenes.mjs`                                                                          | 直接情境                                                                                             | 11 個，不符 0                                                   |
| `node run-take-back.mjs`                                                                       | 種子 1029 的最小情境，裁定字面與另一種寫法                                                           | 見下面                                                          |
| `node run-stamp-column.mjs`                                                                    | 版本放在表的一欄，和 stamp 機制合不合                                                                | 見下面                                                          |
| `WHOLE_SQL_LOG=<檔案> node --import ./record-sql.mjs <腳本>`，再 `node check-stale.mjs <檔案>` | 過期清單：原型跑過的每一句 SQL 在新基準的空資料庫上 prepare，加上素材的字面 SQL 與兩個基準的物件差異 | 原型 350 句，0 句過期                                           |
| `node run-cost.mjs [K\|S\|M] [today\|whole] [import\|writes]`                                  | 大小、時間、步數；分段跑要設 `WHOLE_COST_DIR`                                                        | 見「成本」                                                      |
| `WHOLE_PROFILE=1 node --expose-gc run-cost.mjs M whole import`                                 | 匯入多出來的時間與記憶體在哪一段；加 `WHOLE_LEAN=1` 是句子只 prepare 一次                            | 見「成本」                                                      |

環境變數：`WHOLE_JOBS`、`EXAMPLES`、`WHOLE_AS_RULED`／`WHOLE_OFF`／`WHOLE_WRONG`／`WHOLE_TRIAL`（用 `;` 分隔的名稱）、`WHOLE_TODAY=1`（現在的產品）、`WHOLE_PRODUCT`（指定建好的產品）。

列的 ID 是真的隨機值，所以同一個種子的操作相同、ID 的大小順序不同；少數結果只在部分執行出現。

## 搬過來時改了什麼

- `setup.mjs`：基準提交。
- `request-rows.patch`：重接到新基準。
- `lab.mjs` 的 57 處改字全部仍然吻合，沒有改。
- 新增：`record-sql.mjs`、`check-stale.mjs`、`run-take-back.mjs`、`run-stamp-column.mjs`；`run-scenes.mjs` 多一個情境（off「report merge」原本沒有任何檢查抓得到）。

素材裡真的過期的名稱：`search_dirty`（`p40-version-vector`、`p40-version-trigger`、`p40-import-flag`）、`trg_search_knowledge_update` 與 `syncSearchIndex`（`p40-import-flag`、`p40-retention`）、`rebuildIndex`（`p40-retention`）。搜尋改成投影之後它們都不在了。`check-stale.mjs` 列出每一處。

## 種子 1029：取回只刪專案那一筆不夠

刪專案 → 用不含某份報告的舊檔取回 → 再刪專案 → 收到別台的那份報告。

- 裁定的字面：第一次刪除留下的紀錄（`with_project` = 該專案）又生效，那份報告被擋，另一台有、這台沒有。舊基準也會。
- 另一種寫法（`WHOLE_TRIAL="take back forgets what went with it"`）：取回時連 `with_project` = 該專案的紀錄一起刪。讀取時不用再看專案，式子變成 `擋(x) ⟺ (表, id) ∈ 紀錄 ∨ 擋(檔案裡的上層)`。

另一種寫法下，種子 1029、兩台 15,000 步、三台 5,040 步、deletions 深度 3 都沒有違反，成對情境不變，情境的正確結果也不變；錯版「the first deletion record stays」不再造成差別，所以 `run-scenes.mjs` 會說它「不符」。採用哪一種由主會話裁定；預設仍是裁定的字面。

## 版本放在表的一欄

`vv` 當成 stamp 的一種（`STAMP_COLUMNS` 加一格）就和既有的 trigger 相容：改一列只動一次計數器，匯入在寫列之後單獨寫 `vv` 不動計數器，和內容一起寫會被擋。`session_decisions` 與 `knowledge_pages` 現在不是 stamped 表，要一起變成。

## patches：可以先做的三個提交

| 檔案                      | 內容                                                          |
| ------------------------- | ------------------------------------------------------------- |
| `1-fields.patch`          | 欄位表 `project-data-fields.ts`；`PARENT_REFERENCES` 由它產生 |
| `2-request-rows.patch`    | 知識頁更新請求改成列                                          |
| `3-deletion-record.patch` | 刪除紀錄與清空引用（含 1，因為從欄位表產生）                  |
| `3-after-1.patch`         | 同上，套在 1 上面                                             |
| `2-after-3.patch`         | 2，套在 1 加 3 上面（兩個 migration 都留，欄位表多一張表）    |

前三份各自可以 `git apply` 到基準；`1` → `3-after-1` → `2-after-3` 可以依序套。migration 的位置是 `schema-migrations.ts` 的 `MIGRATIONS` 尾端，編號 78（疊加時 78、79）是佔位，由主會話分配。

產品還沒有「取回專案」的入口：`WorkIntelligenceStore.takeBackProject` 只有測試在用。提交 3 單獨上線時，刪掉的專案就不能用匯入放回來。

### 產品測試的結果

都沒有改既有測試的斷言，所以下面的紅燈是開工時要處理的清單。`1`、`3` 只新增測試檔與夾具；`2` 只補夾具。

| patch | 跑了什麼                                  | 剩下的紅燈                                                                             |
| ----- | ----------------------------------------- | -------------------------------------------------------------------------------------- |
| 1     | 相關的 127 檔：1,932 過、1 紅             | 登記：`query-contract-inventory`（多一個提到 `session_links` 的檔）                    |
| 2     | 相關的 storage 182 檔、server 與 mcp 全套 | storage 55 項、mcp 7 項、server 2 項。改期望值、登記與計數、夾具三類，沒有「資料錯了」 |
| 3     | storage 191 檔、server 與 mcp 全套        | storage 34 項：規則改變 13、登記 4、夾具 17；mcp 1 項（夾具）；server 1,274 項全過     |

提交 3 的 13 項「規則改變」要主會話確認新的期望值：`project-data-transfer` 3、`session-deletion-two-databases` 3、`report-versions` 1、`import-supersede-plan` 2、`project-data-cross-project` 2、`request-merge` 2。

每個新 migration 都要補的夾具：把它列進「先留著不跑」的清單（`git-checkout-root`、`schema-migration-67`、`checkout-migration`、`schema-migrations` 11 項），以及 `derived-reset`、`session-maintenance`、`schema-33-upgrade`、`tests/mcp/server.test.ts` 開舊庫的測試。刪欄位的還要在 `undoSchemaMigration` 加一格。

## 成本

新的合成庫，Node 26.15.1，同一台機器，一次只跑一個。K＝1,000 筆 Session（本輪新增的級距），S＝5,000，M＝20,000。原 README 沒有成本表，所以「原」是同一支腳本在舊基準重跑的。每格是「現在的產品 → 整體原型」。新基準 K 跑 2 次，S 跑 3 次，M 是 3 次對 2 次，取平均；舊基準 K 跑 2 次，S、M 各 1 次。

|                                        | 原（舊基準）           | 現在（新基準）                       |
| -------------------------------------- | ---------------------- | ------------------------------------ |
| K 匯入空的電腦                         | 1.10 → 1.50 秒（+36%） | 0.81 → 1.28 秒（+58%）               |
| K 同一份再匯                           | 0.44 → 0.67（+53%）    | 0.42 → 0.67（+58%）                  |
| K 兩台各改 1%                          | 0.57 → 0.81（+43%）    | 0.50 → 0.77（+54%）                  |
| S 匯入空的電腦                         | 4.82 → 6.58（+37%）    | 3.61 → 5.69（+58%）                  |
| S 同一份再匯                           | 2.11 → 3.10（+47%）    | 2.06 → 3.24（+57%）                  |
| S 兩台各改 1%                          | 2.37 → 3.34（+41%）    | 2.16 → 3.32（+53%）                  |
| M 匯入空的電腦                         | 19.5 → 23.1（+18%）    | 11.3 → 18.7（+65%）                  |
| M 同一份再匯                           | 8.29 → 12.0（+45%）    | 8.14 → 12.7（+56%）                  |
| M 兩台各改 1%                          | 9.19 → 15.0（+64%）    | 8.54 → 13.6（+59%）                  |
| M 記憶體高點（堆上限 8 GB）            | 2.09 → 2.87 GB         | 1.51 → 2.02～2.86 GB                 |
| M 資料庫                               | 401 MB                 | 563 MB（產品自己變大，不是第四階段） |
| 版本占匯出檔                           | +1.4%                  | +1.4%                                |
| 版本表 M                               | 36,509 列，1.80 MB     | 一樣                                 |
| 刪掉 4,001 筆 Session 的專案留下的紀錄 | 5,485 列，0.38 MB      | 一樣                                 |

每次寫入的 VM 步數（M）：

|                   | 原        | 現在      |
| ----------------- | --------- | --------- |
| 改 Session 標題   | 572 → 641 | 583 → 652 |
| 只改 Session 時間 | 886 → 886 | 912 → 912 |
| 改 Knowledge 標題 | 421 → 498 | 387 → 464 |
| 複查決策          | 70 → 173  | 70 → 173  |
| 完成未完成項目    | 230 → 296 | 230 → 296 |
| 改知識頁標題      | 193 → 259 | 193 → 259 |

每次寫入多出來的步數和舊基準一模一樣。

### 時間與記憶體是寫法還是規則

- **記憶體是量法，不是規則。** 量測把堆上限開到 8 GB，V8 就不急著回收。改成後端匯入 bench 用的 1,024 MB（`--max-semi-space-size=2`），高點是 1.04 → 1.11 GB；1,536 MB 是 1.02 → 1.24 GB。計劃期間真正留著的約 74 MB，其中 60 MB 是兩邊的內容陣列，產品可以比完就丟。
- **時間大部分是寫法。** M 級匯入空的電腦多 7.4 秒，掛點合計 6.6 秒：每寫一列就把它再讀出來並寫版本 4.0、擋刪除紀錄 0.9、開頭讀兩邊 0.75、拆引用 0.55。只把句子改成 prepare 一次（`WHOLE_LEAN=1`），第一項就剩 1.4 秒。同一份再匯的 4.6 秒裡，開頭把本機的列整列再讀一次佔 1.8～2.1 秒；產品在 `project-data-transfer.ts` 的 `existingRowsById` 已經有這些列。
- **版本規則的下限很小。** 讀、解析、比較 56,509 個版本約 0.1 秒，另外寫一次約 0.09 秒。內容逐格比較沒有單獨量。
- **刪除規則已經寫進產品量過。** 提交 3 對純基準（M，各 2 次）：空的電腦 11.6 → 12.4 秒（+6%），同一份再匯 8.15 → 8.09，各改 1% 8.79 → 8.77，記憶體 1.51 → 1.51 GB。三個提交疊起來跑一次：11.5、8.07、8.45 秒。

原型的百分比不能當成產品的預估；提交 5 要在產品裡重量。

## 限制

- 選定、取回、還原後換作者由腳本呼叫，產品還沒有畫面與 API。
- 原型的版本隨檔案另外傳，沒有放進匯出格式；知識頁四處匯入策略沒有收成一支。這兩件屬於提交 5。
- 串流匯入、立即清除（secure_delete 與 WAL）、Knowledge 候選、補登與清理請求沒有進隨機歷史。
- 過期清單裡有代入（`${}`）的素材 SQL 只計數，沒有逐句查。
