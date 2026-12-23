盤點結論：H 1 M 5

# b3 開工前盤點：請求表的合併、收斂與引用

基準：46426db49341716bbc571c5b36b3b9981e178332

設計的合併規則本身站得住。五張請求表在兩台電腦、候選請求在三台電腦的模型裡，`max(鍵)`、不帶進行中的列、由子列推回完成這三條都沒有反例（走到第 5 或第 6 層，沒有走完全部狀態）。問題出在設計沒寫到的地方：

| 編號 | 一句話 | 設計有沒有寫到 | 改完 b3 後 |
| --- | --- | --- | --- |
| H1 | 匯入尾段封存舊版知識時用現在的時鐘，另一台較晚的編輯會被舊內文蓋掉 | 第 6 節只修 migration，並明寫沿用尾段 | 仍在 |
| M1 | 兩台各自重試同一筆報告，第二筆和它的摘要永遠匯不進來 | 已知限制只寫「得到兩個 id」 | 變得更容易發生 |
| M2 | 候選提交沒有在交易內重查狀態：取消會被蓋掉，也會收兩批候選 | 第 4 步只補認領 | 仍在 |
| M3 | 清理請求未檢視項目的 Session 被刪掉後，永遠停在進行中，還擋住新的清理 | 已知限制只寫審查 | 仍在，而且不再匯出 |
| M4 | 知識頁已回答的更新請求，重匯舊檔後復活（`mergedUpdateRequest`） | 沒寫 | 仍在 |
| M5 | 第 3 步先上唯一索引、第 4 步才補認領條件，中間停住時認領會丟 UNIQUE 錯誤 | 切分順序有誤 | 第 4 步後消失 |

- H1 列為高：兩台的知識內文都變回較早的版本。稽核紀錄裡還找得到較晚的內文，但使用者看到的是舊的。
- M4 也會寫錯資料，列為中的理由：不丟內容，只讓頁面多一次待更新，而且不在這批的五張表內。
- 建議動工前先改設計五處（見各發現的「建議改設計」）。M4 另開一案，不併進 b3。

## 入口對照表

下列行號都是基準上的行號。未寫目錄的檔案在 `packages/storage/src/`；`mcp` 指 `apps/mcp/src/server.ts`，`routes/` 指 `apps/server/src/routes/`，`cli` 指 `apps/server/src/cli-core.ts`。「同交易」指判斷與寫入在同一個寫入交易。

### 五張請求表

