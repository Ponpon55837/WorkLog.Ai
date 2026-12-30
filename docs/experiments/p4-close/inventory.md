# 盤點：寫入語句、觸發器與遷移

由程式從原始碼產生，不要手改。重跑：`pnpm build && node docs/experiments/p4-close/inventory.mjs`；加 `--check` 只比對。

## #735 會寫入匯出資料的語句

從 `packages/storage/src` 的每一句 SQL 找出寫入匯出資料表的 180 句。單一值的上限是 2,000,000 字元；REST 與 MCP 的一次請求整包最多 1,500,000 位元組，所以只存一次請求內容的寫入不會超過，會超過的只有「接著舊內容變長」和「伺服器自己組成」的值。

| 結論           | 句數 | 會不會超過，為什麼                                                                             |
| -------------- | ---- | ---------------------------------------------------------------------------------------------- |
| 已知、之後處理 | 1    | **會超過**：值隨紀錄筆數變長，沒有上限。                                                       |
| 寫入時檢查     | 15   | 同一交易內量整列，超過就拒絕，什麼都不寫。這些是會接著舊內容變長，或由伺服器組成長清單的寫入。 |
| 一次請求的內容 | 55   | 存的是一次請求帶來的值，或下表寫明上限的伺服器內容。                                           |
| 固定內容       | 3    | 只寫固定句子或時間，或只把已存的值縮短。                                                       |
| 匯入           | 6    | 值來自檔案，檔案的每一列在寫入前已用同一組上限檢查。                                           |
| 升級與維護     | 12   | 只改寫已存的值，不接受新內容；升級前就過大的值，匯出時會列出。                                 |
| 衍生資料       | 6    | 可重建，不匯出。                                                                               |
| 沒有長文字     | 82   | 只寫編號、時間、數字、狀態或固定內容。                                                         |

### 已知、之後處理

- `knowledge-feedback.ts#insertPersonsReport:6fc32eb71f`：新增 `knowledge_feedback` 的 `seen_json`；由 `updateKnowledge` 呼叫。`seen_json` — 沒有上限：使用者確認時，存下所有反駁這條 Knowledge 的 Session 編號；約 51,282 筆才會超過 2,000,000 字元，之後整個專案匯不出去。不擋 1.8.0，另有一張卡改成固定大小的存法

### 寫入時檢查

- `database-redaction.ts#hideSessionCopies.hide:a4545848df`：更新 `${table}` 的 `(any)`；檢查於 `hideSessionCopies`
- `database-redaction.ts#applyToDatabase:db71885805`：更新 `${table}` 的 `(any)`；檢查於 `applyToDatabase`
- `database-redaction.ts#applyToDatabase:f26c11bc05`：更新 `${table}` 的 `(any)`；檢查於 `applyToDatabase`
- `database-redaction.ts#applyToDatabase:f5f522dfb8`：更新 `sessions` 的 `work_summary_json`；檢查於 `applyToDatabase`
- `report-synthesis-service.ts#ReportSynthesisService.insertRequest:452de7eea1`：新增 `report_synthesis_requests` 的 `idempotency_key`、`range_from`、`range_to`、`time_zone`、`calendar_json`、`calendar_key`、`source_session_ids_json`；檢查於 `ReportSynthesisService.insertRequest`
- `report-synthesis-service.ts#ReportSynthesisService.publishVersion:624cb89607`：新增 `report_summaries` 的 `range_from`、`range_to`、`title`、`executive_summary`、`themes_json`、`highlights_json`、`verification_json`、`comparison_json`、`risks_json`、`decisions_json`、`next_steps_json`、`source_session_ids_json`、`generated_by_agent`、`generated_by_model`、`prompt_version`、`calendar_key`；檢查於 `ReportSynthesisService.publishVersion`
- `server-facts.ts#insertEvent:dd626a7a27`：新增 `work_events` 的 `summary`、`details_json`；檢查於 `insertEvent`
- `session-record-service.ts#writeStoredGit:17df9275e6`：更新 `sessions` 的 `commit_sha`、`git_branch`；檢查於 `AgentStore.finalizeSession`、`SessionRecordService.saveSessionEdits`、`SessionRecordService.updateSessionMetadata`、`SessionRecordService.updateSessionVerification`
- `session-record-service.ts#SessionRecordService.applyVerification:ff6768ed3a`：更新 `sessions` 的 `verification_json`；檢查於 `SessionRecordService.saveSessionEdits`、`SessionRecordService.updateSessionMetadata`、`SessionRecordService.updateSessionVerification`
- `session-record-service.ts#SessionRecordService.updateSessionMetadata:7243de1c03`：更新 `sessions` 的 `changed_files_json`、`changed_files_provenance_json`、`changed_file_changes_json`；檢查於 `SessionRecordService.updateSessionMetadata`
- `session-record-service.ts#SessionRecordService.applySummary:ad6cdec6a1`：更新 `sessions` 的 `summary`；檢查於 `SessionRecordService.saveSessionEdits`、`SessionRecordService.updateSessionSummary`
- `session-record-service.ts#SessionRecordService.applyTitle:aefe4def64`：更新 `sessions` 的 `title`；檢查於 `SessionRecordService.saveSessionEdits`、`SessionRecordService.updateSessionTitle`
- `session-record-service.ts#SessionRecordService.applyWorkSummary:4f47f6999d`：更新 `sessions` 的 `work_summary_json`；檢查於 `SessionRecordService.saveSessionEdits`、`SessionRecordService.updateSessionWorkSummary`
- `store.ts#AgentStore.finalizeSession:a7900620e0`：更新 `sessions` 的 `title`、`summary`、`work_summary_json`、`commit_sha`、`git_branch`、`changed_files_json`、`changed_files_provenance_json`、`changed_file_changes_json`、`verification_json`、`agent_client`、`agent_model`；檢查於 `AgentStore.finalizeSession`
- `store.ts#AgentStore.finalizeSession:27d599d290`：新增 `sessions` 的 `idempotency_key`、`title`、`summary`、`work_summary_json`、`status`、`execution_status`、`commit_sha`、`git_branch`、`changed_files_json`、`changed_files_provenance_json`、`changed_file_changes_json`、`verification_json`、`agent_client`、`agent_model`；檢查於 `AgentStore.finalizeSession`

### 一次請求的內容

