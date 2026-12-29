# 第四階段主幹：會寫到內容欄的地方

基準 a000a3ac；動手前在 5f933cdf 上重跑過搜尋，多出的兩處在文末「換基準之後」。「有版本的表」是 `VERSION_TIME_FIELDS` 的 17 張，扣掉五張請求表和跟著它們合併的三張明細（`agent_review_request_items`、`outstanding_cleanup_proposals`，以及沒有時間欄的 `outstanding_cleanup_request_items`），再扣掉已不隨檔案走的 `report_summaries`，剩九張：`sessions`、`evidence`、`knowledge`、`session_decisions`、`knowledge_pages`、`session_diagrams`、`knowledge_candidates`、`outstanding_items`、`session_links`。

`knowledge_candidates` 的上層是請求，但人會單獨裁決它，現在也不走 `request-merge.ts`（`MERGED_CHILDREN` 沒有它），所以歸到用向量的一邊。這是我對「跟著它的明細」的讀法，要確認。

內容欄＝欄位表 `project-data-fields.ts` 的 `content`（換值就算）和 `state`（只算有沒有值）。`ref`、`place`、`time`、`local`、`derived` 改變都不加一。

## 怎麼列出來的

一、靜態搜尋（在 repo 根目錄；`T` 是上面九張表用 `|` 接起來）：

```
git grep -nE "UPDATE (OR [A-Z]+ )?($T)\b" -- 'packages/*/src/*.ts'      79 處，其中升級 19
git grep -nE "INTO ($T)\b" -- 'packages/*/src/*.ts'                     11 處，其中升級 2
git grep -nE "DELETE FROM ($T)\b" -- 'packages/*/src/*.ts'              11 處，其中升級 1
git grep -nE '(UPDATE|INTO|DELETE FROM) \$\{' -- 'packages/*/src/*.ts'  27 處（表名是變數）
前三條對 'apps/*/src/*.ts' 'scripts/*.mjs'                              0 處
```

`UPDATE` 的 79 處裡，`session-receipt.ts:37` 是註解。表名是變數的 27 處裡，會碰到這九張表的有七處：`database-redaction.ts:403、870、922`、`deletion-record.ts:298`、`project-data-transfer.ts:2661、2671`、`project-deletion-service.ts:205`；另有 `schema-migrations.ts:479、716、720` 與 `stored-times.ts:128、153` 是升級或 stamp。

二、執行記錄：在九張表掛 TEMP trigger，跑儲存層的測試，記下「哪張表、哪些內容欄變了、從哪個函式」。

```
P4_TRACE_FILE=<檔> pnpm exec vitest run --root . --config docs/experiments/p4-core/trace-writes.config.mjs tests/storage
```

去重後 1,586 筆；去掉測試自己寫的和讀取探針，合成 82 組，在 `trace-writes.out`。有時限（25 分鐘內停掉），不是全部測試都跑完，所以它用來核對靜態清單，不當成完整證明。82 組都在靜態清單裡，沒有多出新的入口（刪除列會記在交易的外層 `writeWithBackup` 名下，對應的是三個刪除服務）。（記錄器會讓「數工作量」的測試失敗，那是預期的；沒有拿它判斷測試過不過。）

## 入口對照表

「判斷用什麼」是現在怎麼決定寫不寫、誰贏；「存下什麼」只寫內容欄；最後兩欄是新規則。加一都由同一個 trigger 做，表上寫「加」的意思是「內容真的變了才加」。

### 服務與收尾

