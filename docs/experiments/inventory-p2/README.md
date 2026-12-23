盤點結論：H 0 M 6

基準：46426db49341716bbc571c5b36b3b9981e178332

- 投影（背景整理）的程式還沒寫，所以沒有現成的資料錯誤。這裡的 M 都是「照現在的設計文字寫下去，會漏資料或停不下來」的地方。
- 一般產品操作都接得到變更佇列。實測作廢、恢復、改名、移除關聯、永久刪除 Session 與專案、遮罩、匯入、開檔時整理專案路徑，沒有漏掉任何一筆。
- 接不到的有兩類：開檔時卸下 trigger 改寫時間（M1）、migration 把修訂計數器寫回舊值（M2）。
- 另外四項是設計文字的洞：快取鍵（M3）、重建重來的規則（M4）、遮罩（M5）、還原（M6）。
- 核心規則（檢查點、重建、回收、喚醒、分批展開）在窮舉範圍內沒有反例，拿掉任何一條都會出錯。

文中的「計畫」指 `phase-2-plan.md`，「v2」指 `advice-p2-design-v2.md`，「處置」指 `advice-p2-design-v2-disposition.md`，「重建裁定」指 `ruling-p2-rebuild.md`，「差分裁定」指 `ruling-p20-sqlite-diff.md`，「補充裁決」指 `ruling-p2-0-supplement.md`，都在 `tools/gate-cloud/design/`。

## 入口對照表

- 第一部分是基準上會改到來源資料的寫入。路徑省略 `packages/storage/src/`；`apps/` 開頭的是對外入口。
- 「判斷用什麼」在第一部分指投影靠什麼知道有變更；基準上還沒有佇列，寫的是設計的做法。
- 「一致」欄是第二節不變式的逐列判定。「設計後」＝照設計做完才一致；「不一致」＝設計沒寫到，編號對應發現。
- 「模型操作」是 `projection-progress.model.mjs` 裡的名稱；(W) 表示在 `projection-walk.model.mjs`。

### 第一部分：會改來源資料的寫入

