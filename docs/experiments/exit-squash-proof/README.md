# 把遷移 47–75 合成一次：證明工具與原型

用來回答（#659）：1.7.36 是 schema 46，開發分支是 75。發佈 1.8.0 前把 47–75 合成一次遷移，怎麼知道合成的那一次是對的？

- 起點：`08266c76c53cb6ac4bc4d51221c9b667dc0d1022`。只新增這個資料夾，沒有改產品。產品以建置後的 `packages/storage/dist` 載入，在記憶體裡替換，磁碟上的檔案不動。
- 資料全是合成的。

## 結論

`squash.mjs` 是一個通過證明的原型：144 個起始檔（含 S、M 大檔）逐版升級與合成升級的結果沒有差異。合成值得做的理由是程式變少、步驟之間沒有中間狀態，**不是速度**：小檔的遷移時間約剩一半（省不到 0.2 秒），94 MB 以上的檔只少 5%。

## 執行

需要 Node 26.15.1，先 `pnpm install --frozen-lockfile && pnpm build`。在這個資料夾：

| 指令 | 回答 | 四核心實測 |
| --- | --- | --- |
| `node run-prove.mjs` | A 結果相同、E 帳本不變 | 27 秒 |
| `node run-mutants.mjs`（`--all` 列出每一個的紅因） | F 錯版被抓到；兩種比對各自的靈敏度 | 27 秒 |
| `node run-dev.mjs` | D 開發版留下的檔案 | 17 秒 |
| `node run-measure.mjs` | C 工作量，時間另列 | 約 15 秒 |

大檔（A 與 C，不在上面的預設裡）：

```
node packages/storage/bench/equivalence/prepare-base.mjs
node packages/storage/bench/upgrade-scale.bench.mjs --fixture-only --tier=S --variants=T,W --workspace=<資料夾>
node run-prove.mjs --file=<資料夾>/variant-W.sqlite --file=<資料夾>/variant-T.sqlite --folder=<有 6 GB 的暫存>
node run-measure.mjs --file=<資料夾>/variant-W.sqlite
```

`--tier=M` 同樣做法，不要和 S 同時產生。四個檔一起證明 45 秒；M 的量測單次 79 秒，超過一分鐘，因為一個檔要完整升級六次以上。

## 真值從哪裡來

- **正確**的定義：對每個起始檔 f，正規化(逐版升級(f)) = 正規化(合成升級(f))。逐版升級是產品現在的程式，一行都沒換，所以真值不是照合成的寫法推出來的。
- **正規化**（`normal.mjs`）：每個 schema 物件的定義、每張表的索引與觸發器的先後、每張表每一列（含 rowid）每個值與它的型別、`user_version` 等設定。只排除 `schema_migrations` 中版本大於 46 的列，另外比對那些列的 `report` 合起來是否相同。刻意不比：schema cookie、空頁、頁數、root page，因為那是檔案怎麼寫成的，不是內容。
- 比對有兩種獨立做法：逐列並排走訪，與 SQLite 自己的 `EXCEPT` 雙向集合差加筆數。`run-mutants.mjs` 每次只改一個索引、觸發器或一格資料，共 711 種，兩種都要發現。
- 產品升級的最後一步會默默補回 `NAMED_READ_INDEXES` 裡缺的索引，所以只比檔案看不出合成漏建了這些索引。工具記下補了哪些，補了任何一個就算錯。（第一輪有 13 個「少建索引」的錯版因此沒被抓到，加上這項才變紅。）
- 固定的只有時鐘與 `randomUUID`，兩邊給同樣的值。全新資料庫的 `database_id` 是 SQLite 的隨機值，比對前設成同一個。

## A：結果