- `agent-review-service.ts#AgentReviewService.open:44510bb6bf`：新增 `agent_review_requests` 的 `idempotency_key`；由 `createAgentReviewRequest`、`requestAgentReview` 呼叫
- `agent-review-service.ts#AgentReviewService.apply:e4bd63fc50`：更新 `agent_review_request_items` 的 `reason`；由 `submitAgentReviewVerdicts` 呼叫
- `agent-review-service.ts#AgentReviewService.apply:234215b10c`：新增 `agent_review_submissions` 的 `idempotency_key`、`results_json`；由 `submitAgentReviewVerdicts` 呼叫。`results_json` — 請求中每個判定一筆短結果
- `agent-review-service.ts#AgentReviewService.close:b3fb5298b1`：更新 `agent_review_requests` 的 `failure_reason`、`completion_pages_json`；由 `submitAgentReviewVerdicts`、`開啟資料庫` 呼叫。`failure_reason` — 固定句子；`completion_pages_json` — 最多 12 頁（MAX_COMPLETION_PAGES）的標題
- `agent-review-service.ts#AgentReviewService.decide:b04bd3f0bb`：更新 `session_decisions` 的 `review_reason`；由 `submitAgentReviewVerdicts` 呼叫。`review_reason` — 一個判定的理由
- `agent-review-service.ts#AgentReviewService.decide:4d2d944277`：更新 `knowledge_candidates` 的 `review_reason`；由 `submitAgentReviewVerdicts` 呼叫。`review_reason` — 一個判定的理由
- `agent-verdicts.ts#recordDirectVerdict:c30f924dbe`：新增 `agent_review_requests` 的 `idempotency_key`、`completion_pages_json`；由 `recordKnowledge`、`updateKnowledge`、`開啟資料庫` 呼叫。`completion_pages_json` — 最多 12 頁（MAX_COMPLETION_PAGES）的標題
- `agent-verdicts.ts#recordDirectVerdict:06292f5fed`：新增 `agent_review_request_items` 的 `reason`；由 `recordKnowledge`、`updateKnowledge`、`開啟資料庫` 呼叫
- `backup.ts#moveProjectRoots:70d504f18f`：更新 `projects` 的 `root_path`；由 `restoreDatabase` 呼叫
- `backup.ts#moveHandoffPaths:bd97c63d4d`：更新 `raw_snapshots` 的 `source_path`；由 `restoreDatabase` 呼叫。`source_path` — 一個路徑
- `diagram-service.ts#DiagramService.replaceWithFinalize:8cf75635a9`：更新 `session_diagrams` 的 `title`、`source`；由 `finalizeSession` 呼叫。`source` — 請求中的一張圖
- `diagram-service.ts#DiagramService.setVoid:b5da21d6d5`：更新 `session_diagrams` 的 `void_reason`；由 `setDiagramVoid` 呼叫。`void_reason` — 一次請求的理由
- `diagram-service.ts#DiagramService.insertDiagram:537070504a`：新增 `session_diagrams` 的 `idempotency_key`、`title`、`source`；由 `attachDiagram`、`finalizeSession` 呼叫。`source` — 請求中的一張圖
- `knowledge-candidates.ts#KnowledgeCandidateService.submit:f3ee996c34`：新增 `knowledge_candidates` 的 `title`、`body`、`tags_json`、`references_json`、`applies_to_json`、`rationale`、`overlaps_json`；由 `submitKnowledgeCandidates` 呼叫。`overlaps_json` — 編號與分數，筆數由 storedKnowledgeCandidateOverlapsSchema 限制
- `knowledge-candidates.ts#KnowledgeCandidateService.createRequest:d4679e976f`：新增 `knowledge_candidate_requests` 的 `source_session_ids_json`；由 `requestKnowledgeCandidates`、`submitKnowledgeCandidates` 呼叫。`source_session_ids_json` — 最多 10 個編號（MAX_SOURCE_SESSIONS）
- `knowledge-page-requests.ts#settleRequests:ec0bf09625`：更新 `knowledge_page_update_requests` 的 `answered_by`；由 `KnowledgePageService.writeVersion`、`answerKnowledgePageRequests`、`markKnowledgePageChecked` 呼叫。`answered_by` — 一個編號
- `knowledge-page-service.ts#KnowledgePageService.requestUpdate.write:122440f60a`：更新 `knowledge_pages` 的 `title`、`question`；由 `requestKnowledgePageUpdate` 呼叫
- `knowledge-page-service.ts#KnowledgePageService.requestUpdate.write:666460f850`：新增 `knowledge_pages` 的 `slug`、`title`、`question`；由 `requestKnowledgePageUpdate` 呼叫
- `knowledge-page-service.ts#KnowledgePageService.applySectionUpdate:d01bba23a3`：更新 `knowledge_pages` 的 `sections_json`；由 `saveKnowledgePage` 呼叫。`sections_json` — 保留的段落加上這次送來的段落，一起由 pageLimitExceeded 檢查：12 段、8,000 字元
- `knowledge-page-service.ts#KnowledgePageService.insertVersion:13b4f187c9`：新增 `knowledge_page_versions` 的 `title`、`question`、`sections_json`、`idempotency_key`；由 `KnowledgePageService.writeVersion`、`saveKnowledgePage` 呼叫。`sections_json` — 頁面段落的副本，同一個上限
- `knowledge-page-service.ts#KnowledgePageService.writeVersion:1334842127`：更新 `knowledge_pages` 的 `title`、`sections_json`；由 `KnowledgePageService.writeVersion` 呼叫。`sections_json` — 保留的段落加上這次送來的段落，一起由 pageLimitExceeded 檢查：12 段、8,000 字元
- `knowledge-service.ts#archiveKnowledge:24f011d39e`：更新 `knowledge` 的 `convention_withdrawal_json`；由 `importProjectData`、`recordKnowledge`、`updateKnowledge`、`開啟資料庫` 呼叫。`convention_withdrawal_json` — 一個時間、一個操作者、一個理由
- `knowledge-service.ts#insertKnowledgeAuditRow:d9bc2aa330`：新增 `knowledge_audit` 的 `before_json`、`after_json`、`changed_fields_json`；由 `finalizeSession`、`importProjectData`、`keepKnowledgeFork`、`recordKnowledge`、`setKnowledgeConvention`、`setSessionVoid`、`updateKnowledge`、`updateSessionMetadata`、`開啟資料庫` 呼叫。`before_json` — 放不下的副本由 keptCopy 縮短；`after_json` — 放不下的副本由 keptCopy 縮短；`changed_fields_json` — 欄位名稱
- `knowledge-service.ts#writeConventionMark:1202cd75c4`：更新 `knowledge` 的 `convention_withdrawal_json`；由 `finalizeSession`、`importProjectData`、`setSessionVoid`、`updateSessionMetadata`、`開啟資料庫` 呼叫。`convention_withdrawal_json` — 一個時間、一個操作者、一個理由
- `knowledge-service.ts#KnowledgeService.insertKnowledge:0eea1b18ed`：新增 `knowledge` 的 `idempotency_key`、`title`、`body`、`tags_json`、`references_json`、`applies_to_json`；由 `recordKnowledge`、`開啟資料庫` 呼叫
- `knowledge-service.ts#KnowledgeService.storeEdited:a76b50d487`：更新 `knowledge` 的 `title`、`body`、`tags_json`、`references_json`、`applies_to_json`、`convention_withdrawal_json`；由 `updateKnowledge` 呼叫。`convention_withdrawal_json` — 一個時間、一個操作者、一個理由
- `knowledge-service.ts#KnowledgeService.setKnowledgeConvention.write:230d4632aa`：更新 `knowledge` 的 `convention_withdrawal_json`；由 `setKnowledgeConvention` 呼叫。`convention_withdrawal_json` — 一個時間、一個操作者、一個理由
- `metadata-backfill-service.ts#MetadataBackfillService.createRequestFor:1c263470a5`：新增 `metadata_backfill_requests` 的 `idempotency_key`、`source_session_ids_json`；由 `createMetadataBackfillRequest`、`requestMetadataBackfill` 呼叫。`source_session_ids_json` — 最多 500 個編號（一次預覽）
- `metadata-backfill-service.ts#MetadataBackfillService.cancelMetadataBackfillRequest:9684914366`：更新 `metadata_backfill_requests` 的 `failure_reason`；由 `cancelMetadataBackfillRequest` 呼叫。`failure_reason` — 固定句子
- `outstanding-cleanup-service.ts#OutstandingCleanupService.openRequest:6a6c3de797`：新增 `outstanding_cleanup_requests` 的 `idempotency_key`；由 `createOutstandingCleanupRequest`、`requestOutstandingCleanup` 呼叫
- `outstanding-cleanup-service.ts#OutstandingCleanupService.openRequest:5d58d1d8e2`：新增 `outstanding_cleanup_request_items` 的 `text`；由 `createOutstandingCleanupRequest`、`requestOutstandingCleanup` 呼叫。`text` — 一個待處理事項的副本
- `outstanding-cleanup-service.ts#OutstandingCleanupService.submit:475508477d`：新增 `outstanding_cleanup_submissions` 的 `idempotency_key`；由 `submitOutstandingCleanupProposals` 呼叫
- `outstanding-cleanup-service.ts#OutstandingCleanupService.submit:fc3e1e129b`：新增 `outstanding_cleanup_proposals` 的 `reason`；由 `submitOutstandingCleanupProposals` 呼叫
- `outstanding-item-service.ts#OutstandingItemService.syncForSessionInTransaction:49ef8f86a8`：新增 `outstanding_items` 的 `text`；由 `finalizeSession`、`開啟資料庫` 呼叫。`text` — 請求的工作摘要中的一項
- `project-location-service.ts#ProjectLocationService.updateLocation:bd97c63d4d`：更新 `raw_snapshots` 的 `source_path`；由 `updateProjectLocation` 呼叫。`source_path` — 一個路徑
- `project-repository.ts#ProjectRepository.updateRootPath:97ef6da4a3`：更新 `projects` 的 `root_path`；由 `updateProjectLocation` 呼叫
- `project-repository.ts#ProjectRepository.insertIfMissing:677f05730e`：新增 `projects` 的 `name`、`root_path`；由 `addProject` 呼叫
- `project-repository.ts#ProjectRepository.applyUpdate:234c360e15`：更新 `projects` 的 `name`、`repository_url`；由 `updateProject` 呼叫
- `report-presentation-service.ts#ReportPresentationService.update:1b51d302a2`：新增 `report_presentations` 的 `state_json`、`actor`；由 `updateReportPresentation` 呼叫。`state_json` — 一次請求的狀態，遮蔽後存；`actor` — 固定字詞
- `report-synthesis-service.ts#ReportSynthesisService.retryReportSynthesisRequest:2af7fee92f`：更新 `report_synthesis_requests` 的 `failure_reason`；由 `retryReportSynthesisRequest` 呼叫。`failure_reason` — 固定句子
- `report-synthesis-service.ts#ReportSynthesisService.cancelReportSynthesisRequest:80e7655def`：更新 `report_synthesis_requests` 的 `failure_reason`；由 `cancelReportSynthesisRequest` 呼叫。`failure_reason` — 固定句子
- `report-synthesis-service.ts#ReportSynthesisService.publishVersion:d7029963ed`：新增 `report_summary_replacements` 的 `range_from`、`range_to`、`calendar_key`；由 `saveReportSummary` 呼叫。`range_from` — 一個日期；`range_to` — 一個日期；`calendar_key` — 一個鍵
- `session-decision-service.ts#replaceSessionDecisions:9f350d53d1`：更新 `session_decisions` 的 `text`；由 `finalizeSession`、`saveSessionEdits`、`updateSessionWorkSummary` 呼叫。`text` — 請求的工作摘要中的一項決定
- `session-decision-service.ts#replaceSessionDecisions:d155f64cc9`：新增 `session_decisions` 的 `text`；由 `finalizeSession`、`saveSessionEdits`、`updateSessionWorkSummary` 呼叫。`text` — 請求的工作摘要中的一項決定
- `session-decision-service.ts#alignSessionDecisionTexts:121c259daa`：更新 `session_decisions` 的 `text`；由 `saveSessionEdits`、`updateSessionWorkSummary` 呼叫。`text` — 請求的工作摘要中的一項決定
- `session-record-service.ts#SessionRecordService.insertVerificationUpdate:4032cf0f2e`：新增 `session_verification_updates` 的 `previous_json`、`resulting_json`；由 `finalizeSession`、`saveSessionEdits`、`updateSessionMetadata`、`updateSessionVerification` 呼叫。`previous_json` — Session 自己欄位的副本，同一次寫入已檢查該欄位；`resulting_json` — Session 自己欄位的副本，同一次寫入已檢查該欄位
- `session-record-service.ts#SessionRecordService.updateSessionSummary:610d94e4dc`：新增 `session_summary_updates` 的 `idempotency_key`、`summary`、`previous_summary`、`resulting_summary`；由 `updateSessionSummary` 呼叫。`previous_summary` — Session 自己欄位的副本，同一次寫入已檢查該欄位；`resulting_summary` — Session 自己欄位的副本，同一次寫入已檢查該欄位
- `session-record-service.ts#SessionRecordService.updateSessionWorkSummary:b8b43da430`：新增 `session_work_summary_updates` 的 `idempotency_key`、`work_summary_json`、`previous_work_summary_json`、`resulting_work_summary_json`；由 `updateSessionWorkSummary` 呼叫。`previous_work_summary_json` — Session 自己欄位的副本，同一次寫入已檢查該欄位；`resulting_work_summary_json` — Session 自己欄位的副本，同一次寫入已檢查該欄位
- `session-record-service.ts#SessionRecordService.saveSessionEdits:30faaa9b4f`：新增 `session_summary_updates` 的 `idempotency_key`、`summary`、`previous_summary`、`resulting_summary`；由 `saveSessionEdits` 呼叫。`previous_summary` — Session 自己欄位的副本，同一次寫入已檢查該欄位；`resulting_summary` — Session 自己欄位的副本，同一次寫入已檢查該欄位
- `session-record-service.ts#SessionRecordService.setSessionVoid:b0d835469a`：更新 `sessions` 的 `void_reason`；由 `setSessionVoid` 呼叫。`void_reason` — 一次請求的理由；已超過上限的 Session 仍可作廢再刪除
- `session-record-service.ts#SessionRecordService.setEvidenceVoid:315186d2cd`：更新 `evidence` 的 `void_reason`；由 `setEvidenceVoid` 呼叫。`void_reason` — 一次請求的理由
- `session-record-service.ts#SessionRecordService.correctVoidedEvidence:9fc49a3f13`：更新 `evidence` 的 `summary`；由 `attachEvidence` 呼叫
- `session-record-service.ts#SessionRecordService.insertVoidAudit:02ba1b59a9`：新增 `void_audit` 的 `reason`；由 `attachEvidence`、`setEvidenceVoid`、`setSessionVoid` 呼叫
- `store.ts#AgentStore.attachEvidence:3d29bcc73f`：新增 `evidence` 的 `kind`、`reference`、`summary`；由 `attachEvidence` 呼叫
- `store.ts#AgentStore.finalizeSession:236672eb74`：新增 `raw_snapshots` 的 `kind`、`source_path`、`content`；由 `finalizeSession` 呼叫。`kind` — 固定字詞；`source_path` — 一個路徑

