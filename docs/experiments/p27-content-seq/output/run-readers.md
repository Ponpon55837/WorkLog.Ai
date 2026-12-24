# run-readers.mjs

## 名字出現在 SQL 位置的檔案（FROM、JOIN、INTO、UPDATE、throughIndex、byIdList）

### sessions：54 檔 254 行

| 檔案 | 行數 |
| --- | --- |
| packages/storage/src/activity-repository.ts | 1 |
| packages/storage/src/agent-review-service.ts | 2 |
| packages/storage/src/attention-service.ts | 4 |
| packages/storage/src/baseline-reattribution.ts | 1 |
| packages/storage/src/context-recall-service.ts | 2 |
| packages/storage/src/database-maintenance.ts | 2 |
| packages/storage/src/database-redaction.ts | 5 |
| packages/storage/src/database-schema.ts | 21 |
| packages/storage/src/diagram-service.ts | 1 |
| packages/storage/src/file-history-service.ts | 2 |
| packages/storage/src/graph-builder.ts | 4 |
| packages/storage/src/graph-path-search.ts | 5 |
| packages/storage/src/hotspot-repository.ts | 3 |
| packages/storage/src/knowledge-breadth.ts | 1 |
| packages/storage/src/knowledge-candidate-backlog.ts | 1 |
| packages/storage/src/knowledge-candidates.ts | 3 |
| packages/storage/src/knowledge-own-session.ts | 1 |
| packages/storage/src/knowledge-page-export.ts | 2 |
| packages/storage/src/knowledge-page-import.ts | 1 |
| packages/storage/src/knowledge-page-progress.ts | 3 |
| packages/storage/src/knowledge-page-service.ts | 17 |
| packages/storage/src/knowledge-review-hint.ts | 1 |
| packages/storage/src/knowledge-service.ts | 4 |
| packages/storage/src/metadata-backfill-preview.ts | 1 |
| packages/storage/src/metadata-backfill-service.ts | 4 |
| packages/storage/src/outstanding-cleanup-service.ts | 5 |
| packages/storage/src/outstanding-item-service.ts | 11 |
| packages/storage/src/project-data-decision-sets.ts | 1 |
| packages/storage/src/project-data-export.ts | 1 |
| packages/storage/src/project-data-item-sets.ts | 1 |
| packages/storage/src/project-data-transfer.ts | 2 |
| packages/storage/src/project-deletion-service.ts | 2 |
| packages/storage/src/query/graph-files.ts | 1 |
| packages/storage/src/query/link-candidates.ts | 8 |
| packages/storage/src/query/loose-index-scan.ts | 1 |
| packages/storage/src/query/pending-decisions.ts | 1 |
| packages/storage/src/query/read-budget.ts | 4 |
| packages/storage/src/query/single-candidate.ts | 4 |
| packages/storage/src/related-work-service.ts | 4 |
| packages/storage/src/report-presentation-service.ts | 1 |
| packages/storage/src/report-service.ts | 2 |
| packages/storage/src/report-synthesis-service.ts | 1 |
| packages/storage/src/schema-migrations.ts | 42 |
| packages/storage/src/search-repository.ts | 4 |
| packages/storage/src/session-agent-read-service.ts | 2 |
| packages/storage/src/session-decision-service.ts | 3 |
| packages/storage/src/session-deletion-service.ts | 2 |
| packages/storage/src/session-receipt.ts | 2 |
| packages/storage/src/session-record-service.ts | 33 |
| packages/storage/src/session-repository.ts | 13 |
| packages/storage/src/session-text-writes.ts | 1 |
| packages/storage/src/store.ts | 6 |
| packages/storage/src/timeline-repository.ts | 3 |
| packages/storage/src/unreported-knowledge.ts | 1 |

整列讀（SELECT *）：0 處

### report_synthesis_requests：8 檔 44 行

| 檔案 | 行數 |
| --- | --- |
| packages/storage/src/attention-service.ts | 2 |
| packages/storage/src/database-schema.ts | 10 |
| packages/storage/src/project-data-transfer.ts | 1 |
| packages/storage/src/project-deletion-service.ts | 1 |
| packages/storage/src/report-synthesis-request-repository.ts | 2 |
| packages/storage/src/report-synthesis-service.ts | 18 |
| packages/storage/src/request-lists.ts | 2 |
| packages/storage/src/schema-migrations.ts | 8 |

整列讀（SELECT *）：10 處
- packages/storage/src/attention-service.ts:390: : `SELECT ${columns} FROM (SELECT r.*, ROW_NUMBER() OVER (PARTITION BY scope_type, project_id ORDER BY 
- packages/storage/src/report-synthesis-service.ts:437: `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
- packages/storage/src/report-synthesis-service.ts:447: `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
- packages/storage/src/report-synthesis-service.ts:535: `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
- packages/storage/src/report-synthesis-service.ts:796: `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
- packages/storage/src/report-synthesis-service.ts:838: `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
- packages/storage/src/report-synthesis-service.ts:932: `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
- packages/storage/src/report-synthesis-service.ts:977: `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
- packages/storage/src/report-synthesis-service.ts:1002: `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
- packages/storage/src/report-synthesis-service.ts:1170: `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name

## 會不會流出去

ok   讀取點真的寫進了請求：16
ok   匯出檔：沒有新欄位的名字：6581 字元
ok   記錄清單（API）：沒有新欄位的名字：1468 字元
ok   記錄內容（API）：沒有新欄位的名字：1595 字元
ok   記錄清單（MCP）：沒有新欄位的名字：1445 字元
ok   記錄內容（MCP）：沒有新欄位的名字：1652 字元
ok   報告請求（API）：沒有新欄位的名字：615 字元
ok   報告內容（MCP）：沒有新欄位的名字：5351 字元
ok   知識頁（MCP）：沒有新欄位的名字：1076 字元
ok   注意清單：沒有新欄位的名字：2601 字元
ok   錯版變紅「把整列直接回傳」
ok   匯出欄位清單沒有新欄位

全部符合（Node v26.15.1，linux x64，1.0 秒）