| 列 | 入口（檔名:行號） | 操作 | 判斷用什麼 | 存下什麼 | 同交易 | 設計有沒有涵蓋 |
| --- | --- | --- | --- | --- | --- | --- |
| E01 | metadata-backfill-service.ts:507（mcp:1712、routes/backfill.ts:26） | 回補建立 | 冪等鍵、同範圍進行中的列 | pending 一列 | 是 | 第 3 節索引 |
| E02 | metadata-backfill-service.ts:773（mcp:1744、routes/backfill.ts:53） | 回補認領 | `status = 'pending'` | processing、started_at | 是（條件在 UPDATE） | 不需改 |
| E03 | metadata-backfill-service.ts:785 | 回補完成 | processing 且沒有缺口 | completed、completed_at | 是（條件在 UPDATE） | 第 1 節 |
| E04 | metadata-backfill-service.ts:855（mcp:1778、routes/backfill.ts:77） | 回補套用 | 開頭讀一次狀態；每個 Session 各自交易 | processing、Session 的檔案與驗證 | 否 | 第 3 節最後一條（只補專案範圍） |
| E05 | metadata-backfill-service.ts:657（mcp:1797、routes/backfill.ts:67） | 回補取消 | 目前狀態 | cancelled、completed_at | 是 | 第 1 節 |
| E06 | metadata-backfill-repository.ts:44 | 回補逾時（每次讀取、注意事項） | processing 且 started_at 過期 | failed，completed_at 為 NULL | 是 | 第 1 節 |
| E07 | agent-review-service.ts:830、835（mcp:976、routes/agent-review.ts:72） | 審查建立 | 冪等鍵、同專案進行中的列 | 請求一列、項目多列 | 是 | 沿用既有索引 |
| E08 | agent-review-service.ts:598（mcp:988） | 審查認領、重開 | 進行中（含 failed） | processing、started_at | 是（條件在 UPDATE） | 第 1 節 |
| E09 | agent-review-service.ts:1261、1306（mcp:1001） | 審查提交、完成 | 交易內重查；沒有未裁決項目或 `complete: true` | 項目結論、提交、completed | 是 | 第 1、4 節 |
| E10 | agent-review-service.ts:657（routes/agent-review.ts:101） | 審查取消 | 交易內狀態 | cancelled | 是 | 第 1 節 |
| E11 | agent-review-service.ts:1831 | 審查逾時 | processing 且過期 | failed | 是 | 第 1 節 |
| E12 | agent-review-service.ts:708、784、793（routes/agent-review.ts:110、115、133） | 推翻裁決 | 本機要有該請求的項目 | overturned_at，清掉引用 | 是 | 沒寫（L2） |
| E13 | agent-review-service.ts:1359、1388 | 裁決寫下引用 | 審查項目 | review_request_id | 是 | 第 5 節 SET NULL |
| E14 | session-decision-service.ts:356、knowledge-candidates.ts:713、737（routes/knowledge.ts:178、203） | 使用者自己裁決 | 決策或候選目前狀態 | 裁決；決策清掉引用 | 是 | 第 5 節 |
| E15 | outstanding-cleanup-service.ts:705（mcp:937、routes/outstanding-cleanup.ts:69） | 清理建立 | 冪等鍵、同專案進行中的列 | 請求與項目，item_count 固定 | 是 | 沿用既有索引 |
| E16 | outstanding-cleanup-service.ts:906、1090（mcp:961、routes/outstanding-cleanup.ts:119） | 清理提交、完成 | 已檢視數等於存下的 item_count | 提案、事件、completed | 是 | 第 1 節；沒寫 item_count（M3） |
| E17 | outstanding-cleanup-service.ts:928（routes/outstanding-cleanup.ts:129） | 清理取消 | 交易內狀態 | cancelled | 是 | 第 1 節 |
| E18 | knowledge-candidates.ts:803、810（mcp:1399、routes/knowledge.ts:158） | 候選建立、提交後自動開下一筆 | 同專案進行中的列 | pending 一列 | 是 | 第 3 節索引 |
| E19 | knowledge-candidates.ts:452（mcp:1411） | 候選認領、重開 | 交易外讀狀態；UPDATE 只有 `WHERE id = ?` | processing | 否 | 第 7 節第 4 步（M5） |
| E20 | knowledge-candidates.ts:558、584（mcp:1424） | 候選提交、完成 | 交易外讀狀態；UPDATE 只有 `WHERE id = ?` | 候選多列、completed、candidate_count | 否 | 沒寫（M2） |
| E21 | knowledge-candidates.ts:617（routes/knowledge.ts:168） | 候選取消 | 交易內狀態 | cancelled | 是 | 第 1 節 |
| E22 | knowledge-candidates.ts:906 | 候選逾時 | processing 且過期 | failed | 是 | 第 1 節 |
| E23 | report-synthesis-service.ts:469（mcp:1574、routes/reports.ts:70） | 報告建立 | 冪等鍵、同群組最新一筆 | pending 一列 | 是 | 沒有「一筆」約定 |
| E24 | report-synthesis-service.ts:1035（mcp:1613） | 報告認領 | `status = 'pending'` | processing | 是 | 不需改 |
| E25 | report-synthesis-service.ts:1249、1263、1294（mcp:1641、routes/reports.ts:167） | 存摘要、完成 | UPDATE 帶狀態條件 | 摘要、取代紀錄、completed | 是 | 第 4 節 |
| E26 | report-synthesis-service.ts:874（mcp:1656、routes/reports.ts:108） | 報告重試 | failed 或 cancelled，且本機沒有 `retry:<id>` 這個鍵 | 原列 cancelled；新列的 id 隨機、鍵固定 | 是 | 已知限制寫錯後果（M1） |
| E27 | report-synthesis-service.ts:960（mcp:1669、routes/reports.ts:125） | 報告取消 | 目前狀態 | cancelled | 是 | 第 1 節 |
| E28 | report-synthesis-request-repository.ts:42 | 報告逾時 | processing 且過期 | failed，completed_at 為 NULL | 是 | 第 1 節 |
| E29 | report-synthesis-service.ts:1424（routes/reports.ts:177） | 刪除摘要 | 摘要 id | 刪摘要；請求仍 completed | 是 | 不受影響（completed 不靠子列維持） |
| E30 | project-data-export.ts:299–377（routes/system.ts:383、cli:645） | 匯出 | 範圍 | 檔案，含進行中的列 | 讀取 | 第 2 節在匯入端處理 |
| E31 | project-data-transfer.ts:604、2415 | 匯入：舊檔正規化 | 沒有日曆、awaiting_review | failed、completed | 是 | 第 1 節 |
| E32 | project-data-transfer.ts:2226（routes/system.ts:384–392、cli:678） | 匯入：同 id 的列 | versionRank | 其中一列 | 是 | 第 1 節 |
| E33 | project-data-transfer.ts:294、1038、1078 | 匯入：新列與佔位 | OPEN_REQUEST_STATUSES（沒有候選與報告）、UNIQUE_FIELDS | 新列，或 unique 衝突 | 是 | 第 2 節刪除佔位；鍵衝突沒寫（M1） |
| E34 | project-data-transfer.ts:1412 | 匯入：引用的審查請求 | 本機或這次會寫入 | 衝突，或照寫 | 是 | 第 5 節 |
| E35 | project-data-transfer.ts:3345、3465 | 匯入：由摘要補完成 | 有摘要列（只有報告） | completed、MIN(created_at) | 是（寫入後才跑） | 第 4 節 |
| E36 | project-data-transfer.ts:674 | 匯入：只選一個專案 | 是否引用該專案的 Session | 篩過的列 | 讀取 | 不受影響 |
| E37 | project-data-decision-sets.ts:66、148 | 匯入：決策整組替換 | DECISION_VERDICT_SQL（含本機進行中的審查） | 刪除、搬移決策 | 是 | 沒寫（L3） |
| E38 | session-deletion-service.ts:114、119、122（routes/sessions.ts:208） | 刪除 Session | Session 已作廢 | 刪審查與清理的項目；候選的 session_id 變 NULL | 是，但不重算請求狀態 | 只寫審查；清理沒寫（M3） |
| E39 | store.ts:2013（mcp:1293、routes/sessions.ts:287） | 作廢、還原 Session | Session 狀態 | 不寫請求 | 是 | 不受影響 |
| E40 | project-deletion-service.ts:136–213、529（routes/projects.ts:171） | 刪除專案 | 專案，與引用其 Session 的全域請求 | 刪請求與子列 | 是 | 不受影響 |
| E41 | schema-migrations.ts:1556、1856、database-initialization.ts:147 | 既有升級 | 版本 | awaiting_review 改 completed；沒有日曆的改 failed | 是 | 第 1 節 |
| E42 | （本批新增的 migration） | 升級收斂 | requested_at、id | 補完成、每範圍一筆、索引 | 設計寫明一個交易 | 第 3、4 節 |
| E43 | stored-time-hashes.ts:119、127、131（cli:523） | 改寫存下的時間 | 有沒有進行中的審查 | 項目的指紋 | 是 | 不受影響 |
| E44 | database-redaction.ts:133–153（cli:546） | 遮蔽 | 文字規則 | failure_reason、理由等文字 | 是 | 不受影響 |
| E45 | cli:766 | 還原備份 | 檔案 | 整個資料庫換掉，再走升級 | 不適用 | 由 E42 處理 |
| E46 | attention-service.ts:387、context-recall-service.ts:1862、knowledge-candidate-backlog.ts:134、request-lists.ts:62 | 讀來決定要不要提醒、列候選 | 狀態；backlog 排除 cancelled | 不寫（先跑逾時） | 讀取 | 注意事項的孤兒列沒寫（L4） |
| E47 | project-data-transfer.ts:1920、knowledge-page-service.ts:1190、2647（mcp:1459、routes/knowledge.ts:223） | 知識頁更新請求：要求、存檔回答、匯入合併 | 這次匯入新增的最新版本 | update_requested_at | 是 | 沒寫（M4） |