| 入口（檔名:行號） | 操作 | 判斷用什麼 | 存下什麼 | 同一個交易 | 設計有沒有涵蓋 | 一致 | 模型操作 |
|---|---|---|---|---|---|---|---|
| `store.ts:2832`、`:2780`、`:2938`、`:2942` finalizeSession；`apps/mcp/src/server.ts:880`、`apps/server/src/routes/sessions.ts:323` | MCP、REST 收尾 | trigger | sessions、raw_snapshots、佇列 | 是 | 有（計畫 3.1） | 設計後 | 寫 a、b |
| `server-facts.ts:64`、`:104`、`:121` | 收尾時重寫工作事件 | trigger（子列算父 Session 的 upsert） | work_events、佇列 | 是 | 有 | 設計後 | 寫 a、b |
| `store.ts:2259` attachEvidence；`server.ts:1336`、`:1347`、`sessions.ts:256` | MCP、REST 補證據、圖表 | trigger | sessions、佇列 | 是 | 有 | 設計後 | 寫 a、b |
| `session-record-service.ts:804`、`:851`、`:876`、`:970`、`:1135`、`:1240`；`server.ts:1236`–`:1288`、`sessions.ts:205`–`:246` | MCP、REST 更正 | trigger；只有相依欄位變才寫輸入群組 | sessions、佇列 | 是 | 有（v2 的 1.1） | 設計後 | 寫 a、b；標題 (W) |
| `session-record-service.ts:278`、`:377`；`server.ts:1794`、`apps/server/src/routes/backfill.ts:83`、`:108`、`sessions.ts:283` | 回填 Git、補驗證結果 | trigger | sessions、佇列 | 是 | 有 | 設計後 | 寫 a、b |
| `session-record-service.ts:1737` setSessionVoid、`:1812` void_audit；`server.ts:1302`、`sessions.ts:293` | 作廢、恢復 | trigger | sessions、void_audit、佇列 | 是 | 有 | 設計後 | 作廢 a、恢復 a；V (W) |
| `session-record-service.ts:1785` setEvidenceVoid；`server.ts:1325`、`sessions.ts:303` | 作廢、恢復證據 | trigger | sessions、佇列 | 是 | 有 | 設計後 | 寫 a、b |
| `session-record-service.ts:474`、`:482`、`:536`、`:572`、`:573`；`server.ts:1313`、`sessions.ts:83` | 建立、移除關聯 | trigger；一筆操作改兩端 | session_links、sessions、佇列 | 是 | 有 | 設計後 | 連結 a–b；關聯 (W) |
| `session-deletion-service.ts:103`–`:129`；`sessions.ts:32` | 永久刪除 Session | trigger 寫 delete；同交易刪投影列 | 刪來源列與投影列、佇列 | 是 | 有（計畫 :349） | 設計後 | 永久刪除 a、b |
| `project-deletion-service.ts:213`、`:507`–`:555`；`apps/server/src/routes/projects.ts:26` | 永久刪除專案 | 同上 | 同上 | 是 | 有 | 設計後 | 刪除專案 a、b |
| 外鍵 `ON DELETE CASCADE`（文末 inv 區塊的 F1） | 串聯刪除 | 子表 trigger（實測會觸發） | 佇列 | 是 | 計畫沒有明寫；處置第 1 條讓重建不靠它 | 設計後 | 父列刪除串聯刪掉 b |
| `project-data-transfer.ts:3324`–`:3334`、`:3432`、`:3446`、`project-data-decision-sets.ts:154`–`:167`；`apps/server/src/http.ts:207`、`staged-imports.ts`、`cli-core.ts:745` | 匯入（REST、CLI、分段上傳） | trigger；一個交易改很多列 | 多張來源表、佇列 | 是 | 有 | 設計後 | 匯入 a=B b=A |
| `project-repository.ts:157`、`:168`、`:195`、`:230`、`project-location-service.ts:64`；`projects.ts:80`–`:167`、`track-cli.ts:149`、`:150` | 專案新增、改設定、改路徑、授權 | trigger；`project_status`、`project_path_inputs` 群組 | projects、raw_snapshots、佇列 | 是 | 有 | 設計後 | 寫 a、b；群組 (W) |
| `database-initialization.ts:202` canonicalizeProjectRoots | 每次開檔 | trigger | projects、佇列 | 是 | 計畫沒列出，但 trigger 接得到（實測） | 設計後 | 寫 a、b |
| `session-decision-service.ts:192`–`:354`、`agent-review-service.ts:782`、`:791`、`:1357`、`:1387`；`server.ts:1013`、`routes/agent-review.ts:66` | 決策、Agent 審查 | trigger | session_decisions、knowledge_candidates、佇列 | 是 | 有 | 設計後 | 寫 a、b |
| `knowledge-service.ts:307`、`:648`、`:851`、`:1313`、`:1472`、`:1595`、`:1667`、`:1782`；`server.ts:1358`、`:1445`、`routes/knowledge.ts:86`–`:263` | 知識新增、更新、回饋、作廢 | trigger；`INSERT OR IGNORE` 也會更新佇列（實測） | knowledge、knowledge_feedback、佇列 | 是 | 有 | 設計後 | 寫、作廢、恢復 |
| `knowledge-candidates.ts:558`、`:713`、`:737`；`server.ts:1433` | 知識候選 | trigger | knowledge_candidates、佇列 | 是 | 有 | 設計後 | 寫 a、b |
| `knowledge-page-service.ts:1190`、`:1196`、`:2063`、`:2350`、`:2557`、`:2646`、`knowledge-page-import.ts:219`、`:224`、`knowledge-page-progress.ts:311`；`server.ts:1468`–`:1508` | 知識頁儲存、檢查、匯入 | trigger | knowledge_pages、版本、佇列 | 是 | 有 | 設計後 | 寫 a、b |
| `knowledge-page-deletion-service.ts:58`、`:59`；`knowledge.ts:34` | 刪除知識頁 | trigger 寫 delete；同交易刪投影列 | 刪來源列、佇列 | 是 | 有 | 設計後 | 永久刪除 a |
| `outstanding-item-service.ts:328`、`:707`–`:861`、`:1185`、`outstanding-cleanup-service.ts:863`、`:866`；`server.ts:973`、`:1108`、`routes/outstanding-items.ts:59`、`:81`、`outstanding-cleanup.ts:124` | 待辦改狀態、清理 | trigger | outstanding_items、events、佇列 | 是 | 有 | 設計後 | 寫 a、b |
| `report-synthesis-service.ts:1263`、`:1424`；`server.ts:1653`、`routes/reports.ts:173`、`:179` | 報告摘要 | trigger | report_summaries、佇列 | 是 | 有 | 設計後 | 寫 a、b |
| `database-redaction.ts:545`、`:609`，交易在 `:747` | 遮罩（維護） | trigger；結尾重設投影 | 來源表整欄、佇列 | 基準是；投影重設在不在內沒寫 | 部分（計畫 :350） | **不一致：M5** | 遮罩 |
| `backup.ts:1403` remap、`:1435` stamp | 還原備份 | 重設每個投影 | projects、raw_snapshots、計數器、新 database_id | remap、stamp 是兩個交易，都在換檔之前 | 部分（計畫 :351、:784） | **不一致：M6** | 還原備份 |
| `schema-migrations.ts:615`、`:619`、`:768`、`:907`–`:920`、`:1044`、`:1513`、`:1647`、`:1684`、`:2012`、`:2175`–`:2269` | 升級改寫資料 | 有 trigger 就進佇列；沒有就重設 | 來源表 | 是 | 有（計畫 :352，G5b） | 設計後 | migration 不經 trigger 改 a |
| `schema-migrations.ts:1536`、`:1591`、`:2271` | migration 把修訂計數器寫回原值 | 計數器 | change_revisions | 是 | 沒有 | **不一致：M2** | 錯版 revision-rolled-back |
| `schema-migrations.ts:2362` restoreStoredTimeTriggers，由 `database-initialization.ts:493` 呼叫；`database-maintenance.ts:367` repairStoredTimes 走同一段 | 開檔時或維護時改寫時間 | 沒有：trigger 已在 `schema-migrations.ts:415` 卸下 | 多張來源表的時間欄 | 是 | 沒有（G5b 只管編號 migration） | **不一致：M1** | 錯版 respell-without-reset |
| `stored-time-hashes.ts:207`、`:213` | 升級途中卸 trigger 算雜湊 | 沒有 | 暫時寫回舊拼法，再 `ROLLBACK TO` | 是（SAVEPOINT） | 不需要：淨變更是零 | 一致 | 沒放：沒有留下變更 |
| `sqlite-fts.ts:19` `INSERT OR REPLACE` | 每次 FTS 查詢 | — | TEMP 表 | — | 不需要：不是來源表 | 一致 | 沒放：不碰來源 |
| `apps/server/src/start-api.ts:251` 清舊的更新紀錄 | 背景 | — | 不是來源表 | — | 不需要 | 一致 | 沒放：不碰來源 |
| `database-maintenance.ts:195` VACUUM 與重建索引 | 維護 | — | 搜尋索引（Phase 2 後換成投影） | 否 | 索引重建改走投影重建 | 設計後 | 重建見第二部分 |