### 固定內容

- `knowledge-feedback.ts#forgetSeenSession:f2b1ec03a3`：更新 `knowledge_feedback` 的 `seen_json`；由 `deleteSession` 呼叫。只拿掉一個編號，不會變長
- `stalled-requests.ts#failStalledRequests:672d579bba`：更新 `${table}` 的 `(any)`；由 `applyMetadataBackfill`、`cancelMetadataBackfillRequest`、`cancelReportSynthesisRequest`、`createAgentReviewRequest`、`createMetadataBackfillRequest`、`createReportSynthesisRequest`、`getAgentReviewContext`、`getKnowledgeCandidateContext`、`getMetadataBackfillContext`、`getMetadataBackfillContextForAgent`、`getReportSynthesisContext`、`getReportSynthesisRequest`、`getReportSynthesisState`、`listAgentReviewRequests`、`listKnowledgeCandidates`、`listMetadataBackfillRequests`、`listMetadataBackfillRequestsByCursor`、`listReportSynthesisRequests`、`listReportSynthesisRequestsByCursor`、`requestAgentReview`、`requestKnowledgeCandidates`、`requestMetadataBackfill`、`requestReportSynthesis`、`retryReportSynthesisRequest`、`saveReportSummary`、`submitAgentReviewVerdicts`、`開啟資料庫` 呼叫。failure_reason 的固定句子
- `stalled-requests.ts#markActive:d3517c83c9`：更新 `${table}` 的 `(any)`；由 `applyMetadataBackfill`、`getAgentReviewContext`、`getKnowledgeCandidateContext`、`getMetadataBackfillContext`、`getMetadataBackfillContextForAgent`、`getReportSynthesisContext`、`submitAgentReviewVerdicts` 呼叫。一個時間

### 匯入

- `deletion-record.ts#returnReferences:01bda3fe30`：更新 `${table}`
- `project-data-overwritten.ts#hideInTitleHistory:cab231580d`：更新 `work_events`
- `project-data-transfer.ts#insertStatement:429fa7ae44`：新增 `${table}`
- `project-data-transfer.ts#updateStatement:558f0ef058`：更新 `${table}`
- `request-merge.ts#applyRequestEffects:558f0ef058`：更新 `${table}`
- `server-facts.ts#insertServerFacts:101591b03f`：新增 `work_events`

### 升級與維護