### 取代鏈

| 列 | 入口（檔名:行號） | 操作 | 判斷用什麼 | 存下什麼 | 同交易 | 設計有沒有涵蓋 |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | knowledge-service.ts:1301–1354（mcp:1350、routes/knowledge.ts:80） | 記錄知識並取代舊的 | supersededKnowledge | 新列、封存舊列（時鐘） | 是 | 規則相同 |
| S2 | knowledge-service.ts:1385–1412、1519（mcp:1436、routes/knowledge.ts:90） | 編輯、封存、還原 | 有效的後繼者 | 狀態；還原後封存前面的 | 是 | 規則相同 |
| S3 | agent-review-service.ts:1426 | 審查裁決取代 | 審查項目 | 走 S1 | 是 | 規則相同 |
| S4 | agent-review-service.ts:1511–1558 | 推翻裁決 | 建立出來的知識是否仍有效 | 封存新的、走 S2 還原舊的 | 是 | 規則相同 |
| S5 | project-data-transfer.ts:1395 | 匯入：supersedes_id 是否存在 | 本機或檔案 | 衝突 | 是 | 不受影響 |
| S6 | project-data-transfer.ts:2226 | 匯入：同 id 的知識 | versionRank | 其中一整列 | 是 | 不受影響 |
| S7 | project-data-transfer.ts:3145、3481 | 匯入尾段封存 | supersededKnowledge | 封存，時間是 `max(現在, 秩 + 1 ms)` | 是 | 第 6 節明寫沿用（H1） |
| S8 | （本批新增的 migration） | 升級封存 | 同一規則的遞迴 SQL | 封存，時間是秩 + 1 ms | 是 | 第 6 節 |
| S9 | project-deletion-service.ts:555 | 刪除專案 | 專案 | 整條鏈一起刪 | 是 | 不受影響 |
| S10 | timeline-repository.ts:201、501 | 讀取取代關係 | supersedes_id | 不寫 | 讀取 | 不受影響 |

### 兩種找法的對帳

- **由 SQL 往外**：找五個表名、`review_request_id`、`supersedes_id`、`update_requested_at` 的每個 SQL，再往上找呼叫者。
- **由對外入口往內**：列出 MCP 工具、REST 路由、CLI 命令，再加上升級與背景逾時，往下追到寫入。

| 只有一邊找到 | 哪一邊 | 原因 |
| --- | --- | --- |
| E38 刪清理項目 | 入口往內 | 刪的是 `outstanding_items`，項目由外鍵連帶刪除，SQL 裡沒有請求表的名字 |
| E32、E33、E40 | 入口往內 | 表名是變數，`INSERT INTO <表名>` 找不到 |
| E43、E44、E45 | 入口往內 | CLI 才有的入口；遮蔽的表名在設定物件裡 |
| E06、E11、E22、E28 逾時 | SQL 往外 | 沒有對外入口，藏在每次讀取的開頭 |
| E18 自動開下一筆 | SQL 往外 | 對外入口叫「提交」，看不出會建立 |
| E37 | SQL 往外（`review_request_id`） | 請求表只出現在共用的裁決條件裡 |

對帳後兩邊合起來就是上面 47 列加 10 列，沒有剩下未歸類的寫入點。

## 不變式

對任何資料庫 D、檔案 f、策略 s，請求列 r：

```text
(1) 每個範圍（回補、審查、清理、候選）：進行中的列 ≤ 1
(2) 有候選或摘要列，或（審查、清理）沒有未裁決項目且至少一項有結論  ⇒  r 已終止
(3) 任何一步之後：層(r) 不下降；completed 不變成其他狀態；cancelled 只因「有產出」而變成 completed
(4) 匯入(匯入(D, f, s), f, s) = 匯入(D, f, s)，且第二次的寫入數 = 0
(5) 兩台以 newer-wins 互相匯入後：終止的列逐欄相同；使用者的編輯不會被自動動作（升級、匯入尾段）蓋掉
```

取代鏈用 (4)、(5) 再加上「環以外，一條鏈最多一筆有效」。

### 逐列、逐 commit

「✓」一致，「✗」不一致，「—」這一列不影響不變式。欄位 C1–C5 是只做到設計第 7 節第幾個 commit 就停住時的狀態。「判定」欄：一致／不一致（發現）／設計之後才一致。