| 起始檔 | 檔數 | 比對列數 | 差異 |
| --- | --- | --- | --- |
| 儲存庫的各版樣本（schema 31–46） | 16 | 4,800 | 0 |
| `time-hashes/schema-46`（改寫時間要連帶改寫的雜湊） | 1 | 76 | 0 |
| 隨機困難檔（壞 JSON、舊時間寫法、同時刻、跨專案引用、取代環、重複項目） | 100 | 86,431 | 0 |
| 升級途中被 SIGKILL（WAL 與 DELETE 兩種日誌；由逐版與由合成；進度 10%、50%、90%、99.9% 與 COMMIT 之後） | 20 | 24,400 | 0 |
| 全新空檔 | 1 | 50 | 0 |
| 讀不懂的時間：沒給讀法 | 1 | 停止前後逐列比對 | 兩邊同一個錯誤碼與訊息，檔案不變 |
| 讀不懂的時間：給了讀法 | 1 | 882 | 0 |
| S：94 MB（W）、92 MB（T） | 2 | 四個檔合計 3,567,391 | 0 |
| M：396 MB（W）、390 MB（T） | 2 | 同上 | 0 |

四個工作行程中兩個用別的時區（Asia/Taipei、America/St_Johns）。「中斷」的檔案沒有中間版本：47–75 全部在同一個 `BEGIN IMMEDIATE` 裡（`database-initialization.ts:467` 的 `migrateInsideLock`），被殺時最多留下 1,062,992 位元組沒提交的 WAL 或 journal，下次開啟時回復成 46。COMMIT 之後才被殺的檔案已經完成，只能由寫完它的那一版接著開（換另一版會怎樣見 D）。

## B：依賴表

「資料改寫」欄：**合併**＝和別的改寫併成同一次；**抵銷**＝後面又取消；**照留**＝要自己跑一次。計數指 `change_revisions.data_revision`，`walk_seq`、`change_seq` 都由它給號，所以每次改寫幾列都算數。行號是 `packages/storage/src/schema-migrations.ts`。

| 版本（行） | 做什麼 | 依賴 | 資料改寫 |
| --- | --- | --- | --- |
| 47（1793） | 清單索引；`knowledge_audit.sequence`；補已決定候選的 `decided_at` | 46；依**舊文字**的 `occurred_at` 排序，要在 57 前 | 合併進 55 的給號 |
| 48（1838） | 四個欄位；從稽核 JSON 還原被撤回的確認 | 46；比較**舊文字**的時間，要在 57 前；要擋壞 JSON | 照留 |
| 49（1877） | 候選與稽核索引 | 47 的 `sequence` | 無；索引多半被 55 重建，只建最後的 |
| 50（1891） | 報告要求的 `time_zone` | 46 | **抵銷**（56 清掉），但計數仍要加上要求的列數 |
| 51（1905） | Agent client 索引 | 46 | 無 |
| 52（1913） | 清單順序索引 | 46 | 無；連結的索引被 54 取代 |
| 53（1927） | `decision_sequence`、`knowledge.change_seq` | 依舊文字的 `decided_at`，要在 57 前 | 合併進 55 的給號 |
| 54（1953） | `session_links.walk_seq` | 依舊文字的 `created_at`、rowid，要在 57 前；排在 47、48、50、53 的計數之後 | 一次給號 |
| 55（1970） | 八張表的 `walk_seq`；重建 47、49 的索引 | 54 的計數 | 一次給號，順便寫 47、53 的欄位 |
| 56（2013） | 報告的日曆欄位、取代紀錄；關閉進行中的要求；移除 `is_current` | 50 的 `time_zone`；依舊文字的 `created_at` | 照留；取代紀錄的列序見下 |
| 57（2096） | 所有時間改寫成一種寫法；instant 觸發器；改寫連帶的雜湊；`report` 欄 | 47–56 的**索引**（雜湊的讀取用 `INDEXED BY`）；47、48、53、54、56 已讀完舊文字 | 照留；是大檔的主要成本 |
| 58（2116） | 頁面版本索引 | 55 | 無 |
| 59（2125） | `evidence.walk_seq` 與四個索引 | rowid；56 的計數 | 一次給號 |
| 60（2143） | 換掉 related-work 觸發器 | 46 | 無 |
| 61（2158） | 兩個守門觸發器；清掉跨專案引用 | 59 的計數；53 的 `change_seq` 逐列蓋章 | 照留，要在最後的觸發器之下跑 |
| 62（2194） | 四個索引 | 48、55 | 無 |
| 63（2210） | 移除兩個索引、加一個 | 46、55 | 無 |
| 64（2228） | 清理要求的 `walk_seq` | 57 **改寫後**的 `requested_at`；61 的計數 | 一次給號，要在 57 後 |
| 65（2249） | 報告與補登要求的 `walk_seq` | 57 改寫後的 `requested_at`；64 的計數 | 同上 |
| 66（2279） | 清理證據的 Session 索引 | 46 | 無 |
| 67（2290） | `sessions.change_seq`；`void_audit` 觸發器 | 55 的蓋章觸發器 | 無 |
| 68（2312） | `sessions.checkout`、`projects.follow_worktrees`；觸發器 | 67 | 無；一個觸發器被 70 取代 |
| 69（2350） | `work_events.origin`，預設 `unverified` | 46 | 無（由預設值填） |
| 70（2372） | `projects.git_checkout_root`；兩個授權觸發器 | 68 | 無 |
| 71（2396） | `sessions.request_fingerprint` | 67、68（蓋章觸發器列出每一欄） | 無；`sessions` 的觸發器被產生三次，只留最後一次 |
| 72（2413） | 頁面版本的讀取位置、審查依據 | 57 改寫後的完成時間 | 照留；**不動計數**（原本就還原） |
| 73（2446） | `retired_at`、清單成員、唯一索引、補缺的列 | 57；55 的蓋章 | 照留，要在最後的觸發器之下 |
| 74（2463） | 關掉已完成或已空的要求；兩個唯一索引 | 57；56 已關閉一批 | 照留，73 之後 |
| 75（2534） | 補空的決定時間；封存被取代的 Knowledge | 61 已清引用；53 | 照留，最後 |