### 第二部分：設計裡會推進、歸零或讀取進度的動作

這些在基準上都沒有程式，「入口」寫設計出處。

| 入口（設計出處） | 操作 | 判斷用什麼 | 存下什麼 | 同一個交易 | 設計有沒有涵蓋 | 一致 | 模型操作 |
|---|---|---|---|---|---|---|---|
| 計畫 3.1、補充裁決 3.1 | 推進一批 | 佇列中高於檢查點的列，依修訂號整組處理 | 投影列、skip、檢查點 | 是 | 有 | 設計後 | 行程推進投影 1、2 |
| v2 的 1.1 | 分批展開（walk） | walk 列的位置 | 投影列、walk 位置 | 是 | 有 | 設計後 | 推進 walk (W) |
| 計畫 :194、:1143 | 回收刪除列 | 所有投影位置的最小值 | 刪佇列列 | 是 | 有（條件舊字見第六節） | 設計後 | 推進內含回收 |
| 處置第 2 條 | 重建開始 | 程式版本與存下版本不同，或被重設 | 版本、building、游標、build_from | 是 | 有 | 設計後 | 升級、migration、遮罩、還原之後 |
| 處置第 1 條、差分裁定第 1 點 | 重建列舉 | 事實與投影兩邊的擁有者 | 投影列、游標 | 是 | 有 | 設計後 | 行程推進（building） |
| 計畫 :346、差分裁定第 2 點 | 列舉完轉追平 | 游標的階段值 | 檢查點＝build_from、游標＝追平 | 是 | 有 | 設計後 | 行程推進（building） |
| 重建裁定 :12 | 重建中事實改變 | 「該部分游標歸零」 | 游標 | 是 | 寫法會停不下來 | **不一致：M4** | `rebuild-restart.model.mjs` |
| 處置第 4 條 | 停用、再啟用 | 設定 | 清空該投影的表 | 是 | 有 | 設計後 | 停用、啟用投影 2 |
| 處置第 5 條、補充裁決末節 | 舊版行程嘗試推進 | 寫鎖內的 schema 版本 | 不寫，停止排程 | 是 | 有 | 設計後 | 升級（投影升版） |
| 計畫 :348、差分裁定第 3 點 | 跳過過大的一筆 | 位元組數、去重後筆數 | projection_skips | 是 | 有 | 設計後 | 寫 b=X |
| 補充裁決第四節與第三份 3.6 | 喚醒、搶鎖失敗、當掉後接手 | `pending ∨ data_version 改變` | 行程記憶體的旗標 | 不寫資料庫 | 有 | 設計後 | 行程查過沒事、搶鎖失敗、當掉、重開 |
| 計畫 3.3、處置「完整度」 | 讀者判斷最新、整理中、不完整 | 佇列、walk、版本、狀態、skip | 不寫 | 同一個讀取快照 | 有 | 設計後 | 每個狀態都檢查 |
| `data-revision-cache.ts`；使用處 `knowledge-service.ts:774`、`:775`、`knowledge-candidates.ts:402`–`:404`、`metadata-backfill-service.ts:288` | 快取讀取結果 | data_revision、database_id、schema_version | 行程記憶體 | 不寫資料庫 | 寫成「照舊」（計畫 :193） | **不一致：M3** | 錯版 cache-keyed-on-revision |