| 列 | 基準 | C1 | C2 | C3 | C4 | C5 | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| E01 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E02 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E03 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E04 | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ | 設計之後才一致（專案範圍）；逾時後補完仍是 failed，見 L5 |
| E05 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E06 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E07 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E08 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E09 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E10 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E11 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E12 | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | C2 起另一台無法推翻進行中審查的裁決（L2） |
| E13 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E14 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E15 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致；被 M3 卡住時會拒絕建立 |
| E16 | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | 不一致（M3） |
| E17 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E18 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E19 | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ | 設計之後才一致；C3 停住時改成丟錯誤（M5） |
| E20 | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | 不一致（M2） |
| E21 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 自身一致；結果會被 E20 蓋掉 |
| E22 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E23 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E24 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E25 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E26 | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | 不一致（M1）；C2 起更容易發生 |
| E27 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E28 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E29 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E30 | — | — | — | — | — | — | 只讀 |
| E31 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E32 | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | 設計之後才一致；前提是候選數有重算（L1） |
| E33 | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | 「一個範圍一筆」C2 起一致；重試鍵衝突仍在（M1） |
| E34 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E35 | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | 設計之後才一致（基準的候選停在 pending） |
| E36 | — | — | — | — | — | — | 只篩選 |
| E37 | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | C2 起另一台沒有「進行中審查」的保護（L3，未實測） |
| E38 | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | 清理不一致（M3）；審查是設計列出的已知限制 |
| E39 | — | — | — | — | — | — | 不寫請求 |
| E40 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| E41 | ✗ | ✗ | ✗ | ✓ | ✓ | ✓ | 設計之後才一致（舊版留下的兩筆進行中） |
| E42 | — | — | — | ✓ | ✓ | ✓ | C3 才存在 |
| E43 | — | — | — | — | — | — | 不改狀態 |
| E44 | — | — | — | — | — | — | 不改狀態 |
| E45 | ✗ | ✗ | ✗ | ✓ | ✓ | ✓ | 設計之後才一致（還原舊備份後走升級） |
| E46 | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | C2 起匯入會留下孤兒的注意事項偏好（L4） |
| E47 | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | 不一致（M4） |
| S1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| S2 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| S3 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| S4 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| S5 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| S6 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| S7 | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | 不一致（H1） |
| S8 | — | — | — | — | — | ✓ | C5 才存在；在它之前舊鏈仍有兩筆有效 |
| S9 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 一致 |
| S10 | — | — | — | — | — | — | 只讀 |

所以設計第 7 節說的「每個 commit 單獨停住時都必須一致」目前不成立。C1 停住時沒有新的不一致。C2 新增 E12、E37、E46 三處小倒退，並讓 M1 更常發生。C3 新增 M5。C4、C5 不新增。C1–C5 的 ✗／✓ 是依設計文字、模型與基準實測推得，這五個 commit 還沒有實作可以跑。

## 模型與結果

模型依設計文字寫成，不匯入產品。每支都是去重的廣度優先搜尋，單獨執行都在 60 秒內結束；時間只保留先後，所以同樣的步驟晚一點再做是同一個狀態。判準直接看資料列與「再匯入一次會寫幾筆」，不看哪個函式跑過。反例數＝被違反的判準數，每個判準只留最短的一條路徑。錯版要弄紅原規則沒有紅的判準才算紅。

| 模型 | 第一行 | 第二行 | 走完了嗎 |
| --- | --- | --- | --- |
| `backfill.model.mjs`：回補，兩台 | 窮舉結果：反例 0、狀態 24514 | 錯版：紅 3 | 否，完整走過 6 層 |
| `candidate.model.mjs`：候選，兩台 | 窮舉結果：反例 0、狀態 28614 | 錯版：紅 5 | 否，完整走過 6 層 |
| `report.model.mjs`：報告，兩台 | 窮舉結果：反例 1、狀態 38917 | 錯版：紅 2 | 否，完整走過 5 層 |
| `review.model.mjs`：審查，兩台 | 窮舉結果：反例 1、狀態 20221 | 錯版：紅 2 | 否，完整走過 5 層 |
| `cleanup.model.mjs`：清理，兩台 | 窮舉結果：反例 1、狀態 26536 | 錯版：紅 2 | 否，完整走過 6 層 |
| `three.model.mjs`：候選，三台 | 窮舉結果：反例 0、狀態 9726 | 錯版：紅 2 | 否，完整走過 6 層 |
| `race.model.mjs`：候選，兩個行程同一個資料庫 | 窮舉結果：反例 2、狀態 241 | 錯版：紅 2 | 是，沒有新狀態，完整走過 12 層 |
| `page-request.model.mjs`：知識頁更新請求（今天的規則） | 窮舉結果：反例 2、狀態 144779 | 錯版：紅 2 | 否，完整走過 6 層 |
| `chain.model.mjs`：取代鏈（設計原文） | 窮舉結果：反例 1、狀態 257815 | 錯版：紅 2 | 否，完整走過 5 層 |
| `chain-rank.model.mjs`：取代鏈（尾段改用秩 + 1 ms） | 窮舉結果：反例 0、狀態 238468 | 錯版：紅 2 | 否，完整走過 5 層 |

- 沒走完的模型，結論只到該層數為止。
- 「反例 0」的四支之中，`chain-rank` 是本報告建議的改法，不是設計原文。
- 其他改法的結果在各 `.out` 的「改法」行：重試 id 由原請求推出、刪除時順便判斷完成、提交加狀態條件、頁面記住已回答的時間，都是反例 0，層數都不小於原反例的長度。

操作與對照表的對應：

| 模型的操作 | 對照表的列 |
| --- | --- |
| 建立 | E01、E07、E15、E18、E23 |
| 認領、重開 | E02、E08、E19、E24 |
| 完成、裁決一項 | E03、E04、E09、E16、E20、E25 |
| 取消／逾時 | E05、E10、E17、E21、E27／E06、E11、E22、E28 |
| 重試 | E26 |
| 刪除一項的 Session | E38 |
| 匯出存檔、匯入新檔與舊檔（兩種策略） | E30、E31、E32、E33、E35 |
| 升級、「舊版留下」的起點 | E41、E42、E45 |
| `race` 的「讀到可做」與「寫入」分兩步 | E18、E19、E20、E21、E22 |
| `page-request` 全部 | E47 |
| `chain` 的改、封存、還原、升級、匯入 | S1、S2、S6、S7、S8（S3、S4 走 S1、S2） |

沒放進模型的列：