| 入口（`packages/storage/src/`） | 判斷用什麼 | 存下什麼 | 加一 | 換作者 |
| --- | --- | --- | --- | --- |
| `store.ts:3215` 收尾，新的 Session | 冪等鍵沒有用過 | `sessions` 全部內容欄 | 新列，{作者:1} | 否 |
| `store.ts:3166` 收尾，補齊同一個 Session | 冪等鍵相同，請求指紋不同 | 標題、摘要、檔案、驗證、起訖等 | 加 | 否 |
| `store.ts:3846` 記請求指紋 | 收尾之後 | `request_fingerprint`（不匯出） | 否 | 否 |
| `session-record-service.ts:1183、1010、1278` 標題、摘要、工作摘要 | 新值和舊值不同 | `title`、`summary`、`work_summary_json` | 加 | 否 |
| `session-record-service.ts:441` 驗證 | 新值不同 | `verification_json` | 加 | 否 |
| `session-record-service.ts:291、842、889、914` Git、檔案、完成與開始時間 | 新值不同；完成不早於開始 | `commit_sha`、`git_branch`、`changed_file*`、`completed_at`、`started_at` | 加 | 否 |
| `session-record-service.ts:1783` 作廢與還原 Session | 現在的作廢狀態 | `voided_at`（有無）、`void_reason` | 加 | 否 |
| `session-record-service.ts:594、980*、1844、1901`、`store.ts:2668`、`session-content-time.ts:76` | 旁邊寫了別的列 | `updated_at`、`redaction_count`、`content_updated_at` | 否，都不是內容 | 否 |
| `store.ts:2654` 加證據 | 收尾或補充 | `evidence` 全部 | 新列 | 否 |
| `session-record-service.ts:1833、1870` 作廢、還原、更正證據 | 現在的狀態；時間用 `advancedAtSql` | `voided_at`（有無）、`void_reason`、`summary` | 加 | 否 |
| `diagram-service.ts:318、199、258` 架構圖新增、收尾取代、作廢 | 冪等鍵；內容是否相同 | 標題、類型、來源、作廢 | 新列／加 | 否 |
| `diagram-service.ts:219` 收尾刪掉多出的架構圖 | 這次收尾沒有列出 | 列刪掉 | 列沒了，不留向量 | 否 |
| `session-decision-service.ts:249` 收尾新增決策 | 清單裡沒有相同文字 | `session_decisions` 全部 | 新列 | 否 |
| `session-decision-service.ts:241` 收尾重排決策 | 文字配對 | `origin`、`review_status`；`position`、`text`、`retired_at` 是 place | 只有 `origin` 或裁決變了才加 | 否 |
| `session-decision-service.ts:245、279、227` 退出清單、對齊文字、刪未裁決的列 | 新的清單 | place 欄；刪列 | 否 | 否 |
| `session-decision-service.ts:390` 人複查決策 | 裁決不同 | `review_status`、`reviewed_by`、`review_reason`、`reviewed_at`（有無） | 加 | 否 |
| `agent-review-service.ts:913、1567`（決策）、`922、1600`（候選） 套用裁決、推翻裁決 | 快照後沒有被人改過 | 裁決欄、`status` | 加。推翻是往前的一次新修改，不是把向量退回去 | 否 |
| `knowledge-candidates.ts:770、930、967` 送出、拒絕、接受候選 | 還是 `proposed` | 候選全部；`status`、`reviewed_by` | 新列／加 | 否 |
| `knowledge-service.ts:820` 記知識 | 冪等鍵 | `knowledge` 全部 | 新列 | 否 |
| `knowledge-service.ts:963` 編輯、封存、啟用 | 欄位不同；啟用時 `successorInForce` 沒有後繼 | 標題、內文、標籤、引用、適用範圍、`status` | 加 | 否 |
| `knowledge-service.ts:260` 取代而封存，由人或 Agent（有 `now`） | `supersededKnowledge` 沿 `supersedes_id` | `status='archived'` | 加，真的封存（held 的列也一樣） | 否 |
| `knowledge-service.ts:260` 取代而封存，由匯入尾端（沒有 `now`） | 同上，加上檔案的列 | 現在寫 `status` 和 `updated_at` | **否**：改成只寫 (`archived`, 旗標 1) | 否 |
| `knowledge-service.ts:377、1141` 專案慣例 | 本機的標記 | `convention_*`（local） | 否 | 否 |
| `knowledge-page-service.ts:1318、1324` 請求更新頁面、建頁 | slug 是否存在 | `title`、`question` | 加／新列 | 否 |
| `knowledge-page-service.ts:2682、2050、2365` 存頁、更新段落、記進度 | 讀取憑證 | 標題；正文、版號是 derived，進度是 ref 或 local | 只有標題變了才加 | 否 |
| `knowledge-page-progress.ts:310`、`-source-landing.ts:102`、`-source-marks.ts:65` | 來源變動 | 不匯出的標記 | 否 | 否 |
| `outstanding-item-service.ts:930` 收尾建未結項 | 清單裡沒有相同文字 | `status` | 新列 | 否 |
| `outstanding-item-service.ts:760、813、909、1241`、`outstanding-cleanup-service.ts:845` 改狀態：人、整批、Agent、收尾、整理 | 現在的狀態 | `status` | 加 | 否 |
| `outstanding-item-membership.ts:248–253` 清單位置 | Session 的清單 | place 欄 | 否；清單本身在 Session 的 `work_summary_json`，由那一列加一 | 否 |
| `session-link-merge.ts:158` 關聯，唯一的寫入點 | `mergeLink`：明確>自動，再比時間 | `relation`、`source`、`removed_at`（有無） | 加 | 否 |

