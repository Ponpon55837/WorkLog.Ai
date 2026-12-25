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

| 指令 | 做什麼 | 結果 |
| --- | --- | --- |
| `node run-pairs.mjs ["4b"]` | 20 對，每對一段歷史；各跑現在的產品、裁定的字面、採用的式子 | 只有 10c 壞（還在的限制），所以以 1 結束 |
| `node run-random.mjs <台數> <步數> <每段長度> <起始種子>` | 隨機歷史，最後互匯到不動再比較 | 兩台、三台各約 15,000 步；兩台的種子 1029 違反，見下面 |
| `node run-small.mjs <answers\|deletions> <深度> [第幾份 共幾份]` | 小範圍窮舉 | 深度 4 分 24 份：answers 4,096 段、deletions 2,204 段，沒有違反 |
| `node run-limits.mjs` | 已接受的限制有沒有變糟 | 10 條，變糟 0 |
| `timeout 120 node run-variants.mjs wrong\|off [第幾批 共幾批]` | 改壞一條式子、刪掉一條規則，看會不會紅 | 隨機歷史抓不到的 8 個由下一列抓 |
| `node run-scenes.mjs` | 直接情境 | 11 個，不符 0 |
| `node run-take-back.mjs` | 種子 1029 的最小情境，裁定字面與另一種寫法 | 見下面 |
| `node run-stamp-column.mjs` | 版本放在表的一欄，和 stamp 機制合不合 | 見下面 |
| `WHOLE_SQL_LOG=<檔案> node --import ./record-sql.mjs <腳本>`，再 `node check-stale.mjs <檔案>` | 過期清單：原型跑過的每一句 SQL 在新基準的空資料庫上 prepare，加上素材的字面 SQL 與兩個基準的物件差異 | 原型 350 句，0 句過期 |
| `node run-cost.mjs [S\|M] [today\|whole] [import\|writes]` | 大小、時間、步數；分段跑要設 `WHOLE_COST_DIR` | 見「成本」 |
| `WHOLE_PROFILE=1 node --expose-gc run-cost.mjs M whole import` | 匯入多出來的時間與記憶體在哪一段 | 見「成本」 |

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

| 檔案 | 內容 |
| --- | --- |
| `1-fields.patch` | 欄位表 `project-data-fields.ts`；`PARENT_REFERENCES` 由它產生 |
| `2-request-rows.patch` | 知識頁更新請求改成列 |
| `3-deletion-record.patch` | 刪除紀錄與清空引用（含 1，因為從欄位表產生） |
| `3-after-1.patch` | 同上，套在 1 上面 |
| `2-after-3.patch` | 2，套在 1 加 3 上面（兩個 migration 都留，欄位表多一張表） |

前三份各自可以 `git apply` 到基準；`1` → `3-after-1` → `2-after-3` 可以依序套。migration 的位置是 `schema-migrations.ts` 的 `MIGRATIONS` 尾端，編號 78（疊加時 78、79）是佔位，由主會話分配。

產品還沒有「取回專案」的入口：`WorkIntelligenceStore.takeBackProject` 只有測試在用。提交 3 單獨上線時，刪掉的專案就不能用匯入放回來。

<!-- tests -->

<!-- cost -->

## 限制

- 選定、取回、還原後換作者由腳本呼叫，產品還沒有畫面與 API。
- 原型的版本隨檔案另外傳，沒有放進匯出格式；知識頁四處匯入策略沒有收成一支。這兩件屬於提交 5。
- 串流匯入、立即清除（secure_delete 與 WAL）、Knowledge 候選、補登與清理請求沒有進隨機歷史。
- 過期清單裡有代入（`${}`）的素材 SQL 只計數，沒有逐句查。