| 列 | 原因 |
| --- | --- |
| E12、E13、E14、E34、E37 | 引用與裁決是另一組列；設計紅隊已實測 M1、L4、L7，這裡只用產品實測 E12 |
| E29 | 刪摘要後 completed 不變，再匯入會帶回摘要；設計不改這個行為 |
| E36、E46、S5、S10 | 只篩選或只讀 |
| E39、E43、E44 | 不寫狀態與時間欄 |
| E40、S9 | 整個專案一起刪，沒有剩下的列可以不一致 |

## 發現

重現方式：在這個目錄的 checkout 根目錄先跑 `pnpm install --frozen-lockfile` 與 `pnpm build`，把本節末尾的腳本存成根目錄的 `repro.mjs`，執行 `node repro.mjs`，用完刪掉。全部是合成資料。

### H1 匯入尾段封存用時鐘，較晚的編輯被舊內文蓋掉（實測）

- **最小步驟**：
  1. 兩台都有知識 x。A 記錄 y 取代 x，x 在 A 封存。
  2. B 把 x 的內文改成「edit one」，匯出檔案 f。
  3. B 再改成「edit two」。
  4. A 以 `newer-wins` 匯入較舊的 f：x 拿到「edit one」，尾段隨即封存，時間寫成**現在**。
  5. 兩台互相匯入。
- **結果**：兩台的 x 都是「edit one」。較晚的「edit two」只留在稽核紀錄。
- **根因**：`archiveKnowledge(…, nowIso())`（project-data-transfer.ts:3481）把自動封存當成一次新的編輯。設計紅隊的 M5 找到同一件事，但只修了 migration。
- **建議改設計**：第 6 節最後一句「由匯入尾段既有的 `supersededKnowledge` 再封存」補上「時間同樣用該列的秩 + 1 ms，不讀時鐘」。使用者自己觸發的封存（S1、S2）照舊用時鐘。`chain-rank` 模型依此跑到第 5 層沒有反例。

### M1 兩台各自重試同一筆報告，第二筆永遠匯不進來（實測）

- **最小步驟**：報告 R 在兩台都是 cancelled 或 failed；兩台各按一次重試並存好摘要；互相匯入。
- **結果**：請求是 `unique` 衝突，摘要是 `dependency` 衝突，兩個方向都一樣，重匯多少次都不會進來。
- **b3 會放大它**：
  - 今天，A 重試後匯出，B 匯入就拿到那筆 pending；B 再按重試會回同一筆（`duplicate: true`）。
  - 依第 2 節濾掉進行中的列後，B 只看到 R 已取消；B 按重試得到不同 id、相同鍵的一筆（`duplicate: false`），之後 A 完成的報告進不了 B。
- **根因**：鍵由原請求推出（`retry:<id>`，report-synthesis-service.ts:271），id 卻是隨機的（:867）。
- **建議改設計**：
  - 第 2 節或第 7 節第 2 步加一條「重試的 id 由被重試的請求 id 推出，同一筆重試在每台都是同一個 id」。
  - 已知限制第一條改寫成「舊版已經產生的同鍵不同 id 仍會衝突」。
  - 這一條要和第 2 步同一個 commit，或更早。

### M2 候選提交沒有在交易內重查狀態（實測）

- **最小步驟**：
  - 甲提交候選，讀到狀態可做；寫入前，乙（另一個行程，例如網頁）取消同一筆。甲照樣寫入，請求從 cancelled 變 completed。
  - 把乙的動作換成提交：同一筆請求收下兩批候選，candidate_count 只記最後一批。
- **根因**：knowledge-candidates.ts:517 起在交易外讀狀態，:584 的 UPDATE 只有 `WHERE id = ?`。清理與審查都在交易內重查，只有候選沒有。
- **建議改設計**：第 7 節第 4 步「候選認領的 UPDATE 加狀態條件」改成「候選的認領與提交都在交易內重查狀態；提交不符時不寫候選，回既有的 request_not_open 或重放結果」。

### M3 清理請求在 Session 刪除後永遠停在進行中（實測）

- **最小步驟**：
  1. 清理請求有兩項，先提交一項。
  2. 作廢並刪除另一項的 Session。
- **結果**：
  - 請求仍是 pending，`itemCount` 2、`examinedCount` 1。
  - 沒有項目可交：空的提交被拒絕，重交已檢視的項目回 `already_examined`。
  - 新的清理回 `active_request_exists`。唯一的出路是使用者取消，已做的檢視就記成取消。
- **根因**：item_count 是建立時存下的數字，項目卻由外鍵連帶刪除；刪除 Session 時沒有重新判斷完成。
- **和 b3 的關係**：第 2 節之後，停在進行中的清理連同提案與狀態事件都不會帶到另一台。
- **建議改設計**：
  - 第 4 節的完成條件對審查與清理用同一句「沒有未裁決項目，且至少一項有結論」，並寫明刪除 Session 的交易內也要判斷一次。
  - 這樣已知限制最後一條（審查）可以一起拿掉。若決定不做，至少把清理加進已知限制。

### M4 知識頁已回答的更新請求會復活（實測）

- **最小步驟**：A 要求更新知識頁並匯出 f；B 匯入 f，存檔回答（請求清空）；B 再匯入同一份 f。
- **結果**：第二次匯入寫入 1 筆，`update_requested_at` 變回原來的時間；第三次才是零寫入。
- **根因**：`mergedUpdateRequest`（project-data-transfer.ts:1920）用「這次匯入新增的最新版本」判斷有沒有回答。版本都已在本機時沒有新增，就當作沒回答。
- **是不是同一根因、要不要併進 b3**：
  - 同一類：「已處理」沒有存成事實，而是由當次匯入推測，和匯入把已完成的請求弄回未完成是同一種錯。
  - 不併：它不在五張表，沒有請求 id、層與子列，`merge = max(鍵)` 和補完成的函式都用不上。
  - 只改讀法也不夠：代理人存檔回答的是哪一次請求，現有欄位看不出來，需要多存一個「已回答到的請求時間」，也就是新欄位與匯出契約。