### 兩種方法的對帳

- **方法一，由 SQL 往外找**：在 `packages/storage/src` 搜尋寫入語法。15 張來源表有 132 處。
- **方法二，由執行往內追**：在既有的 storage、server、mcp 測試裡攔下資料庫呼叫並記堆疊，得到 194 個「表×操作×位置」。

| 差異 | 位置 | 原因 |
|---|---|---|
| 只有方法一有（20 處） | migration 的 SQL | 方法二記在執行 migration 的共用位置 `schema-migrations.ts:2320` |
| 只有方法一有 | `session-receipt.ts:13`、`:37` | SQL 片段與註解，不是寫入 |
| 只有方法一有 | `schema-migrations.ts:319` | trigger 本體，隨來源寫入執行 |
| 只有方法二有 | `project-data-transfer.ts:3432`、`:3446`、`database-redaction.ts:545`、`stored-times.ts:425`、`stored-time-hashes.ts:213`、`backup.ts:1403`、`project-deletion-service.ts:213` | 表名用樣板字串組出來，文字搜尋找不到 |
| 只有方法二有 | `schema-migrations.ts:420`、`:456` | 放回 trigger，不是資料寫入 |
| 只有方法二有 | `query/read-probe.ts:825`、`pre-write-backup.ts:111`、`backup.ts:1392` | 包裝函式的位置，真正的寫入在內層 |

對帳後沒有原因不明的差異。M1 的路徑就是「只有方法二有」的 `stored-times.ts:425`；單靠文字搜尋會漏掉。

## 不變式

對每個投影 p，F 是目前的來源資料，f 是推導規則：

```
讀者回報 current(p)  ⟹  P_p = f_p(F)  ∧  p 沒有跳過會影響答案的一筆
current(p)          ⟺  沒有修訂號 > C_p 的相關佇列列 ∧ 沒有 walk 列 ∧ 存下版本 = 程式版本 ∧ 狀態 = ready
```

它要成立，每個寫入入口必須做到下面其中一項，而且在同一個交易裡：

1. 留下一列佇列，而且修訂號大於所有投影的檢查點。
2. 重設所有讀到這份資料的投影。

第 1 項隱含「修訂計數器只增不減」，設計沒有寫出這個前提（M2）。逐列判定在上面兩張表的「一致」欄：不一致的是 M1 到 M6，其餘是「設計後」或「一致」。

## 模型與結果

重跑：`node run-models.mjs`（約 30 秒，同時最多 3 個子行程）。

| 模型 | 窮舉結果 | 錯版 | 走完沒有 |
|---|---|---|---|
| `projection-progress.model.mjs`：兩個投影、兩個行程、兩筆來源 | 反例 0｜狀態 1208044 | 紅 13／13 | 6 組上限都走完，最深第 18 層 |
| `projection-walk.model.mjs`：一個 Session、兩條關聯、輸入群組與分批展開 | 反例 0｜狀態 324410 | 紅 4／4 | 走完，第 19 層 |
| `rebuild-restart.model.mjs`：重建中事實一直改 | 反例 0｜狀態 1035 | 紅 1／1 | 1,035 種情境都跑完，不分層 |

- 狀態 1208044 是 6 組相加，組與組之間有重複。最大的兩行程組是 258,647。
- 有兩組只留一個行程，換取更多次寫入。這兩組不檢查行程之間的喚醒，喚醒由另外四組涵蓋。
- 兩行程、寫入 2 次加管理操作 2 次，約 50 秒只到第 10 層，沒有走完，沒有算進上表。
- 判準直接比對內容：回報最新就拿投影列和跳過清單跟重算結果比；回收就檢查每個投影的內容是否已反映；停止寫入後要在有限片數內追平。
- 四個發現的情境另外列在 `projection-progress.model.out` 最後一節，沒有算進「紅 13」。

沒有放進模型的部分：WAL 與 checkpoint、實際持鎖時間、公平輪替的次數、讀取的分頁。它們不改變「回報最新時內容對不對」，歸 P2-0 與 P2-10 量測。模型把一個交易當成一步，所以「交易中途當掉」等於什麼都沒寫。