`980*` 在 `database-redaction.ts`，其餘在該列的檔案。

### 匯入

兩條路（整包、串流）在同一個計劃和同一組寫入函式會合，只差串流的列有些欄晚一點才讀。向量必須在「計劃列保留的欄」（`plannerColumns`）裡，否則兩條路答案不同；模型的錯版「串流的列丟了向量」就是這一條，會紅。

| 入口 | 判斷用什麼（現在 → 之後） | 存下什麼 | 加一 | 換作者 |
| --- | --- | --- | --- | --- |
| `project-data-transfer.ts:2661` `insertRow` | 本機沒有這個 ID | 檔案的列 | 否：照抄檔案的向量；舊檔沒有向量就由 trigger 記成 {這台:1} | 否 |
| `project-data-transfer.ts:2671` `updateRow` | `versionStanding`（時間）→ 向量 | 檔案的列 | 否：存算好的向量（取檔案＝檔案的；回答＝聯集再加本機一次；內容相同＝聯集） | 否 |
| `project-data-transfer.ts:1357` `compareVoidState` | `state_changed_at` → 刪掉，改用向量 | 證據與架構圖的作廢 | 同上 | 否 |
| `project-data-transfer.ts:1154` 頁面的標題與問題 | `updated_at` 較晚 → 向量；正文仍由歷史版本決定 | `title`、`question` | 同上 | 否 |
| `project-data-transfer.ts:2642` 頁面版號 | 歷史的名次 | derived | 否 | 否 |
| `knowledge-page-import.ts:242、247、342` 頁面進度 | `PageImport` | ref、local | 否 | 否 |
| `project-data-decision-sets.ts:334` 換整組決策時刪列 | 贏的 Session 的清單 | 列刪掉 | 否 | 否 |
| `project-data-item-sets.ts` `create` 清單要、檔案沒帶的未結項 | 贏的 Session 的清單 | `status` | 新列；ID 由內容算出，兩台會得到同一列 | 否 |
| `session-link-merge.ts:158` 關聯 | `linkDisposition`（時間）→ 先向量，分不出再 `mergeLink` | 整列 | 否：存算好的向量 | 否 |
| `deletion-record.ts:298` 接回被清空的引用 | 目標現在存在 | ref 欄 | 否 | 否 |
| 匯入尾端 `archiveKnowledge` | 見上表 | 旗標與顯示的狀態 | 否 | 否 |

### 還原、放回、刪除

| 入口 | 判斷用什麼 | 存下什麼 | 加一 | 換作者 |
| --- | --- | --- | --- | --- |
| `backup.ts:1605` `stamp()`，還原備份 | 使用者選備份 | 整個檔案換掉；現在換 `database_id` | 否 | **是**，同一句 |
| `deletion-record.ts:183` `takeBackProject`，放回專案 | 匯入時選「放回」 | 刪掉刪除紀錄；列由 `insertRow` 寫 | 否 | **是** |
| `session-deletion-service.ts:124–127`、清空引用 | 刪掉的 Session | ref 欄變空 | 否（模型的錯版「清空引用也加一」會紅） | 否 |
| `session-deletion-service.ts:135、139`、`knowledge-page-deletion-service.ts:69`、`project-deletion-service.ts:205、499–527` | 使用者永久刪除 | 列刪掉，刪除紀錄留下 | 否；已刪的 ID 由刪除紀錄擋，不靠向量 | 否 |

沒有別的地方把列連同向量退回較舊的樣子。推翻裁決、把未結項重新打開、重新加回移除的關聯，都是新的修改，照常加一。

### 遮蔽