順序只由五件事決定，寫在 `squash.mjs` 開頭。錯了哪一件都有對應的錯版變紅（F2、O3、O4、O5、C6、C7）。

最小反例，都是原型寫到一半時真的發生過的：

- **57 前沒有 47–56 的索引**：17 個小樣本全過，S 檔停在 `no such index: idx_session_links_to_walk`。小樣本沒有要改寫雜湊的知識頁。
- **56 讀 `report_summaries` 時的索引不同**：`report_summary_replacements` 的內容相同、列序不同（100 個種子有 30 個）。原因是 `schema-migrations.ts` 的 56 用 `ORDER BY project_id, period, range_from, range_to, calendar_key` 讀版本，同組內沒有決定先後的欄位，誰先誰後看 SQLite 選哪個索引。讀那一次之前要有 65 的兩個報告清單索引，之後才移除 `idx_report_summaries_current_scope`。

## C：工作量與時間

步數由 `steps.c`（SQLite 的 progress handler，每步一次）算，只算做遷移的那個連線，從第一個改檔案的陳述式到 COMMIT，不含備份；沒有 C 編譯器時印出沒有量到。

| 檔 | VM 步數 逐版 → 合成 | 寫入列數 | WAL 位元組 |
| --- | --- | --- | --- |
| 小（66 Sessions，1.1 MB） | 1,484,126 → 1,033,188（69.6%） | 2,157 → 1,879 | 1,165,992 → 1,153,632 |
| 中（1,506 Sessions，5.9 MB） | 7,805,873 → 7,357,381（94.3%） | 30,776 → 30,516 | 6,332,472 → 6,357,192 |
| S W（5,010 Sessions，94 MB） | 30,242,537 → 29,799,089（98.5%） | 328,082 → 327,321 | 87,142,152 → 87,418,192 |
| M W（20,020 Sessions，396 MB） | 117,565,436 → 118,401,161（100.7%） | 1,332,867 → 1,330,886 | 369,119,072 → 370,058,432 |

時間（4 核 Xeon 2.10 GHz、Linux 6.18.44、Node 26.15.1、SQLite 3.54.1；前三列為三次的中位數，M 只有一次）：

| 檔 | 遷移 逐版 → 合成 | 整個升級（含備份） |
| --- | --- | --- |
| 小 | 230 → 112 ms（48.8%） | 259 → 140 ms |
| 中 | 512 → 386 ms（75.4%） | 604 → 496 ms |
| S W | 3,022 → 2,873 ms（95.1%） | 3,607 → 3,503 ms |
| M W | 10,428 → 9,924 ms（95.2%） | 12,852 → 12,078 ms |