- **建議**：另開一案。規則是 `answered = max(兩邊)`，`requested > answered` 才算待處理。`page-request` 模型依此跑到第 6 層沒有反例。設計的已知限制加一條指向它。

### M5 第 3 步與第 4 步的順序反了（實測，索引用設計第 3 節的寫法加在基準上）

- **最小步驟**：甲讀到候選請求可認領；乙提交完成，並開了下一筆；甲寫入認領。
- **結果**：
  - 沒有索引（基準）：已完成的請求變回 processing，同一專案兩筆進行中。
  - 有索引、沒有狀態條件（停在 C3）：甲收到 `UNIQUE constraint failed`。
- **根因**：索引先上，會違反它的寫入點還沒改。
- **建議改設計**：第 7 節把候選的狀態條件（M2 與認領）移到第 3 步之前，或併進第 3 步；第 4 步只留 requestId 的專案範圍。

### 低風險

| 編號 | 內容 | 依據 | 建議 |
| --- | --- | --- | --- |
| L1 | 第 1 節說 candidate_count「由候選列重算」，第 4 節說 completed 的列「整列不動」。兩台各交一批後聯集兩筆，基準的數字仍是 1。沒有找到產品用這個數字做決定的地方。 | 實測（基準）、模型錯版 `keepCount` | 第 4 節寫明：衍生欄不算「整列」，候選列有增減就重算，預覽也算這一筆 |
| L2 | C2 之後，審查還在進行時裁決已帶到另一台，但項目沒帶；另一台推翻會回 `not_agent_reviewed`。今天可以推翻。使用者仍可直接改裁決。 | 實測（依設計濾檔） | 列入已知限制 |
| L3 | 同一情況下，另一台沒有「正在審查中」的保護，決策整組替換可能換掉審查中的決策。 | 推論，未實測 | 列入已知限制，或在第 5 節說明 |
| L4 | `attention_preferences.source_id` 不是外鍵，`PRAGMA foreign_key_list` 推不出來。濾掉進行中的請求後，偏好列照樣寫入，成為孤兒，狀態是 visible。 | 實測（依設計濾檔） | 第 5 節加一句：這類宣告式引用跟著請求不帶 |
| L5 | 回補逾時成 failed 後，Agent 仍可用同一個 requestId 寫完所有 Session，請求永遠是 failed；取消只在開頭檢查一次。Session 的資料是對的。 | 讀碼，未實測 | 可不處理；列入已知限制 |
| L6 | `merge` 策略下，本機進行中、檔案已完成的同一筆，每次重匯都回報一筆衝突（基準就如此）。零寫入成立，但和 docs/rest-api.md:305 的「0 衝突」不符。 | 實測（基準） | 第 4 節寫明：檔案有同 id 的 completed 列時算 keep，不算衝突 |

### 重現腳本