- `database-initialization.ts#migrateLegacySchema:1b7d811161`：新增 `metadata_backfill_requests`
- `database-initialization.ts#canonicalizeProjectRoots:70d504f18f`：更新 `projects`
- `missing-parents.ts#addMissingProjects:d8f3a7ca85`：新增 `projects`
- `request-status-migration.ts#probeStatus:112fee3dc4`：新增 `projects`
- `request-status-migration.ts#probeStatus:429fa7ae44`：新增 `${table}`
- `schema-migrations.ts#addMissingListRows:49ef8f86a8`：新增 `outstanding_items`
- `schema-migrations.ts#after:88dcca9b7d`：更新 `report_synthesis_requests`
- `schema-migrations.ts#before:5a6678bcc9`：更新 `report_synthesis_requests`
- `schema-migrations.ts#after:d52fdd7b0c`：新增 `report_summary_replacements`
- `schema-migrations.ts#addressImportedSessions:c049981121`：更新 `sessions`
- `schema-migrations.ts#deriveKnowledgeAnswers:f429bcb0f5`：更新 `knowledge`
- `stored-times.ts#respellStoredTimes.update:4c1a3b35f2`：更新 `${quoteIdentifier}`

### 衍生資料

- `projector/projector.ts#replaceRows:2a4eb3a607`：更新 `(derived tables)`
- `projector/projector.ts#replaceRows:429fa7ae44`：新增 `(derived tables)`
- `query/page-anchors.ts#withPageAnchors:236608c652`：新增 `(derived tables)`
- `sqlite-fts.ts#emptyDerivedTables:7e010ae11c`：新增 `(derived tables)`
- `sqlite-fts.ts#withoutAutomerge:3477c5e0ac`：新增 `(derived tables)`
- `sqlite-fts.ts#mergeFtsStep:4001ab8320`：新增 `(derived tables)`

### 沒有長文字

- `agent-review-service.ts#AgentReviewService.context.claim:20280e4e09`：更新 `agent_review_requests`
- `agent-review-service.ts#AgentReviewService.cancel:5d16a79fab`：更新 `agent_review_requests`
- `agent-review-service.ts#AgentReviewService.overturn:7754a35383`：更新 `agent_review_request_items`
- `agent-review-service.ts#AgentReviewService.undoItemVerdict:ef4381558e`：更新 `session_decisions`
- `agent-review-service.ts#AgentReviewService.undoItemVerdict:1d6f0f0002`：更新 `knowledge_candidates`
- `agent-review-service.ts#AgentReviewService.open:67fa19765a`：新增 `agent_review_request_items`
- `attention-service.ts#AttentionService.updatePreference:ea15095d5f`：新增 `attention_preferences`
- `database-redaction.ts#applyToDatabase:4bd79ed6e7`：更新 `sessions`
- `knowledge-candidates.ts#KnowledgeCandidateService.submit:459b05110d`：更新 `knowledge_candidate_requests`
- `knowledge-candidates.ts#KnowledgeCandidateService.cancel:11b9d4fc10`：更新 `knowledge_candidate_requests`
- `knowledge-candidates.ts#KnowledgeCandidateService.decideInTransaction:d571a606b0`：更新 `knowledge_candidates`
- `knowledge-candidates.ts#KnowledgeCandidateService.decideInTransaction:3b15e84909`：更新 `knowledge_candidates`
- `knowledge-candidates.ts#KnowledgeCandidateService.claim:3a5f29e8f1`：更新 `knowledge_candidate_requests`
- `knowledge-feedback.ts#recordSessionReport:b09086f9c1`：更新 `knowledge_feedback`
- `knowledge-feedback.ts#recordSessionReport:f2267633d1`：新增 `knowledge_feedback`
- `knowledge-feedback.ts#convertStoredReports:08226bad2b`：更新 `knowledge_feedback`
- `knowledge-feedback.ts#convertStoredReports:f2267633d1`：新增 `knowledge_feedback`
- `knowledge-page-import.ts#PageImport.settle:fc429459db`：更新 `knowledge_pages`
- `knowledge-page-import.ts#PageImport.settle:07af263e5b`：更新 `knowledge_pages`
- `knowledge-page-import.ts#PageImport.land:b037aadb49`：更新 `knowledge_pages`
- `knowledge-page-progress.ts#shrinkReviewBases:ea4b8a0e00`：更新 `knowledge_pages`
- `knowledge-page-requests.ts#insertRequest:d304c3b5bd`：新增 `knowledge_page_update_requests`
- `knowledge-page-service.ts#KnowledgePageService.writeProgress:e3b7786086`：更新 `knowledge_pages`
- `knowledge-page-source-landing.ts#landSourceMarks:b037aadb49`：更新 `knowledge_pages`
- `knowledge-page-source-marks.ts#dropMarkedSource:b037aadb49`：更新 `knowledge_pages`
- `knowledge-service.ts#KnowledgeService.insertKnowledge:325e840d85`：更新 `projects`
- `knowledge-service.ts#KnowledgeService.updateKnowledge.write:325e840d85`：更新 `projects`
- `knowledge-service.ts#KnowledgeService.withdrawConfirmation:b09086f9c1`：更新 `knowledge_feedback`
- `knowledge-service.ts#KnowledgeService.withdrawConfirmation:325e840d85`：更新 `projects`
- `metadata-backfill-service.ts#MetadataBackfillService.startRequest:661cf55fe7`：更新 `metadata_backfill_requests`
- `metadata-backfill-service.ts#MetadataBackfillService.completeFilled:a54f2b3a13`：更新 `metadata_backfill_requests`
- `outstanding-cleanup-service.ts#OutstandingCleanupService.submit:c6e6afc4d4`：新增 `outstanding_cleanup_proposal_evidence`
- `outstanding-cleanup-service.ts#OutstandingCleanupService.submit:2fe2f13878`：更新 `outstanding_items`
- `outstanding-cleanup-service.ts#OutstandingCleanupService.submit:2b8f399bde`：新增 `outstanding_item_events`
- `outstanding-cleanup-service.ts#OutstandingCleanupService.submit:7b0c3944a5`：更新 `outstanding_cleanup_request_items`
- `outstanding-cleanup-service.ts#OutstandingCleanupService.cancel:944658886e`：更新 `outstanding_cleanup_requests`
- `outstanding-cleanup-service.ts#OutstandingCleanupService.settle:44ac1053d2`：更新 `outstanding_cleanup_requests`
- `outstanding-item-service.ts#appendEvent:077442f04f`：新增 `outstanding_item_events`
- `outstanding-item-service.ts#OutstandingItemService.batchUpdateStatus:efdcee04e1`：更新 `outstanding_items`
- `outstanding-item-service.ts#OutstandingItemService.updateStatus:efdcee04e1`：更新 `outstanding_items`
- `outstanding-item-service.ts#OutstandingItemService.syncForSessionInTransaction:b320f528a5`：更新 `outstanding_items`
- `outstanding-item-service.ts#OutstandingItemService.transitionPendingInTransaction:525c9ca939`：更新 `outstanding_items`
- `project-data-decision-sets.ts#applyDecisionSets:d9fc458ab1`：更新 `attention_preferences`
- `project-data-transfer.ts#applyPageVersionRenumbers:6264078817`：更新 `knowledge_page_versions`
- `project-data-transfer.ts#applyPageVersionRenumbers:8ce9b2bc25`：更新 `knowledge_page_versions`
- `project-data-transfer.ts#syncPageVersionCounters:395cdc440a`：更新 `knowledge_pages`
- `project-repository.ts#ProjectRepository.updateGrant:218afd83fb`：更新 `projects`
- `report-synthesis-service.ts#ReportSynthesisService.publishVersion:f5a8aa9014`：更新 `report_synthesis_requests`
- `report-synthesis-service.ts#ReportSynthesisService.claim:cb6f3848c3`：更新 `report_synthesis_requests`
- `schema-migrations.ts#addMissingListRows:b6cf7d5a94`：新增 `outstanding_item_events`
- `schema-migrations.ts#after:2e3d61cced`：更新 `knowledge`
- `schema-migrations.ts#after:411dcb5e0b`：更新 `sessions`
- `schema-migrations.ts#settleStoredLinks:fc8197708d`：更新 `session_links`
- `schema-migrations.ts#deriveKnowledgeAnswers:85edcc03dd`：更新 `knowledge`
- `session-content-time.ts#holdSessionContent:4d9c0532ee`：更新 `sessions`
- `session-decision-service.ts#replaceSessionDecisions:cbef08ea82`：更新 `session_decisions`
- `session-decision-service.ts#SessionDecisionService.review:52c8be99b4`：更新 `session_decisions`
- `session-deletion-service.ts#SessionDeletionService.removeSession:75d8bac7fd`：更新 `knowledge`
- `session-deletion-service.ts#SessionDeletionService.removeSession:50a739a06d`：更新 `knowledge_candidates`
- `session-deletion-service.ts#SessionDeletionService.removeSession:faee319a92`：更新 `knowledge_pages`
- `session-deletion-service.ts#SessionDeletionService.removeSession:325e840d85`：更新 `projects`
- `session-link-merge.ts#writeLink:ee9ff93afa`：新增 `session_links`
- `session-record-service.ts#SessionRecordService.applyVerification:325e840d85`：更新 `projects`
- `session-record-service.ts#SessionRecordService.touchSession:3c0380aa9b`：更新 `sessions`
- `session-record-service.ts#SessionRecordService.updateSessionMetadata:e356eac720`：更新 `sessions`
- `session-record-service.ts#SessionRecordService.updateSessionMetadata:cd4dd1f8ae`：更新 `sessions`
- `session-record-service.ts#SessionRecordService.updateSessionMetadata:325e840d85`：更新 `projects`
- `session-record-service.ts#SessionRecordService.applySummary:325e840d85`：更新 `projects`
- `session-record-service.ts#SessionRecordService.applyTitle:325e840d85`：更新 `projects`
- `session-record-service.ts#SessionRecordService.applyWorkSummary:325e840d85`：更新 `projects`
- `session-record-service.ts#SessionRecordService.pruneWorkSummaryUpdateHistory:2502dda5d0`：更新 `session_work_summary_updates`
- `session-record-service.ts#SessionRecordService.setSessionVoid:325e840d85`：更新 `projects`
- `session-record-service.ts#SessionRecordService.setEvidenceVoid:4bd79ed6e7`：更新 `sessions`
- `session-record-service.ts#SessionRecordService.setEvidenceVoid:325e840d85`：更新 `projects`
- `session-record-service.ts#SessionRecordService.correctVoidedEvidence:4bd79ed6e7`：更新 `sessions`
- `session-record-service.ts#SessionRecordService.correctVoidedEvidence:325e840d85`：更新 `projects`
- `store.ts#AgentStore.attachEvidence:4bd79ed6e7`：更新 `sessions`
- `store.ts#AgentStore.attachEvidence:325e840d85`：更新 `projects`
- `store.ts#AgentStore.finalizeSession:edde3ecb40`：更新 `projects`
- `store.ts#AgentStore.keepFirstWrite:9bf2098c6e`：更新 `sessions`
- `stored-time-hashes.ts#write:2a9c86d1c2`：更新 `outstanding_cleanup_request_items`
- `stored-time-hashes.ts#write:1be521618a`：更新 `agent_review_request_items`