## 發現

### M1：開檔時改寫時間會卸下 trigger，投影不知道

- **最小步驟**（實測）：匯入合成資料 → 刪掉 `trg_instant_sessions_update`，把完成時間的 `.000Z` 改成 `Z` → 正常開檔。結果：5 筆 Session 被改寫，佇列漏 5 筆，`data_revision` 停在 90。
- **根因**：`restoreStoredTimeTriggers`（`schema-migrations.ts:2362`）不是編號 migration，卻會卸下 trigger 改寫來源。設計的 G5b 和它的測試只走訪編號 migration。
- **建議改**：計畫 :352 的主詞由「A migration」改成「任何卸下變更 trigger 或不增加 `data_revision` 的步驟，包含開檔時的修復」，並要求同交易重設。測試要涵蓋這條路徑。

### M2：migration 把修訂計數器寫回舊值，之後的變更會被越過

- **最小步驟**（實測）：計數器是 99 → 照 migration 72 的寫法改資料再寫回 99，佇列已有 101 → 投影追到 101 → 下一次寫入拿到 100。高於檢查點的列是 0 筆，這次變更永遠不處理。模型走 5 步得到同樣結果。
- **根因**：檢查點假設修訂號只增不減，設計沒有寫這條。先照 G5b 重設也沒用，因為佇列仍高於計數器。
- **範圍**：基準上這樣寫的是 42、44、72 三支舊 migration，佇列出現之前執行沒有影響。風險在 Phase 2 之後的新 migration 沿用這個寫法。
- **建議改**：計畫 3.1 加一句「有佇列之後，`data_revision` 只增不減；migration 不得寫回舊值」，並用測試擋下。

### M3：快取鍵不含投影進度，追平後仍回舊答案

- **最小步驟**（模型 1 步；讀碼）：改一筆資料 → 投影還沒追上時讀一次，結果存進快取 → 投影追平 → 再讀，`data_revision` 沒變，仍拿到「整理中」時算的答案，直到下一次有人改資料。
- **根因**：快取的前提是「答案只由來源資料決定」。計畫 :735 讓新舊判斷改讀 `session_paths` 之後，答案也取決於投影進度，而推進投影不會改 `data_revision`。
- **建議改**：計畫 :193 的「behaves as before」改成「讀投影的快取，鍵要加上該投影的進度，或者整理中與不完整的結果不快取」；:735 註明這一點。

### M4：「事實一改，該部分游標歸零」會讓重建永遠做不完

- **最小步驟**（模型）：4 個擁有者、每片做 1 個、每 2 片有 1 筆寫入，照字面歸零就永遠列舉不完。1,035 種情境有 243 種追不上；改成「變更留在佇列」是 0 種。
- **根因**：重建裁定 :12 的優先序高於計畫 :346，而兩者說法不同。補充裁決 2.3 說的「相依輸入改變才重啟」針對分批差分，不是整體重建。
- **建議改**：重建裁定 :12 改成「重建中的變更留在佇列，列舉完再追平；只有推導規則或版本改變才歸零」。

### M5：遮罩與投影重設沒寫要在同一個交易

- **最小步驟**（推論，未實測）：遮罩改完來源並 COMMIT → 行程在重設投影之前當掉 → 含文字的投影仍留著被遮掉的原文，而且還沒追平前可以被讀到。
- **根因**：計畫 :350 只寫「ends with」。基準的重建索引 `reindexRedactedDocuments` 也在 COMMIT 之後，只是遮罩交易內已先刪掉舊的搜尋列；設計沒把這個保護帶過來。
- **另外兩處沒寫**：遮罩可以對舊版 schema 的檔案執行，那時沒有投影表；它用裸 `BEGIN IMMEDIATE`（`database-redaction.ts:747`），不走設計要求的共用交易函式。
- **建議改**：計畫 :350 改成「清空含文字的投影並設為重建中，與遮罩同一個交易；重建可以在之後」，並寫明舊版 schema 時略過。

### M6：還原時歸零投影的時機與順序沒寫

- **最小步驟**（模型 2 步）：永久刪除 a → 還原到刪除前的備份，只清佇列、沒有重設投影狀態。讀者回報最新，內容卻少了 a。
- **根因**：計畫 :351 說重設，:784 說重設並重建，都沒寫要在換檔之前的暫存副本裡做，也沒寫佇列、狀態、跳過清單、walk 列要一起清。換檔後才重設，中間當掉就會把舊內容當成最新。
- **建議改**：計畫 :351 改成「在暫存副本裡用一個交易清空四者並設為重建中，之後才蓋上新的 database_id、換檔」。同時寫明：讀者找不到狀態列時，一律當成整理中。