| 入口 | 判斷用什麼 | 存下什麼 | 加一 | 換作者 |
| --- | --- | --- | --- | --- |
| `database-redaction.ts:403` `hide`，更正 Session 時遮掉別列的副本 | 同一段文字出現在別的欄 | `review_reason`、`source`、`summary` 等內容欄；`text` 是 place | 內容欄變了就加 | 否 |
| `database-redaction.ts:870、922、966`、`redactDatabase`（`cli-core.ts:502` 的 `db:redact`） | 遮蔽規則 | 各表文字欄 | 加：這台的內容真的變了 | 否 |
| `project-data-transfer.ts:858` 匯入時遮蔽檔案的列 | 本機規則 | 若遮掉的內容不同於檔案 | 不套用，保留本機並列出（裁定） | 否 |

遮蔽會加一，所以遮蔽過的列能證明接續，下次匯出會讓另一台也取遮過的版本。

### 升級

`schema-migrations.ts` 裡 22 處（行 767、964、999、1224、1228、1377、1653、2122、2195、2199、2256、2619、2868、2870、2876、2976、2980、3156、3403、3407、3438、3447）加上 `respellStoredTimes`、`addMissingListRows`、`convertStoredReports`。它們都在加向量的升級之前跑，那時沒有 `vv` 欄，所以不加一；加向量的那一次最後用一句把每列設成 {這台:1}。

以後的升級要改內容欄時有一條要守：`completed_at` 換寫法（同一個瞬間、文字不同）不可以加一，否則兩台各自升級後，每一列都會變成「兩邊都改過」。做法是用現成的 `withoutTableTriggers`，並在升級測試裡核對向量沒有變。

### 投影、桌面、維護指令

| 入口 | 會不會寫九張表 |
| --- | --- |
| `projector/*` | 不會，只寫 `proj_*`（上面的搜尋沒有命中） |
| `apps/desktop`、`packages/desktop-core` | 不會直接寫（0 處）；選檔、還原到本機都走 `backup.ts` 的還原，所以會換作者 |
| `apps/server` 的 `db:redact`、還原、匯入 | 走上面的函式 |
| `scripts/*.mjs` | 0 處；`generate-upgrade-fixtures.mjs` 只造測試資料庫 |

用檔案總管直接複製資料庫檔不經過任何程式，兩台會同一個作者。這種情況只有「向量相同而內容不同」查得出來，見計劃的已知限制。

## 盤點處置

「舊」是 34cd8a45（2026-12-24），「新」是基準。NEWER_WINS 在 34cd8a45 是 19，在同日的 520d7892 是 17；下面以 34cd8a45 逐行比對，其餘 13 項和任務書相同。