## #736 每個 schema 版本的觸發器與遷移

94 個版本，最新是 94。每支遷移都在空資料庫上執行，由 SQLite 的 authorizer 回報寫了哪些表、由哪個觸發器寫；空資料庫走不到的語句，另外從原始碼讀出。

### 會寫入 `sessions` 的遷移

| 版本 | 依據                                   | 連帶啟動的觸發器 → 它寫的表                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6    | 執行時寫入（update）；原始碼有寫入語句 | `trg_search_sessions_update → search_dirty`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 10   | 執行時寫入（update）；原始碼有寫入語句 | `trg_search_sessions_update → search_dirty`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 42   | 執行時寫入（update）；原始碼有寫入語句 | `trg_data_revision_sessions_update → change_revisions`、`trg_related_work_update → related_work_dirty`、`trg_search_sessions_update → search_dirty`                                                                                                                                                                                                                                                                                                                                                                                                        |
| 55   | 執行時寫入（update）                   | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 67   | 原始碼有寫入語句                       | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 81   | 執行時寫入（update）；原始碼有寫入語句 | `trg_queue_knowledge_feedback_delete → change_revisions`、`trg_queue_knowledge_feedback_delete → record_changes`、`trg_queue_knowledge_feedback_update → change_revisions`、`trg_queue_knowledge_feedback_update → record_changes`、`trg_queue_knowledge_feedback_insert → change_revisions`、`trg_queue_knowledge_feedback_insert → knowledge_feedback`、`trg_queue_knowledge_feedback_insert → record_changes`、`trg_queue_knowledge_update → change_revisions`、`trg_queue_knowledge_update → knowledge`、`trg_queue_knowledge_update → record_changes` |
| 93   | 原始碼有寫入語句                       | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

另有 17 支遷移的原始碼含有「資料表名稱由程式帶入」的更新或刪除語句（多半是用來產生觸發器），在空資料庫上沒有寫到 `sessions`：53、54、57、59、64、65、68、71、72、73、76、77、84、85、86、91、94。其中 57 會把不是標準寫法的時間改寫成標準寫法，包括 `sessions` 的時間。

### 靠連鎖刪除的遷移

刪除或重建的資料表，當時有其他表用 `ON DELETE CASCADE` 指著它。

| 版本 | 刪除的表                    | 跟著刪除的表       |
| ---- | --------------------------- | ------------------ |
| 8    | `report_synthesis_requests` | `report_summaries` |

### 觸發器

- 版本 1：共 12 個，`sessions` 上 3 個
  - 新增 12：`trg_search_events_delete`、`trg_search_events_insert`、`trg_search_events_update`、`trg_search_knowledge_delete`、`trg_search_knowledge_insert`、`trg_search_knowledge_update`、`trg_search_sessions_delete`、`trg_search_sessions_insert`、`trg_search_sessions_update`、`trg_search_snapshots_delete`、`trg_search_snapshots_insert`、`trg_search_snapshots_update`
- 版本 22：共 14 個，`sessions` 上 3 個
  - 新增 2：`trg_outstanding_item_events_no_delete`、`trg_outstanding_item_events_no_update`
- 版本 23：共 15 個，`sessions` 上 3 個
  - 新增 1：`trg_outstanding_cleanup_event_scope`
- 版本 26：共 15 個，`sessions` 上 3 個
  - 改寫 1：`trg_outstanding_item_events_no_delete`
- 版本 28：共 18 個，`sessions` 上 5 個
  - 新增 3：`trg_related_work_insert`、`trg_related_work_project_update`、`trg_related_work_update`
- 版本 30：共 24 個，`sessions` 上 5 個
  - 新增 6：`attention_backfill_deleted`、`attention_cleanup_deleted`、`attention_decision_deleted`、`attention_knowledge_deleted`、`attention_page_deleted`、`attention_synthesis_deleted`