## 設計文件裡互相矛盾或已過期的句子

| 位置 | 舊文字 | 現在的依據 |
|---|---|---|
| 計畫 :105、:141 | 實體類型與 op 只列原本幾種 | v2 的 1.1 新增輸入群組與關聯 |
| 計畫 :152 | trigger 範例沒有寫 `first_revision`，但該欄不可為空 | 補充裁決 3.1 |
| 計畫 :194、:1143 | 回收條件是 `op = 'delete'` | 已改成 `op <> 'upsert'`；部分索引的條件也要跟著改 |
| 計畫 :209 | 游標「NULL when none」 | 差分裁定第 2 點：NULL 只代表還沒開始列舉。追平階段寫 NULL 會永遠重來（錯版 catch-up-cursor-null） |
| 計畫 :212 | `updated_at` 欄 | 計畫後面的 P2-f 已移除 |
| 計畫 :267、:323、:333、:537、:543、:595、:716、:889 | `inputsOf` 比對輸入 | v2 的 1.1 輸入群組 |
| 計畫 :273、:346 | 只列舉事實 | 處置第 1 條：事實與投影兩邊都列舉 |
| 計畫 :72、:347、:349、:675、:853、:866；v2 :23、:75、:325、:355 | 較高投影版本的分支 | 處置第 5 條：由 schema 版本擋下 |
| 計畫 :44、:640、:701；補充裁決的 60 秒驗收 | 冷重建不超過 60 秒 | 重建裁定第 3 條（使用者 U2） |
| 計畫 :348 | 過大的一筆「derivable rows are still written」 | 差分裁定第 3 點：整筆不產生列 |
| 計畫 :348 | 有跳過就讓所有讀者不完整 | 處置「完整度」：依專案判斷範圍 |
| 計畫 :424 | 讀不懂的清單當成空清單；作廢且過大不影響完整 | 沒有一份文件說明它和 `projection_skips` 規則怎麼並存，要補一句 |
| 計畫 :393、:453、:462、:708 | `session_paths`、`record_refs` 的 DDL | v2 與 `ruling-p20-record-refs.md` |
| v2 :68、:79 | 還原等情況仍截斷 | 處置「拿掉」：只留遮罩 |
| v2 :201 | `LIMIT K+1` 先數 | 差分裁定第 3 點：先看位元組數 |
| v2 :256 | `index`、`agg` 階段 | 處置「拿掉」；但差分裁定第 2 點說「沿用 v2 的階段前綴」，要註明只剩列舉與追平 |
| v2 :281 | `neighbour_voided` 部分索引 | 處置：先不建 |
| 補充裁決 2.2 | 一個實體內切片 | 使用者 U3：不切片 |

## 外部前例與補充裁決的覆蓋

「模型」只證明規則本身，不代表程式已有測試；投影程式還沒寫，所以沒有一項有產品測試。下表的「缺」都是開工時要補的。

### ruling-external-prior-art-659.md

| 項目 | 標示 |
|---|---|
| 3.1 多來源同時影響同一結果，增量＝重建 | 已覆蓋（projection-progress、projection-walk：兩投影、兩行程、兩條關聯）；缺：真實 SQLite 的 200 組種子 |
| 3.2 有效候選與去重先於上限 | 缺：模型沒有排序與分頁 |
| 3.3 失敗不算完成；沒有新請求也要追平 | 已覆蓋（projection-progress；錯版 own-commit-no-wake、busy-forgets、advance-to-counter）；缺：真實行程 |
| 4 刪除來源後，剩餘證據仍支持衍生結果 | 部分覆蓋（projection-walk 只驗關聯列）；缺：可信狀態、頁面新鮮度與人工裁決 |
| 追加：同一時間只有一個 Worker | 不適用，除非 P2-0 選用 Worker |
| 4.1 行程終止 | 部分覆蓋（projection-progress「行程當掉」；`p20-wake-crash` 素材）；缺：三平台的真實終止測試 |
| 4.2 Worker 驗收 | 不適用，同上 |

### ruling-p2-0-supplement.md