原因：省下的是固定成本（重複產生觸發器、建了又拆的索引）。大檔的成本在每列必做一次的工作（57 改寫、給號、建最後的索引），逐版時大部分也只做一次。

## D：開發版留下的檔案

現在的程式：

- **比我新**：`packages/storage/src/database-initialization.ts:310` 的 `assertSchemaVersionSupported`，帳本最大版本大於 `LATEST_SCHEMA_VERSION` 就丟 `DATABASE_SCHEMA_VERSION_TOO_NEW`，不改檔案。同一個比較另在 `apps/server/src/database-preflight.ts:212`、`packages/storage/src/backup.ts:988`、`project-data-transfer.ts:357`（匯出檔）。
- **紀錄對不上**：**沒有這個檢查**。待跑的遷移只看版本號缺不缺（`schema-migrations.ts:2578`、`:2583`），名稱從不比對；`schema-write-gate.ts:39` 只比最大版本。
- `packages/storage/src/database-maintenance.ts:371` 寫死 `WHERE version = 57` 讀改寫報告，合成後讀不到，`rewritten` 會是空的。

`run-dev.mjs` 用現在的檢查，把開發版停在 46–75 每一版的檔案交給三種編號的合成：

| 合成的編號 | 46 | 47–74 | 75 |
| --- | --- | --- | --- |
| 47 | 正確 | 47：`DATABASE_MIGRATION_FAILED`；48–74：`TOO_NEW` | `TOO_NEW` |
| **75** | 正確 | `DATABASE_MIGRATION_FAILED`（重複欄位），整個回復 | 視為現行，schema 正確 |
| 76 | 正確 | `DATABASE_MIGRATION_FAILED`，整個回復 | `DATABASE_MIGRATION_FAILED`，整個回復 |

沒有一格會寫壞檔案。反方向，合成（75）完成的檔案：1.7.36 與停在 60 的開發版都以 `TOO_NEW` 拒絕；最後的開發版（逐版 75）會想補跑 47–74，失敗並回復。

建議編號用 **75**：48–75 已在開發機上用過，用 47 的話，以後正式版加到 48 時會和開發版的 48 撞號而分不出來；用 76 則最後的開發版檔案打不開。47–74 要明確拒絕（說明這是開發版的檔案、從備份還原或先用最後的開發版開一次升到 75），不要讓它靠「重複欄位」失敗：那時的訊息請使用者更新 App，沒有用。規則寫成 `run-dev.mjs` 的 `verdict`：只看帳本中大於 46 的 `(version, name)` 集合，空的就升級，等於 `{(75, 合成的名稱)}` 或等於開發分支全部 29 列就是現行，其他一律拒絕。

## E：帳本

`apps/server/src/database-preflight.ts:163` 的 `readLineageId` 用最舊一列的 `version|name|applied_at` 算雜湊，備份的歸屬靠它。`run-prove.mjs` 對每個檔比對版本 ≤ 46 每一列的型別與位元組，以及這個雜湊：138 個預設檔共 6,228 列、大檔 184 列，全部不變。三個錯版（最舊列重新蓋日期、舊列併成一列、名稱改大小寫）都變紅。合成不能「順便整理」舊列。

## F：錯版

`mutants.mjs` 共 166 個，全部變紅，沒改過的合成在同樣 9 個檔全過：

| 類 | 抓到 | 例子 |
| --- | --- | --- |
| 任務要求的五種 | 11／11 | 少一個索引；兩段改寫順序顛倒；少一個觸發器；欄位預設值不同；壞 JSON 沒處理（五處各一） |
| 帳本（E） | 3／3 | 見上 |
| 計數與給號 | 8／8 | 抵銷的 50 沒計入、連結排在 Session 後、頁面位置被計入 |
| 順序 | 6／6 | 雜湊沒跟著改寫、時鐘寫進資料列、封存早於清引用 |
| 逐一少掉每個索引、欄位、改寫、步驟、蓋章；逐一留下該移除的索引 | 58、34、13、10、13、10，全數 | 由 `squash.mjs` 的內容產生，新增一段就自動多一個錯版 |

「雜湊沒跟著改寫」只有 `time-hashes` 那一個檔抓得到，實作時不能拿掉它。