```js
import { twoMachines, setClock } from "./docs/experiments/exit-open-requests/world.mjs";
import { twoSides } from "./docs/experiments/exit-request-revival/world.mjs";
import { TABLES } from "./docs/experiments/exit-request-revival/tables.mjs";

let now = Date.UTC(2030, 0, 1, 9);
const tick = () => setClock((now += 60_000));
const how = { strategy: "newer-wins", entry: "bundle" };
const states = (side) =>
  side
    .rows()
    .map((row) => row.status)
    .sort()
    .join("+");
const conflicts = (result) => result.conflictDetails.map((entry) => `${entry.table}:${entry.category}`).join(" ");
/** Runs `act` as another process would: just before the next write transaction of `db` starts. */
const before = (db, act) => {
  const exec = db.exec.bind(db);
  let waiting = true;
  db.exec = (sql) => {
    if (waiting && sql.startsWith("BEGIN IMMEDIATE")) ((waiting = false), act());
    return exec(sql);
  };
};

{
  const { a, b } = twoMachines();
  const record = (title, more = {}) =>
    a.store.recordKnowledge({
      projectRoot: a.projects.p1.root,
      idempotencyKey: title,
      kind: "gotcha",
      title,
      body: title,
      ...more,
    }).knowledge.id;
  const edit = (body) => (tick(), b.store.updateKnowledge({ projectRoot: b.projects.p1.root, knowledgeId: x, body }));
  const x = record("old");
  (tick(), b.import(a.file(), how));
  (tick(), record("new", { supersedesId: x }));
  edit("edit one");
  const older = b.file();
  edit("edit two");
  (tick(), a.import(older, how));
  (tick(), a.import(b.file(), how));
  (tick(), b.import(a.file(), how));
  console.log(
    "H1",
    [a, b].map(({ db }) => db.prepare("SELECT body FROM knowledge WHERE id = ?").get(x).body).join(" | "),
  );
}
for (const design of [false, true]) {
  const { a, b } = twoSides(TABLES.report_synthesis);
  const id = a.create("p1", "key");
  (tick(), a.cancel(id));
  if (design) (tick(), b.import(a.file(), how));
  (tick(), a.retry(id));
  const file = a.file();
  if (design)
    file.tables.report_synthesis_requests = file.tables.report_synthesis_requests.filter(
      (row) => row.status !== "pending",
    );
  (tick(), b.import(file, how));
  tick();
  const { duplicate } = b.retry(id);
  a.submit(a.rows().find((row) => row.key.startsWith("retry:")).id);
  tick();
  const result = b.import(a.file(), how);
  console.log(
    "M1",
    design ? "第 2 節" : "今天",
    `duplicate=${duplicate}`,
    `摘要=${b.results().length}`,
    conflicts(result),
  );
}
for (const other of ["cancel", "submit"]) {
  const { a } = twoSides(TABLES.knowledge_candidate);
  const id = a.create("p1");
  const [sourceSessionId] = JSON.parse(
    a.machine.db.prepare("SELECT source_session_ids_json AS ids FROM knowledge_candidate_requests").get().ids,
  );
  const candidates = [
    { sourceSessionId, kind: "gotcha", title: "F", body: "F", rationale: "F", tags: [], references: [], appliesTo: [] },
  ];
  const submit = () => a.machine.store.submitKnowledgeCandidates({ requestId: id, candidates });
  before(a.machine.db, () => (other === "cancel" ? a.cancel(id) : submit()));
  submit();
  console.log("M2", `對方先 ${other}`, states(a), `候選=${a.results().length}`, `candidate_count=${a.row(id).content}`);
}
{
  const { a } = twoSides(TABLES.outstanding_cleanup);
  const { store, db, projects } = a.machine;
  a.session("p1");
  const requestId = a.create("p1", "key");
  const [first, last] = db
    .prepare("SELECT item_id AS item, source_session_id AS session FROM outstanding_cleanup_request_items")
    .all();
  store.submitOutstandingCleanupProposals({
    requestId,
    idempotencyKey: "one",
    examinedItemIds: [first.item],
    proposals: [],
  });
  (tick(), store.setSessionVoid({ sessionId: last.session, voided: true, reason: "F" }));
  store.deleteSession(last.session);
  a.session("p1");
  const next = store.createOutstandingCleanupRequest({ projectId: projects.p1.id, idempotencyKey: "two" });
  const left = store.getOutstandingCleanupContext({ requestId }).request;
  console.log("M3", left.status, `${left.examinedCount}/${left.itemCount}`, next.reason);
}
{
  const { a, b } = twoMachines();
  const slug = "architecture";
  const projectRoot = b.projects.p1.root;
  (tick(), a.store.requestKnowledgePageUpdate({ projectRoot: a.projects.p1.root, slug }));
  const file = a.file();
  (tick(), b.import(file, how));
  const asked = () => b.db.prepare("SELECT update_requested_at AS at FROM knowledge_pages WHERE slug = ?").get(slug).at;
  const { reviewToken } = b.store.getKnowledgePageContext({ projectRoot, slug });
  const { id } = b.db.prepare("SELECT id FROM sessions WHERE project_id = ?").get(b.projects.p1.id);
  const sections = [{ heading: "H", content: "F", sourceSessionIds: [id] }];
  (tick(), b.store.saveKnowledgePage({ projectRoot, slug, idempotencyKey: "page", reviewToken, sections }));
  const saved = asked();
  tick();
  console.log(
    "M4",
    `存檔後=${saved}`,
    `重匯寫入=${b.import(file, how).changed}`,
    `重匯後=${asked()}`,
    `再重匯寫入=${b.import(file, how).changed}`,
  );
}
for (const index of [false, true]) {
  const { a } = twoSides(TABLES.knowledge_candidate);
  const { store, db, projects } = a.machine;
  const id = a.create("p1");
  if (index)
    db.exec(
      "CREATE UNIQUE INDEX one_open ON knowledge_candidate_requests(project_id) WHERE status IN ('pending', 'processing', 'failed')",
    );
  before(db, () => {
    a.submit(id);
    (tick(), a.session("p1"));
    store.requestKnowledgeCandidates(projects.p1.root);
  });
  let answer;
  try {
    answer = store.getKnowledgeCandidateContext({ requestId: id }).outcome;
  } catch (error) {
    answer = error.message;
  }
  console.log("M5", index ? "有索引" : "沒有索引", answer, states(a));
}
```

基準上的輸出：

```text
H1 edit one | edit one
M1 今天 duplicate=true 摘要=1
M1 第 2 節 duplicate=false 摘要=0 report_synthesis_requests:unique report_summaries:dependency
M2 對方先 cancel completed 候選=1 candidate_count=1
M2 對方先 submit completed 候選=2 candidate_count=1
M3 pending 1/2 active_request_exists
M4 存檔後=null 重匯寫入=true 重匯後=2030-01-01T09:20:00.000Z 再重匯寫入=false
M5 沒有索引 knowledge_candidate_context pending+processing
M5 有索引 UNIQUE constraint failed: knowledge_candidate_requests.project_id completed+pending
```

## 主張分級

| 等級 | 主張 |
| --- | --- |
| 實測（基準的產品） | H1、M1、M2、M3、M4；M5 的「沒有索引」那一半；L1 的基準數字、L6 |
| 實測（基準的產品，加上依設計改過的檔案或索引） | M1 的放大、M5 的「有索引」那一半、L2、L4 |
| 實測（模型） | 上節的反例數、錯版與改法；只到所列層數 |
| 讀碼 | 對照表的判斷、寫入與交易欄；L5 |
| 前例 | 沒有另外查；設計與既有實驗 `exit-open-requests`、`exit-request-revival` 已經答到 |
| 推論（未實測） | L3；C1–C5 停住時的一致性；升級收斂在模型裡的結果套到真正的 SQL |

## 反例嘗試

試著推翻設計，但沒有成功的：

- **三台電腦、一筆候選請求**，任意順序匯入新檔與舊檔：第 6 層以內終止列都相同。
- **補完成的 −1 ms**：先以 `merge` 匯入推回完成，再以 `newer-wins` 拿到真正的完成，兩台相同。
- **舊檔的 awaiting_review 與沒有日曆的報告**：正規化後和就地升級的結果相同。
- **升級收斂時兩台留下不同的一筆**：互相匯入後終止列仍相同，沒有兩筆進行中。
- **已取消、但另一台有產出**：都推回 completed，不會停在 cancelled。

試著推翻自己的發現：