| 項目 | 標示 |
|---|---|
| 一份 二：差分只到實際處理的鍵、相依改變才重啟 | 已覆蓋（`p20-sqlite-diff` 素材；錯版 walk-keeps-position）；M4 是措辭衝突 |
| 一份 三 3.1：檢查點不切開同一修訂號 | 已覆蓋（錯版 split-revision-group、group-covered-without-walk） |
| 一份 三 3.2：公平性公式 | 缺：模型不算工作量 |
| 一份 四：搶鎖失敗與自己提交後仍要繼續 | 已覆蓋（錯版 busy-forgets、own-commit-no-wake）；缺：真實負載的搶鎖機會 |
| 一份 五：執行緒放置 | 缺：待 P2-0、P2-10 量測 |
| 一份 六：影子比對 | 缺 |
| 一份 七：空間與冷重建 | 缺：待正式 DDL；60 秒門檻已由重建裁定取代 |
| 一份 八：從寫入到讀取的完整流程 | 缺 |
| 二份 二：冷重建量測 | 部分覆蓋（`p20-cold-replay` 素材）；缺：正式 DDL |
| 二份 三：每片掃描量 | 缺 |
| 二份 四：JS 與 SQL 排序一致 | 缺：本次沒有重查 |
| 二份 五：跨行程活性與背景資源 | 活性已覆蓋（projection-progress）；缺：WAL、記憶體、前景延遲 |
| 二份 六：宣告只有一個來源 | 缺：待設計落實 |
| 三份 3.5：回收與 `current` | 已覆蓋（錯版 reclaim-max、reclaim-ignores-building、current-ignores-queue、current-ignores-walk）；缺：200 組種子 |
| 三份 3.6：啟動時先取基準再看佇列 | 部分覆蓋（模型把開啟的行程一律當成有待辦，也就是處置補充的 `pending = true`）；缺：真實連線時序 |
| 三份 四：各投影自己的推導 | 缺 |
| 三份 五、六：P2-10 與收尾 | 缺：屬後續階段 |
| 主會話補：投影升版必升 schema、舊版停止排程 | 已覆蓋（錯版 version-ignored；`p20-wake-crash` 素材）；缺：CI 檢查 |

## 主張分級

| 主張 | 級別 |
|---|---|
| 一般產品操作都會進佇列 | 實測：把設計形狀的 trigger 裝在基準資料庫，跑真實產品操作 |
| 串聯刪除會觸發 trigger；`INSERT OR REPLACE` 不觸發刪除 trigger | 實測 |
| M1 | 實測，模型也重現 |
| M2 | 實測（照 migration 72 的寫法），模型也重現 |
| M3 | 讀碼與模型；投影還沒寫，沒有在產品上重現 |
| M4、M6 | 模型 |
| M5 | 讀碼與推論，未實測 |
| `stored-time-hashes.ts` 卸 trigger 沒有留下變更 | 讀碼 |
| 沒有任何寫入會讓 Session 換專案，所以跳過清單的專案欄不會過期 | 讀碼 |
| `p20-*` 素材的結果 | 引用設計文件的記載，本次沒有重跑 |
| 前例 | 未查外部前例；引用的都來自既有裁定 |

## 反例嘗試

- 試著讓一般操作漏進佇列：11 種操作，漏 0 筆；重複匯入不產生佇列列。
- 試過四種外層衝突寫法（`INSERT OR IGNORE`、`UPDATE OR ROLLBACK`、`UPDATE OR IGNORE`、`INSERT OR REPLACE`），佇列的更新都正確。
- `INSERT OR REPLACE` 會讓被換掉的舊列沒有刪除紀錄。基準只有 TEMP 表這樣寫，所以沒有列為發現；來源表以後不能用。
- 初版模型有 4 個錯版不變紅，因為永久刪除時同交易刪投影列，把回收規則的錯誤蓋住了。加入「父列刪除串聯刪掉 b」之後就能分辨。
- 另一個錯版「永久刪除時留下 skip」怎麼跑都不變紅，因為佇列的刪除列之後會清掉它。那條規則是多一層保護，不是必要條件，所以移除這個錯版。
- 想用「由檢查點等於 build_from 推出已列舉完」省掉游標階段：差分裁定已否定。改試追平時游標寫 NULL，模型 1 步就停不下來。

## 四問

- **根因**：進度是「前面都處理過」的宣稱。它只在每個寫入都留下更大的修訂號、或同交易重設時成立。M1、M2、M5、M6 都是有步驟兩者都沒做到，或設計沒寫要做到。M3 是另一份進度（快取）沒跟著投影走。M4 是歸零的條件太寬。
- **同類**：用兩種方法找過所有卸下 trigger、寫回計數器、整表改寫、串聯刪除、`REPLACE` 的位置，查詢在文末 inv 區塊。三支 migration 同屬 M2，開檔與維護兩條路同屬 M1，6 個快取都要逐一確認是否讀投影。
- **公式／演算法**：`current` 的等值式、`C = max{ r | 修訂號 ≤ r 的都已處理 }`、`回收界線 = min(各投影的位置)`、`enumerate = owners(F) ∪ owners(P)`。驗證用去重的廣度優先搜尋。
- **測試**：開工時至少加五項：開檔修復後投影被重設、修訂計數器只增不減、追平後快取不回舊答案、遮罩交易後立刻當掉、還原在換檔前後當掉。