## G：哪些測試與文件要改

不靠猜：把合成放進整個儲存庫的複本（`squash-tree.mjs`），跑產品自己的 storage、server、desktop-core、mcp 測試（13 分鐘，一次性的，不在上面的指令裡）。

```
cp -a <儲存庫> <複本> && node squash-tree.mjs <複本>
cd <複本> && npx vitest run --root . --config packages/storage/vitest.config.ts
```

10,987 項中 193 項紅，在 49 個檔；同樣 49 個檔在沒改的儲存庫 793 項全綠。所以其他檔案的測試不依賴逐版步驟。193 項中 145 項是同一個原因：`tests/helpers/schema-migration-fixture.ts` 的 `undoSchemaMigration` 從遷移的 SQL 文字倒推出舊資料庫，合成後 47–75 的文字不在了（`Unknown schema migration`）。

| 要改的 | 原因 |
| --- | --- |
| `tests/helpers/schema-migration-fixture.ts`、`schema-versions.ts`（`INTERRUPTED_UPGRADE_FROM = 56`、`EXERCISED_MIGRATION = 57`）、`migration-interruption*.ts` | 所有「退回舊版」的測試靠它。改成從真的 schema 46 檔案開始，46 以前再用原本的倒推 |
| `tests/storage/`：`schema-migrations`（23 項）、`stored-times`（28）、`database-initialization`（22）、`upgrade-space`（21）、`superseded-upgrade`（9）、`upgrade-fingerprints`（8）、`project-data-item-sets`（8）、`schema-migration-67`（5）、`project-data-cross-project`（5）、`graph-walk`（4） | 從 46 之後的某版開始，或只重跑其中一步 |
| `tests/storage/`（各 1–3 項）：`agent-client-options`、`agent-review-reversal`、`backup`、`bounded-query-indexes`、`calendar-zone`、`candidate-context-indexes`、`checkout-migration`、`cleanup-request-cursor`、`database-maintenance`、`git-checkout-root`、`interrupted-upgrade-drill`、`kept-record-states-migration`、`knowledge-evidence`、`knowledge-page-position`、`knowledge-page-read-start`、`maintenance-lock-schema`、`migration-time-reads`、`outstanding-item-membership`、`overturned-times`、`project-data-import-floor`、`project-data-void-order`、`report-presentation`、`request-fingerprint-column`、`request-list-cursor`、`request-upgrade`、`schema-33-upgrade`、`server-fact-origin`、`session-link-walk-seq`、`session-links-page`、`session-list-plans`、`session-maintenance`、`stamp-events` | 同上 |
| `tests/storage/migration-interruption.test.ts` | 整個檔案載入就失敗，10 項沒有跑到 |
| `tests/storage/upgrade-samples.test.ts:227`、`:262` | 前者用「held back」扣住 68 與 70；後者寫死備份檔名 `-pre-migration-v47-`，合成後是 `v75`（檔名取第一個待跑的版本） |
| `tests/redesign/fixed/review-r6-instants.test.ts`、`tests/server/backup-worker.test.ts`、`tests/desktop-core/upgrade-kill-process.test.ts`、`tests/mcp/server.test.ts`、`tests/mcp/startup-failure-bound.test.ts` | 用同一組輔助函式 |
| `apps/desktop/tests/desktop-smoke/migration-interruption.spec.ts:72` | 從 56 開始演練（這裡沒有跑，讀碼得知） |
| `packages/storage/bench/upgrade-scale.bench.mjs:865`、`:958`、`:987` | 以「migration 57」挑陳述式與讀報告 |
| `packages/storage/bench/work-baseline.json` | 每個連線會讀整張帳本（該檔 147 行的理由寫明 74、75 各多一列），合成後少 28 列，數字會下降，要重錄 |
| `docs/architecture.md`（31、149、155、265、267、342、348、380 行）、`docs/testing.md`（85、290、485、520、526、537、539、541、545、553、765、858、864 行）、`docs/mcp-tools.md:776`、`docs/rest-api.md:306` | 提到個別遷移編號。發行說明與 `CHANGELOG.md` 也要看一次 |
| `packages/storage/src` 的註解 | 指向 47–75 的註解，改成指向合成裡的段落 |