- 版本 31：共 120 個，`sessions` 上 8 個
  - 新增 96：`trg_agent_read_revision_delete`、`trg_agent_read_revision_insert`、`trg_agent_read_revision_update`、`trg_data_revision_attention_preferences_delete`、`trg_data_revision_attention_preferences_insert`、`trg_data_revision_attention_preferences_update`、`trg_data_revision_evidence_delete`、`trg_data_revision_evidence_insert`、`trg_data_revision_evidence_update`、`trg_data_revision_knowledge_audit_delete`、`trg_data_revision_knowledge_audit_insert`、`trg_data_revision_knowledge_audit_update`、`trg_data_revision_knowledge_candidate_requests_delete`、`trg_data_revision_knowledge_candidate_requests_insert`、`trg_data_revision_knowledge_candidate_requests_update`、`trg_data_revision_knowledge_candidates_delete`、`trg_data_revision_knowledge_candidates_insert`、`trg_data_revision_knowledge_candidates_update`、`trg_data_revision_knowledge_delete`、`trg_data_revision_knowledge_feedback_delete`、`trg_data_revision_knowledge_feedback_insert`、`trg_data_revision_knowledge_feedback_update`、`trg_data_revision_knowledge_insert`、`trg_data_revision_knowledge_page_versions_delete`、`trg_data_revision_knowledge_page_versions_insert`、`trg_data_revision_knowledge_page_versions_update`、`trg_data_revision_knowledge_pages_delete`、`trg_data_revision_knowledge_pages_insert`、`trg_data_revision_knowledge_pages_update`、`trg_data_revision_knowledge_update`、`trg_data_revision_metadata_backfill_requests_delete`、`trg_data_revision_metadata_backfill_requests_insert`、`trg_data_revision_metadata_backfill_requests_update`、`trg_data_revision_outstanding_cleanup_proposal_evidence_delete`、`trg_data_revision_outstanding_cleanup_proposal_evidence_insert`、`trg_data_revision_outstanding_cleanup_proposal_evidence_update`、`trg_data_revision_outstanding_cleanup_proposals_delete`、`trg_data_revision_outstanding_cleanup_proposals_insert`、`trg_data_revision_outstanding_cleanup_proposals_update`、`trg_data_revision_outstanding_cleanup_request_items_delete`、`trg_data_revision_outstanding_cleanup_request_items_insert`、`trg_data_revision_outstanding_cleanup_request_items_update`、`trg_data_revision_outstanding_cleanup_requests_delete`、`trg_data_revision_outstanding_cleanup_requests_insert`、`trg_data_revision_outstanding_cleanup_requests_update`、`trg_data_revision_outstanding_cleanup_submissions_delete`、`trg_data_revision_outstanding_cleanup_submissions_insert`、`trg_data_revision_outstanding_cleanup_submissions_update`、`trg_data_revision_outstanding_item_events_delete`、`trg_data_revision_outstanding_item_events_insert`、`trg_data_revision_outstanding_item_events_update`、`trg_data_revision_outstanding_items_delete`、`trg_data_revision_outstanding_items_insert`、`trg_data_revision_outstanding_items_update`、`trg_data_revision_projects_delete`、`trg_data_revision_projects_insert`、`trg_data_revision_projects_update`、`trg_data_revision_raw_snapshots_delete`、`trg_data_revision_raw_snapshots_insert`、`trg_data_revision_raw_snapshots_update`、`trg_data_revision_report_presentations_delete`、`trg_data_revision_report_presentations_insert`、`trg_data_revision_report_presentations_update`、`trg_data_revision_report_summaries_delete`、`trg_data_revision_report_summaries_insert`、`trg_data_revision_report_summaries_update`、`trg_data_revision_report_synthesis_requests_delete`、`trg_data_revision_report_synthesis_requests_insert`、`trg_data_revision_report_synthesis_requests_update`、`trg_data_revision_session_decisions_delete`、`trg_data_revision_session_decisions_insert`、`trg_data_revision_session_decisions_update`、`trg_data_revision_session_diagrams_delete`、`trg_data_revision_session_diagrams_insert`、`trg_data_revision_session_diagrams_update`、`trg_data_revision_session_links_delete`、`trg_data_revision_session_links_insert`、`trg_data_revision_session_links_update`、`trg_data_revision_session_summary_updates_delete`、`trg_data_revision_session_summary_updates_insert`、`trg_data_revision_session_summary_updates_update`、`trg_data_revision_session_verification_updates_delete`、`trg_data_revision_session_verification_updates_insert`、`trg_data_revision_session_verification_updates_update`、`trg_data_revision_session_work_summary_updates_delete`、`trg_data_revision_session_work_summary_updates_insert`、`trg_data_revision_session_work_summary_updates_update`、`trg_data_revision_sessions_delete`、`trg_data_revision_sessions_insert`、`trg_data_revision_sessions_update`、`trg_data_revision_void_audit_delete`、`trg_data_revision_void_audit_insert`、`trg_data_revision_void_audit_update`、`trg_data_revision_work_events_delete`、`trg_data_revision_work_events_insert`、`trg_data_revision_work_events_update`
- 版本 36：共 129 個，`sessions` 上 8 個
  - 新增 9：`trg_data_revision_agent_review_request_items_delete`、`trg_data_revision_agent_review_request_items_insert`、`trg_data_revision_agent_review_request_items_update`、`trg_data_revision_agent_review_requests_delete`、`trg_data_revision_agent_review_requests_insert`、`trg_data_revision_agent_review_requests_update`、`trg_data_revision_agent_review_submissions_delete`、`trg_data_revision_agent_review_submissions_insert`、`trg_data_revision_agent_review_submissions_update`
- 版本 43：共 129 個，`sessions` 上 8 個
  - 改寫 1：`trg_outstanding_cleanup_event_scope`
- 版本 53：共 132 個，`sessions` 上 8 個
  - 新增 5：`trg_change_seq_knowledge_fixed`、`trg_stamp_knowledge_alone`、`trg_stamp_knowledge_given`、`trg_stamp_knowledge_insert`、`trg_stamp_knowledge_update`
  - 改寫 1：`trg_search_knowledge_update`
  - 移除 2：`trg_data_revision_knowledge_insert`、`trg_data_revision_knowledge_update`
- 版本 54：共 134 個，`sessions` 上 8 個
  - 新增 4：`trg_stamp_session_links_alone`、`trg_stamp_session_links_given`、`trg_stamp_session_links_insert`、`trg_stamp_session_links_update`
  - 移除 2：`trg_data_revision_session_links_insert`、`trg_data_revision_session_links_update`
- 版本 55：共 148 個，`sessions` 上 10 個
  - 新增 28：`trg_stamp_agent_review_request_items_alone`、`trg_stamp_agent_review_request_items_given`、`trg_stamp_agent_review_request_items_insert`、`trg_stamp_agent_review_request_items_update`、`trg_stamp_knowledge_audit_alone`、`trg_stamp_knowledge_audit_given`、`trg_stamp_knowledge_audit_insert`、`trg_stamp_knowledge_audit_update`、`trg_stamp_knowledge_candidates_alone`、`trg_stamp_knowledge_candidates_given`、`trg_stamp_knowledge_candidates_insert`、`trg_stamp_knowledge_candidates_update`、`trg_stamp_knowledge_feedback_alone`、`trg_stamp_knowledge_feedback_given`、`trg_stamp_knowledge_feedback_insert`、`trg_stamp_knowledge_feedback_update`、`trg_stamp_knowledge_page_versions_alone`、`trg_stamp_knowledge_page_versions_given`、`trg_stamp_knowledge_page_versions_insert`、`trg_stamp_knowledge_page_versions_update`、`trg_stamp_outstanding_items_alone`、`trg_stamp_outstanding_items_given`、`trg_stamp_outstanding_items_insert`、`trg_stamp_outstanding_items_update`、`trg_stamp_sessions_alone`、`trg_stamp_sessions_given`、`trg_stamp_sessions_insert`、`trg_stamp_sessions_update`
  - 改寫 7：`trg_related_work_update`、`trg_search_knowledge_update`、`trg_search_sessions_update`、`trg_stamp_knowledge_alone`、`trg_stamp_knowledge_given`、`trg_stamp_knowledge_insert`、`trg_stamp_knowledge_update`
  - 移除 14：`trg_data_revision_agent_review_request_items_insert`、`trg_data_revision_agent_review_request_items_update`、`trg_data_revision_knowledge_audit_insert`、`trg_data_revision_knowledge_audit_update`、`trg_data_revision_knowledge_candidates_insert`、`trg_data_revision_knowledge_candidates_update`、`trg_data_revision_knowledge_feedback_insert`、`trg_data_revision_knowledge_feedback_update`、`trg_data_revision_knowledge_page_versions_insert`、`trg_data_revision_knowledge_page_versions_update`、`trg_data_revision_outstanding_items_insert`、`trg_data_revision_outstanding_items_update`、`trg_data_revision_sessions_insert`、`trg_data_revision_sessions_update`