## 未查

- M5 沒有實測；基準上沒有投影表，也沒有在遮罩途中真的終止行程。
- 6 個快取裡，只確認新舊判斷的那兩個會因計畫 :735 改讀投影；其餘四個沒有逐一對照計畫。
- Windows 與 macOS、真實資料的分布、正式 DDL、持鎖時間、WAL 都沒有量。
- 兩行程各 2 次的組合沒有走完，更長的操作順序不在證明範圍。
- 方法二追蹤時，server 有 4 個、mcp 有 1 個測試失敗，`database-maintenance.test.ts` 載入失敗。判斷是工作樹沒有建置產物，沒有進一步確認；它們只用來收集寫入位置，不是驗收。維護這條路因此只有讀碼。
- 方法二只看得到測試有走到的寫入；沒被測試走到、表名又用樣板字串組的寫入，兩種方法都可能漏。W9 列出所有這種樣板寫入供複查。
- 執行偏差：有一次誤把 `tests/storage/` 整個目錄當參數，跑了約 57 秒，違反「只跑相關的單檔」。那次結果沒有使用。
- 臨時測試與追蹤設定已刪除，沒有提交；實測數字只能照「最小步驟」重做。

## 重算查詢

```inv
W1	12	grep -rnE "UPDATE change_revisions" packages/storage/src --include=*.ts
W2	24	grep -rnE "(INSERT( OR [A-Z]+)? INTO|UPDATE|DELETE FROM) sessions\b" packages/storage/src --include=*.ts
W3	4	grep -rnE "(INSERT( OR [A-Z]+)? INTO|UPDATE|DELETE FROM) session_links\b" packages/storage/src --include=*.ts
W4	22	grep -rnE "(INSERT( OR [A-Z]+)? INTO|UPDATE|DELETE FROM) projects\b" packages/storage/src --include=*.ts
W5	6	grep -rnE "(INSERT( OR [A-Z]+)? INTO|UPDATE|DELETE FROM) (work_events|raw_snapshots)\b" packages/storage/src --include=*.ts
W6	23	grep -rnE "(INSERT( OR [A-Z]+)? INTO|UPDATE|DELETE FROM) (knowledge|knowledge_feedback|knowledge_candidates)\b" packages/storage/src --include=*.ts
W7	20	grep -rnE "(INSERT( OR [A-Z]+)? INTO|UPDATE|DELETE FROM) (knowledge_pages|knowledge_page_versions)\b" packages/storage/src --include=*.ts
W8	30	grep -rnE "(INSERT( OR [A-Z]+)? INTO|UPDATE|DELETE FROM) (outstanding_items|outstanding_item_events|report_summaries|session_decisions)\b" packages/storage/src --include=*.ts
W9	16	grep -rnE "(INSERT( OR [A-Z]+)? INTO|UPDATE( OR [A-Z]+)?|DELETE FROM) [$][{]" packages/storage/src --include=*.ts
T1	12	grep -rnE "DROP TRIGGER" packages/storage/src --include=*.ts
T2	1	grep -rnE "INSERT OR REPLACE|REPLACE INTO" packages/storage/src --include=*.ts
T3	0	grep -rnE "PRAGMA (recursive_triggers|defer_foreign_keys|writable_schema)" packages apps --include=*.ts --exclude-dir=node_modules
T4	3	grep -rnE "SET data_revision = .SELECT data_revision FROM temp" packages/storage/src --include=*.ts
T5	2	grep -rnE "restoreStoredTimeTriggers[(]" packages/storage/src --include=*.ts
C1	6	grep -rnE "new DataRevisionCache" packages/storage/src --include=*.ts
C2	16	grep -rnE "\.(syncIndex|syncIndexForRead|rebuildIndex|reindexSessions)[(]" packages/storage/src --include=*.ts
B1	3	grep -nE "BEGIN IMMEDIATE" packages/storage/src/database-redaction.ts packages/storage/src/backup.ts packages/storage/src/database-initialization.ts
E1	88	grep -rnE "store\.(set|add|update|record|finalize|import|link|attach|apply|submit|delete|save|request|mark|review|resolve|batch|overturn|decide|prune|retry|cancel|create|sync)[A-Za-z]*[(]" apps/server/src apps/mcp/src apps/desktop/src --include=*.ts
F1	58	grep -rnE "REFERENCES (sessions|projects|knowledge)[(]id[)] ON DELETE" packages/storage/src --include=*.ts
N1	0	grep -rnlE "record_changes|projection_state" packages/storage/src --include=*.ts
```