- H1：升級若照設計用秩 + 1 ms，尾段仍用時鐘，模型仍紅；兩處都改才綠。所以不是 migration 可以順便解決的。
- H1：只有匯入自己的舊檔不會觸發，因為沒有寫入任何列；要有另一台的較舊檔案，或另一台還沒帶過來的編輯。
- M1：同一台重試兩次不會發生，鍵會擋住並回原來那筆。
- M2：同一個行程內不會發生，兩次呼叫之間沒有讓出；要兩個行程，例如 App 與 MCP server。
- M3：交上帶提案的已檢視項目，已檢視數不會增加，仍然卡住（讀碼）。
- 模型早期版本曾在候選與報告報出「終止列不同」，查出是比較時欄位順序不同造成的假反例，已修掉，不列為發現。

## 四問

1. **根因？** 五個不一致有兩個來源。一是**自動動作或當次呼叫的狀態被當成事實**（H1 的時鐘、M4 的「這次新增了什麼」、M3 的固定總數、M1 的隨機 id）；二是**判斷和寫入不在同一個交易**（M2、M5）。
2. **同類有沒有一起找？** 有：
   - 交易外判斷：`grep -nE "UPDATE [a-z_]+_requests" -r packages/storage/src`，逐一看 WHERE 與交易；只有候選的認領與提交沒有條件。回補套用不在一個交易，但狀態條件在 UPDATE。
   - 自動動作用時鐘：`grep -rn "archiveKnowledge(" packages/storage/src`，三個呼叫只有匯入尾段是自動的。
   - 鍵固定、id 隨機：`grep -rnE "retry:|IdempotencyKey\(" packages/storage/src`，請求表裡只有報告重試由另一列推出鍵。handoff 匯入的 Session（store.ts:555）也是鍵固定、id 隨機，不在這批的表內，沒有查。
   - 存下的總數：`grep -rnE "item_count" packages/storage/src`；審查用「還有沒有未裁決項目」判斷，只有清理拿它判斷完成。
3. **能否改成公式？** 可以：
   - 自動封存時間 `= 秩(列) + 1 ms`。
   - 重試 `id = f(原請求 id)`。
   - 完成 `= 沒有未裁決項目 ∧ 至少一項有結論`。
   - 待更新 `= requested > max(answered)`。
   - 認領與提交：`UPDATE … WHERE id = ? AND status IN 進行中`，影響 0 列就當作沒讀到。
4. **有沒有動測試？** 沒有。產品、既有測試、基準、帳本都沒改；重現腳本沒有提交，只留在本報告裡。

## 未查

- 沒有跑既有測試（產品沒有改動），也沒有實作任何一個 commit。
- 模型除了 `race` 都沒有走完；只有單一專案，沒有「全部專案」的請求。
- 串流匯入入口（本次重現都用記憶體中的檔案）。
- E37 的決策整組替換（L3）、E43 與 E44 對進行中請求的實際影響。
- 網頁端如何呈現 M1 的衝突與 M3 的卡住。
- 升級收斂在大量資料下的時間。
- 桌面 App 與 MCP server 同時寫入的真實時序；M2、M5 是在第一個交易開始前插入另一個呼叫做出來的。

## 可重算的清單

```inv
W01	5	grep -rnE "INSERT INTO (metadata_backfill|agent_review|outstanding_cleanup|knowledge_candidate|report_synthesis)_requests " packages/storage/src --include=*-service.ts --include=knowledge-candidates.ts
W02	21	grep -rnE "UPDATE (metadata_backfill|agent_review|outstanding_cleanup|knowledge_candidate|report_synthesis)_requests" packages/storage/src --include=*.ts --exclude=schema-migrations.ts
W03	3	grep -nE "UPDATE (metadata_backfill|agent_review|outstanding_cleanup|knowledge_candidate|report_synthesis)_requests" packages/storage/src/schema-migrations.ts
W04	5	grep -rnE "review_request_id = (NULL|\?)" packages/storage/src --include=*.ts
W05	2	grep -rnE "update_requested_at = (NULL|\?)" packages/storage/src --include=*.ts
W06	4	grep -rnE "archiveKnowledge\(" packages/storage/src --include=*.ts
W07	4	grep -rnE "supersededKnowledge\(" packages/storage/src --include=*.ts
W08	2	grep -nE "DELETE FROM (agent_review_request_items|outstanding_items) WHERE source_session_id" packages/storage/src/session-deletion-service.ts
H1	1	grep -nF "archiveKnowledge(this.db, plan.supersededKnowledge, nowIso())" packages/storage/src/project-data-transfer.ts
M1a	1	grep -nE "const nextId = randomUUID\(\)" packages/storage/src/report-synthesis-service.ts
M1b	1	grep -nF "retry:" packages/storage/src/report-synthesis-service.ts
M2	3	awk '/UPDATE knowledge_candidate_requests/{f=3} f&&/WHERE id = \?/{print FILENAME": "FNR} f{f--}' packages/storage/src/knowledge-candidates.ts
M3	1	grep -nF "examined_count === request.item_count" packages/storage/src/outstanding-cleanup-service.ts
M4	2	grep -nF "mergedUpdateRequest(" packages/storage/src/project-data-transfer.ts
I01	2	grep -nE "UNIQUE INDEX idx_(outstanding_cleanup_active_project|agent_review_requests_open_project)" packages/storage/src/database-schema.ts
I02	3	grep -nE "^  (outstanding_cleanup|agent_review|metadata_backfill)_requests: \[\"pending\"" packages/storage/src/project-data-transfer.ts
P01	23	grep -nE "registerStoreTool\(\"work_[a-z_]*(backfill|agent_review|outstanding_cleanup|knowledge_candidate|report_synthesis|report_context|report_summary|page_update)[a-z_]*\"" apps/mcp/src/server.ts
P02	48	grep -rnE "pattern: \"/api/(reports/s|backfill/metadata|agent-review|outstanding-cleanup|knowledge/candidate|session-decisions|knowledge-pages/update|import)" apps/server/src/routes --include=*.ts
P03	5	grep -nE "command === \"(export|import|restore|redact|repair-instants)\"\) \{" apps/server/src/cli-core.ts
```