- 版本 56：共 151 個，`sessions` 上 10 個
  - 新增 3：`trg_data_revision_report_summary_replacements_delete`、`trg_data_revision_report_summary_replacements_insert`、`trg_data_revision_report_summary_replacements_update`
- 版本 57：共 231 個，`sessions` 上 12 個
  - 新增 80：`trg_instant_agent_read_audit_insert`、`trg_instant_agent_read_audit_update`、`trg_instant_agent_review_request_items_insert`、`trg_instant_agent_review_request_items_update`、`trg_instant_agent_review_requests_insert`、`trg_instant_agent_review_requests_update`、`trg_instant_agent_review_submissions_insert`、`trg_instant_agent_review_submissions_update`、`trg_instant_attention_preferences_insert`、`trg_instant_attention_preferences_update`、`trg_instant_evidence_insert`、`trg_instant_evidence_update`、`trg_instant_knowledge_audit_insert`、`trg_instant_knowledge_audit_update`、`trg_instant_knowledge_candidate_requests_insert`、`trg_instant_knowledge_candidate_requests_update`、`trg_instant_knowledge_candidates_insert`、`trg_instant_knowledge_candidates_update`、`trg_instant_knowledge_feedback_insert`、`trg_instant_knowledge_feedback_update`、`trg_instant_knowledge_insert`、`trg_instant_knowledge_page_deletion_audit_insert`、`trg_instant_knowledge_page_deletion_audit_update`、`trg_instant_knowledge_page_versions_insert`、`trg_instant_knowledge_page_versions_update`、`trg_instant_knowledge_pages_insert`、`trg_instant_knowledge_pages_update`、`trg_instant_knowledge_update`、`trg_instant_metadata_backfill_requests_insert`、`trg_instant_metadata_backfill_requests_update`、`trg_instant_outstanding_cleanup_proposal_evidence_insert`、`trg_instant_outstanding_cleanup_proposal_evidence_update`、`trg_instant_outstanding_cleanup_proposals_insert`、`trg_instant_outstanding_cleanup_proposals_update`、`trg_instant_outstanding_cleanup_request_items_insert`、`trg_instant_outstanding_cleanup_request_items_update`、`trg_instant_outstanding_cleanup_requests_insert`、`trg_instant_outstanding_cleanup_requests_update`、`trg_instant_outstanding_cleanup_submissions_insert`、`trg_instant_outstanding_cleanup_submissions_update`、`trg_instant_outstanding_item_events_insert`、`trg_instant_outstanding_item_events_update`、`trg_instant_outstanding_items_insert`、`trg_instant_outstanding_items_update`、`trg_instant_project_data_import_audits_insert`、`trg_instant_project_data_import_audits_update`、`trg_instant_project_deletion_audit_insert`、`trg_instant_project_deletion_audit_update`、`trg_instant_project_location_audit_insert`、`trg_instant_project_location_audit_update`、`trg_instant_projects_insert`、`trg_instant_projects_update`、`trg_instant_raw_snapshots_insert`、`trg_instant_raw_snapshots_update`、`trg_instant_report_presentations_insert`、`trg_instant_report_presentations_update`、`trg_instant_report_summaries_insert`、`trg_instant_report_summaries_update`、`trg_instant_report_synthesis_requests_insert`、`trg_instant_report_synthesis_requests_update`、`trg_instant_session_decisions_insert`、`trg_instant_session_decisions_update`、`trg_instant_session_deletion_audit_insert`、`trg_instant_session_deletion_audit_update`、`trg_instant_session_diagrams_insert`、`trg_instant_session_diagrams_update`、`trg_instant_session_links_insert`、`trg_instant_session_links_update`、`trg_instant_session_summary_updates_insert`、`trg_instant_session_summary_updates_update`、`trg_instant_session_verification_updates_insert`、`trg_instant_session_verification_updates_update`、`trg_instant_session_work_summary_updates_insert`、`trg_instant_session_work_summary_updates_update`、`trg_instant_sessions_insert`、`trg_instant_sessions_update`、`trg_instant_void_audit_insert`、`trg_instant_void_audit_update`、`trg_instant_work_events_insert`、`trg_instant_work_events_update`
- 版本 59：共 233 個，`sessions` 上 12 個
  - 新增 4：`trg_stamp_evidence_alone`、`trg_stamp_evidence_given`、`trg_stamp_evidence_insert`、`trg_stamp_evidence_update`
  - 移除 2：`trg_data_revision_evidence_insert`、`trg_data_revision_evidence_update`
- 版本 60：共 233 個，`sessions` 上 12 個
  - 改寫 1：`trg_related_work_project_update`
- 版本 61：共 235 個，`sessions` 上 12 個
  - 新增 2：`trg_knowledge_session_project_insert`、`trg_knowledge_session_project_update`
- 版本 64：共 237 個，`sessions` 上 12 個
  - 新增 4：`trg_stamp_outstanding_cleanup_requests_alone`、`trg_stamp_outstanding_cleanup_requests_given`、`trg_stamp_outstanding_cleanup_requests_insert`、`trg_stamp_outstanding_cleanup_requests_update`
  - 移除 2：`trg_data_revision_outstanding_cleanup_requests_insert`、`trg_data_revision_outstanding_cleanup_requests_update`
- 版本 65：共 241 個，`sessions` 上 12 個
  - 新增 8：`trg_stamp_metadata_backfill_requests_alone`、`trg_stamp_metadata_backfill_requests_given`、`trg_stamp_metadata_backfill_requests_insert`、`trg_stamp_metadata_backfill_requests_update`、`trg_stamp_report_synthesis_requests_alone`、`trg_stamp_report_synthesis_requests_given`、`trg_stamp_report_synthesis_requests_insert`、`trg_stamp_report_synthesis_requests_update`
  - 移除 4：`trg_data_revision_metadata_backfill_requests_insert`、`trg_data_revision_metadata_backfill_requests_update`、`trg_data_revision_report_synthesis_requests_insert`、`trg_data_revision_report_synthesis_requests_update`
- 版本 67：共 242 個，`sessions` 上 13 個
  - 新增 4：`trg_change_seq_sessions_fixed`、`trg_stamp_void_audit_delete`、`trg_stamp_void_audit_insert`、`trg_stamp_void_audit_update`
  - 改寫 6：`trg_related_work_update`、`trg_search_sessions_update`、`trg_stamp_sessions_alone`、`trg_stamp_sessions_given`、`trg_stamp_sessions_insert`、`trg_stamp_sessions_update`
  - 移除 3：`trg_data_revision_void_audit_delete`、`trg_data_revision_void_audit_insert`、`trg_data_revision_void_audit_update`
- 版本 68：共 243 個，`sessions` 上 13 個
  - 新增 1：`trg_projects_follow_root`
  - 改寫 1：`trg_stamp_sessions_alone`
- 版本 70：共 244 個，`sessions` 上 13 個
  - 新增 2：`trg_projects_grant_checkout`、`trg_projects_grant_root`
  - 移除 1：`trg_projects_follow_root`
- 版本 71：共 244 個，`sessions` 上 13 個
  - 改寫 1：`trg_stamp_sessions_alone`
- 版本 72：共 244 個，`sessions` 上 13 個
  - 改寫 3：`trg_instant_knowledge_page_versions_insert`、`trg_instant_knowledge_page_versions_update`、`trg_stamp_knowledge_page_versions_alone`
- 版本 73：共 244 個，`sessions` 上 13 個
  - 改寫 3：`trg_instant_outstanding_items_insert`、`trg_instant_outstanding_items_update`、`trg_stamp_outstanding_items_alone`