找編號的指令（會有不是遷移的 55、51 之類，要逐一看）：

```
git grep -nE "schema[- _]?(4[7-9]|5[0-9]|6[0-9]|7[0-5])\b|[Mm]igrations? (4[7-9]|5[0-9]|6[0-9]|7[0-5])\b|遷移 ?(4[7-9]|5[0-9]|6[0-9]|7[0-5])\b" -- tests apps packages scripts docs ':!docs/experiments'
```

## 給實作者的清單

1. `schema-migrations.ts`：刪掉 47–75 的 29 筆，換成一筆 `{ version: 75, name: "release-1.8.0" }`，內容照 `squash.mjs`。保留 `product.mjs` 的 `KEPT` 列出的函式與常數。`STORED_TIMES_MIGRATION_VERSION`（374 行）改成 75；`keysetWalkSeqSql` 等只剩舊步驟在用的，用 `node scripts/check-unused-exports.mjs` 與型別檢查找出來刪。
2. 不要改順序。五件決定順序的事在 `squash.mjs` 開頭。不要「簡化」計數的加法：它不是裝飾，每一列的 `walk_seq` 都由它來。
3. `database-initialization.ts:310`：加上 D 的規則，47–74 與同號異名都明確拒絕，給自己的錯誤碼與訊息。`apps/server/src/database-preflight.ts:212` 與 `backup.ts:988` 用同一條規則，否則預檢說可以升級、開啟時才拒絕。
4. `database-maintenance.ts:371`：不要寫死 57，讀 `STORED_TIMES_MIGRATION_VERSION`；最後的開發版檔案的報告在 57 與 61 兩列，合成的在一列。
5. 56 的讀取加上決定先後的欄位（例如 `rowid`）會讓結果不再依賴索引，但列序會和逐版不同，要先決定（見下）。
6. 必測：這個資料夾的三個腳本；`time-hashes` 檔；小快取加 SIGKILL；S 檔至少一次；帳本 ≤46 逐位元組不變；開發版 47–74 拒絕且檔案不變、75 視為現行；同號異名拒絕。
7. 產品原始碼的註解裡不要寫出 INDEXED BY 這兩個字：`session-list-plans.test.ts:204` 掃描文字，原型的一句註解就讓它紅過。
8. 改測試時不要降低期望。逐版的期望值先用現在的程式產生成固定檔案，再刪掉逐版的程式：刪掉之後，這個資料夾的 `run-prove.mjs` 就沒有真值可比了。

## 要主會話裁定

1. 合成的編號用 75（建議）、47 或 76。
2. 停在 47–74 的開發版檔案：拒絕（建議），或要求先用最後的開發版開一次。兩者可以並存。
3. 56 的同鍵列序：照逐版保留（原型的做法），或趁合成定出明確的次序。
4. 大檔幾乎不會變快。若合成的目的只是縮短升級時間，不值得做；若是為了減少要維護的步驟，值得。

## 順帶發現（不是合成造成的，逐版也一樣）

追蹤中的專案若有隱藏的知識頁提醒，而該頁的 `sections_json` 是合法 JSON 但不是陣列（或陣列裡有不是物件的值），57 計算雜湊時丟 `sections.flatMap is not a function` 或 `Cannot use 'in' operator…`，整個升級失敗並回復。產品的寫入不會產生這種值，只有手改或損壞的檔案會。`hard.mjs` 把這種形狀限在暫停的專案。

## 沒有證明的

- S、M 是合成資料；沒有真的使用者檔案。困難檔是隨機抽樣，不是窮舉。
- 18 張表在靈敏度檢查的那個檔裡沒有列，它們的「一格不同」沒有測（定義、索引、觸發器有測）。
- 開發版檔案由**現在**的程式截到某一版做成，不是當時的開發版。47–75 期間改過內容的遷移，當時留下的檔案可能不同。
- 中斷只有 SIGKILL，沒有斷電、磁碟滿、Windows。
- 沒有跑 e2e、桌面 smoke、web、core、shared、agent-setup、scripts 的測試在合成之下的結果。
- 合成的 SQL 沒有經過程式審查，它是原型，不是可以直接合併的程式。