| 項目 | 筆數 | 新增或消失的每一處 | 要不要跟新規則 |
| --- | --- | --- | --- |
| EXPORT_TABLES | 35 → 29 | 消失：`attention_preferences`、`metadata_backfill_requests`、`report_presentations`、`report_summaries`、`report_summary_replacements`、`report_synthesis_requests`，都是只屬於這台的資料，不再隨檔案走 | 不用。要加向量的九張都還在 |
| LOCAL_ONLY_COLUMNS | 16 → 17 | 新增一行 `attention_preferences`；四行多了欄：`knowledge_pages`（`source_marks_json`、`walk_seq`）、`projects`（`walk_seq`）、`report_synthesis_requests`（`read_revision`）、`sessions`（`content_seq`） | 要：`vv` 雖是 stamp，但**不可以**列進來，它要匯出；`knowledge.status_overridden` 要列進來 |
| TIME_FIELDS | 18 → 17 | 消失 `attention_preferences`；`knowledge` 少了 `last_confirmed_at`（改由回報推導）；`sessions` 的 `updated_at` 換成 `content_updated_at` | 要：九張表不再用它比先後。欄位留著，給顯示和舊版程式讀 |
| UNIQUE_FIELDS | 25 → 20 | 消失上面四張不匯出的表，和 `session_links`（改成兩端為鍵） | 不用 |
| SELECT_STAR | 60 → 44 | 新增 4：`diagram-service`、`knowledge-page-service`（各是舊的一句換寫法）、`project-data-completeness`、`report-synthesis-service`。消失 20：`attention` 3、`diagram` 1、`knowledge-page` 3、`metadata-backfill` 4、`related-work` 1、`report-service` 1、`report-source-evidence` 1、`report-synthesis` 6，都改成點名欄位 | 要看：讀九張表的 `*` 會多帶 `vv` 與旗標。`session-record-codecs`、`session-parts`、`diagram-service`、`session-decision-service`、`knowledge-candidates` 要確認不把它們傳出去 |
| VERSION_RANK_USE | 18 → 24 | 新增：`item-sets` 2、`request-merge` 1、`session-content-time` 2、`session-link-merge` 3、`version-rank` 2、`transfer` 的 import 1、`decision-sets` 的 import；消失：`transfer` 的三處比較與 import、`knowledge-service` 的 `rankSql` 與撤回確認 | 要：`transfer:1189–1190、2069`、`compareVersions` 對九張表的使用刪掉；`request-merge` 留；`decision-sets:295`、`item-sets:189` 只拿它算離開清單的時間，留；`session-content-time:61` 在舊檔沒有內容時間時用，留；`session-link-merge` 留在向量之後 |
| ADVANCED_AT_USE | 24 → 26 | 新增：`diagram-service` 1、`session-record-service` 3（證據）；消失：`knowledge-service` 的確認 2 處 | 不用改：時間仍要往前走，給顯示和舊版程式 |
| NEWER_WINS | 19 → 20 | 新增：`ImportHistoryDisclosure.vue`（畫面）、`session-link-merge`；消失：`knowledge-service` 的一行註解；`transfer:1604` 換了變數名 | 要：`transfer` 的比較改看向量；策略名稱不變，只決定「檔案較新時要不要取」 |
| MIGRATION_UNIQUE | 57 → 69 | 新增 12：`database-schema.ts` 5（回報的人索引、`knowledge` 與 `projects` 的 `walk_seq`、關聯兩端、一行註解），`schema-migrations.ts` 7（`record_changes`、投影的 `doc_type, doc_id`、回報的人索引、`knowledge_id`／`page_id`／`project_id` 三個 UNIQUE、關聯兩端） | 不用。向量不建索引：只在已讀進來的列上比 |
| LINK_WRITERS | 6 → 1 | 消失 `store.ts` 3、`session-record-service.ts` 3；新增 `session-link-merge.ts` 的一個寫入點 | 要：就在這一點接上向量 |
| DELETION_AUDITS | 16 → 19 | 新增：`knowledge-feedback`、`projector/knowledge-page-state`、`schema-migrations` 3（轉成刪除紀錄）；消失：`transfer` 2（改讀刪除紀錄） | 不用 |
| CHANGE_REVISIONS | 29 → 39 | `backup` 2 與 `transfer` 1 搬到 `change-revisions.ts` 3；新增 `file-rewrite` 5、`source-landing` 1、`projector` 3、`report-synthesis` 1、升級 2；`CURRENT_REVISION_SQL` 從升級搬到 `table-triggers` | 要：作者代號放在這張表的新欄。只改 stamp 不動 `data_revision`，所以合併向量不會讓快取失效 |
| DATABASE_ID | 68 → 72 | `backup` 6 搬到 `change-revisions.ts` 6；新增 `pre-write-backup` 1、`restore-keys` 3；`agent-decision-order`、`agent-review-service`、`data-revision-cache` 是換寫法 | 不拿它當作者：放回專案要換作者，但資料庫還是同一個 |
| EXPORT_QUERIES | 11 → 19 | 新增：`knowledge-feedback` 2、`project-data-fields` 2、`json-shapes` 3、`session-content-time` 2；`project-data-export` 兩句合成一句 | 要：`vv` 進匯出欄後，這些清單會多一欄。`session-content-time` 的內容欄清單要排除它，否則每次加一都被當成內容改變 |

## 換基準之後

在 5f933cdf 上重跑同一組搜尋：`UPDATE` 81 處、多 1（同一條在 a000a3ac 重數是 80，上面寫的 79 少算一處）；`DELETE` 12 處、多 1；`INTO` 11 處、表名是變數的 27 處、`apps` 與 `scripts` 的 0 處都沒變。上面表格裡的行號仍是 a000a3ac 的。多出的兩處：

| 入口 | 比較 | 寫到的欄 | 要不要加一 | 人的決定 |
| --- | --- | --- | --- | --- |
| `schema-migrations.ts` `addressImportedSessions`（升級 93） | 匯入進來、沒有請求指紋的 Session | `idempotency_key`、`first_idempotency_key` | 否：在加向量的升級之前，而且關掉 trigger | 否 |
| `project-data-diagram-sets.ts` `applyDiagramSets` 的 `DELETE` | 這個 Session 的圖表整組換成檔案的 | 整列消失 | 否：列不在了，沒有向量可寫 | 否 |