- 版本 76：共 244 個，`sessions` 上 13 個
  - 新增 39：`trg_queue_knowledge_candidates_delete`、`trg_queue_knowledge_candidates_insert`、`trg_queue_knowledge_candidates_update`、`trg_queue_knowledge_delete`、`trg_queue_knowledge_feedback_delete`、`trg_queue_knowledge_feedback_insert`、`trg_queue_knowledge_feedback_update`、`trg_queue_knowledge_insert`、`trg_queue_knowledge_pages_delete`、`trg_queue_knowledge_pages_insert`、`trg_queue_knowledge_pages_update`、`trg_queue_knowledge_update`、`trg_queue_outstanding_cleanup_proposal_evidence_delete`、`trg_queue_outstanding_cleanup_proposal_evidence_insert`、`trg_queue_outstanding_cleanup_proposal_evidence_update`、`trg_queue_outstanding_item_events_delete`、`trg_queue_outstanding_item_events_insert`、`trg_queue_outstanding_item_events_update`、`trg_queue_outstanding_items_delete`、`trg_queue_outstanding_items_insert`、`trg_queue_outstanding_items_update`、`trg_queue_projects_delete`、`trg_queue_projects_insert`、`trg_queue_projects_update`、`trg_queue_raw_snapshots_delete`、`trg_queue_raw_snapshots_insert`、`trg_queue_raw_snapshots_update`、`trg_queue_report_summaries_delete`、`trg_queue_report_summaries_insert`、`trg_queue_report_summaries_update`、`trg_queue_session_links_delete`、`trg_queue_session_links_insert`、`trg_queue_session_links_update`、`trg_queue_sessions_delete`、`trg_queue_sessions_insert`、`trg_queue_sessions_update`、`trg_queue_work_events_delete`、`trg_queue_work_events_insert`、`trg_queue_work_events_update`
  - 移除 39：`trg_data_revision_knowledge_candidates_delete`、`trg_data_revision_knowledge_delete`、`trg_data_revision_knowledge_feedback_delete`、`trg_data_revision_knowledge_pages_delete`、`trg_data_revision_knowledge_pages_insert`、`trg_data_revision_knowledge_pages_update`、`trg_data_revision_outstanding_cleanup_proposal_evidence_delete`、`trg_data_revision_outstanding_cleanup_proposal_evidence_insert`、`trg_data_revision_outstanding_cleanup_proposal_evidence_update`、`trg_data_revision_outstanding_item_events_delete`、`trg_data_revision_outstanding_item_events_insert`、`trg_data_revision_outstanding_item_events_update`、`trg_data_revision_outstanding_items_delete`、`trg_data_revision_projects_delete`、`trg_data_revision_projects_insert`、`trg_data_revision_projects_update`、`trg_data_revision_raw_snapshots_delete`、`trg_data_revision_raw_snapshots_insert`、`trg_data_revision_raw_snapshots_update`、`trg_data_revision_report_summaries_delete`、`trg_data_revision_report_summaries_insert`、`trg_data_revision_report_summaries_update`、`trg_data_revision_session_links_delete`、`trg_data_revision_sessions_delete`、`trg_data_revision_work_events_delete`、`trg_data_revision_work_events_insert`、`trg_data_revision_work_events_update`、`trg_stamp_knowledge_candidates_insert`、`trg_stamp_knowledge_candidates_update`、`trg_stamp_knowledge_feedback_insert`、`trg_stamp_knowledge_feedback_update`、`trg_stamp_knowledge_insert`、`trg_stamp_knowledge_update`、`trg_stamp_outstanding_items_insert`、`trg_stamp_outstanding_items_update`、`trg_stamp_session_links_insert`、`trg_stamp_session_links_update`、`trg_stamp_sessions_insert`、`trg_stamp_sessions_update`
- 版本 77：共 235 個，`sessions` 上 11 個
  - 新增 3：`trg_content_seq_sessions_fixed`、`trg_stamp_projects_alone`、`trg_stamp_projects_given`
  - 改寫 11：`trg_projects_grant_checkout`、`trg_projects_grant_root`、`trg_queue_projects_insert`、`trg_queue_projects_update`、`trg_queue_sessions_insert`、`trg_queue_sessions_update`、`trg_related_work_project_update`、`trg_related_work_update`、`trg_stamp_report_synthesis_requests_alone`、`trg_stamp_sessions_alone`、`trg_stamp_sessions_given`
  - 移除 12：`trg_search_events_delete`、`trg_search_events_insert`、`trg_search_events_update`、`trg_search_knowledge_delete`、`trg_search_knowledge_insert`、`trg_search_knowledge_update`、`trg_search_sessions_delete`、`trg_search_sessions_insert`、`trg_search_sessions_update`、`trg_search_snapshots_delete`、`trg_search_snapshots_insert`、`trg_search_snapshots_update`
- 版本 79：共 232 個，`sessions` 上 9 個
  - 移除 3：`trg_related_work_insert`、`trg_related_work_project_update`、`trg_related_work_update`
- 版本 81：共 232 個，`sessions` 上 9 個
  - 改寫 1：`trg_stamp_knowledge_feedback_alone`
- 版本 84：共 232 個，`sessions` 上 9 個
  - 改寫 3：`trg_queue_knowledge_feedback_delete`、`trg_queue_knowledge_feedback_insert`、`trg_queue_knowledge_feedback_update`
- 版本 85：共 234 個，`sessions` 上 9 個
  - 新增 5：`trg_queue_knowledge_page_versions_delete`、`trg_queue_knowledge_page_versions_insert`、`trg_queue_knowledge_page_versions_update`、`trg_stamp_knowledge_pages_alone`、`trg_stamp_knowledge_pages_given`
  - 改寫 11：`trg_queue_knowledge_pages_insert`、`trg_queue_knowledge_pages_update`、`trg_queue_projects_delete`、`trg_queue_projects_insert`、`trg_queue_projects_update`、`trg_queue_session_links_delete`、`trg_queue_session_links_insert`、`trg_queue_session_links_update`、`trg_queue_sessions_delete`、`trg_queue_sessions_insert`、`trg_queue_sessions_update`
  - 移除 3：`trg_data_revision_knowledge_page_versions_delete`、`trg_stamp_knowledge_page_versions_insert`、`trg_stamp_knowledge_page_versions_update`
- 版本 86：共 246 個，`sessions` 上 11 個
  - 新增 14：`trg_open_decision_delete`、`trg_open_decision_insert`、`trg_open_decision_join`、`trg_open_decision_leave`、`trg_open_outstanding_delete`、`trg_open_outstanding_insert`、`trg_open_outstanding_join`、`trg_open_outstanding_leave`、`trg_open_sessions_deleted`、`trg_open_sessions_moved`、`trg_stamp_attention_preferences_alone`、`trg_stamp_attention_preferences_given`、`trg_stamp_attention_preferences_insert`、`trg_stamp_attention_preferences_update`
  - 移除 2：`trg_data_revision_attention_preferences_insert`、`trg_data_revision_attention_preferences_update`
- 版本 91：共 263 個，`sessions` 上 12 個
  - 新增 17：`trg_deleted_agent_review_requests`、`trg_deleted_knowledge`、`trg_deleted_knowledge_candidate_requests`、`trg_deleted_knowledge_pages`、`trg_deleted_outstanding_cleanup_requests`、`trg_deleted_projects`、`trg_deleted_sessions`、`trg_ref_gone_knowledge`、`trg_ref_gone_knowledge_candidates`、`trg_ref_gone_knowledge_pages`、`trg_ref_gone_session_decisions`、`trg_ref_said_knowledge_candidates`、`trg_ref_said_session_decisions`、`trg_ref_set_knowledge`、`trg_ref_set_knowledge_candidates`、`trg_ref_set_knowledge_pages`、`trg_ref_set_session_decisions`
- 版本 93：共 263 個，`sessions` 上 12 個
  - 改寫 2：`trg_open_sessions_moved`、`trg_stamp_sessions_alone`
- 版本 94：共 268 個，`sessions` 上 12 個
  - 新增 5：`trg_instant_knowledge_page_update_requests_insert`、`trg_instant_knowledge_page_update_requests_update`、`trg_queue_knowledge_page_update_requests_delete`、`trg_queue_knowledge_page_update_requests_insert`、`trg_queue_knowledge_page_update_requests_update`
  - 改寫 3：`trg_instant_knowledge_pages_insert`、`trg_instant_knowledge_pages_update`、`trg_stamp_knowledge_pages_alone`

沒列出的版本，觸發器與前一版相同。
