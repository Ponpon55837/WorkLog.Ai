// Every column of the migrated schema, judged once. `run-inventory.mjs` compares it with the schema and the data.
// kind: "edge" (a role), "exclude" (a reference by its content, left out for the reason given). The rest is in
// NOT_A_REFERENCE.
const FROZEN = "凍結的整理輸入：請求當時選了哪些，不是結論的依據；完成後由成品自己的引用回答";
const HISTORY = "歷史版本：算進來就會把已更正的引用當成現在的（錯版 6）";
const CHILD = "Session 自己的子列（隨它串聯刪除），是組成部分，不是引用";
const AUDIT = "稽核或回條：記錄發生過的事，不是主張的依據；算進來永遠不會減少";
const DERIVED = "可重建的衍生資料，由別的事實算出；再推導一次就重複";
const CURSOR = "讀到哪裡的位置游標，不是內容依據";
const QUEUE = "工作佇列的項目，處理完就沒有意義";
const NO_READER = "沒有讀者在問它（#659 P2-5 裁定）";

/** [table.column, kind, shape, writers, readers, "src_type / role / slot" or "", owner row, reason or remark] */
export const REFERENCES = [
  ["knowledge.session_id", "edge", "純 id，刪除時 SET NULL", "knowledge-service.ts；匯入", "Session 詳情、countKnowledgeBySession、圖譜", "knowledge / source / ''", "knowledge", ""],
  ["knowledge.supersedes_id", "edge", "純 id，無外鍵", "knowledge-service.ts；匯入", "取代鏈、時間線", "knowledge / supersedes / ''", "knowledge", "dst_type=knowledge；目標不存在時仍留著"],
  ["knowledge_pages.sections_json", "edge", "JSON 內巢狀：[].sourceSessionIds[]", "knowledge-page-service.ts；匯入", "pagesCitingSessions、頁面的來源核對", "knowledge_page / section_source / 段落序號", "knowledge_pages", "同欄的 sourcedThrough 是時間基準，不是 id 也不是目標版本"],
  ["report_summaries.source_session_ids_json", "edge", "JSON 陣列", "report-synthesis-service.ts；匯入", "呈現資格、專案刪除", "report / summary_source / ''", "report_summaries", ""],
  ...["themes", "highlights", "verification", "comparison", "risks", "decisions", "next_steps"].map((section) => [
    `report_summaries.${section}_json`,
    "edge",
    "JSON 內巢狀：[].sourceSessionIds[]",
    "report-synthesis-service.ts",
    "報告呈現（檢查在頂層清單內）",
    `report / section_source / ${section}:序號`,
    "report_summaries",
    "",
  ]),
  ["knowledge_candidates.session_id", "edge", "純 id，刪除時 SET NULL", "knowledge-candidates.ts", "候選清單", "candidate / candidate_source / ''", "knowledge_candidates", ""],
  ["knowledge_feedback.session_id", "edge", "純 id，隨 Session 刪除", "knowledge-service.ts", "知識可信度", "feedback / feedback_evidence / ''", "knowledge_feedback", "reversed_at 有值就不是引用"],
  ["session_links.related_session_id", "edge", "純 id，隨 Session 刪除", "session-record-service.ts", "listSessionLinks", "session_link / link_to_related、link_to_continues / ''", "session_links", "removed_at 有值就不是引用；project_id 為 NULL"],
  ["session_links.session_id", "edge", "純 id，隨 Session 刪除", "session-record-service.ts", "listSessionLinks", "session_link / link_from_related、link_from_continues / ''", "session_links", "removed_at 有值就不是引用；project_id 為 NULL"],
  ["outstanding_items.source_session_id", "edge", "純 id，隨 Session 刪除", "outstanding-item-service.ts；匯入", "待處理清單", "outstanding_item / source / ''", "outstanding_items", ""],
  ["outstanding_items.text", "edge", "文字內的號碼", "outstanding-item-service.ts；匯入", "同議題提示（outstanding-item-relevance.ts）", "outstanding_item / issue / ''", "outstanding_items", "dst_type=issue"],
  ["knowledge.last_confirmed_session_id", "edge", "純 id，無外鍵", "knowledge-service.ts", "知識可信度、審查指紋", "knowledge / knowledge_confirmer / ''", "knowledge", "最後一個確認它的 Session"],
  ["outstanding_item_events.actor_session_id", "edge", "純 id，無外鍵", "outstanding-item-service.ts；outstanding-cleanup-service.ts；匯入", "closedBy、結案紀錄", "item_event / item_closer / ''", "outstanding_item_events", "只算 source='agent' 且 to_status 非 pending 的事件；意思是「結掉過」，不是「現在的結案者」"],
  ["outstanding_cleanup_proposal_evidence.session_id", "edge", "純 id，隨 Session 刪除", "outstanding-cleanup-service.ts", "整理提案、永久刪除的阻擋條件", "cleanup_evidence / cleanup_evidence / ''", "outstanding_cleanup_proposal_evidence", "提案是否待審在別的列，讀取時判斷"],


  ["knowledge.review_json", "exclude", "JSON 內巢狀：sessionId", "knowledge-service.ts", "待核對提示", "", "knowledge", NO_READER],
  ["knowledge_feedback.knowledge_id", "exclude", "純 id，隨知識刪除", "knowledge-service.ts", "知識可信度", "", "knowledge_feedback", NO_READER],
  ["knowledge_candidates.knowledge_id", "exclude", "純 id，刪除時 SET NULL", "knowledge-candidates.ts；agent-review-service.ts", "候選清單", "", "knowledge_candidates", NO_READER],
  ["knowledge_candidates.overlaps_json", "exclude", "JSON 內巢狀：[]{type,id}", "knowledge-candidates.ts", "候選審查", "", "knowledge_candidates", NO_READER],
  ["session_decisions.knowledge_id", "exclude", "純 id", "session-decision-service.ts；agent-review-service.ts", "決策清單", "", "session_decisions", NO_READER],
  ["knowledge.references_json", "exclude", "JSON 陣列，自由文字", "knowledge-service.ts", "知識內容", "", "knowledge", "人寫的檔案或網址，沒有 id 形狀；若要收議題號碼，設計須先寫明"],
  ["knowledge_candidates.references_json", "exclude", "JSON 陣列，自由文字", "knowledge-candidates.ts", "候選內容", "", "knowledge_candidates", "同上"],
  ["evidence.reference", "exclude", "自由文字", "store.ts", "Session 詳情", "", "evidence", "檔案、commit 或網址；若要收議題號碼，設計須先寫明"],
  ["knowledge_pages.checked_through_session_id", "exclude", "純 id，刪除時 SET NULL", "knowledge-page-service.ts", "新 Session 數", "", "", CURSOR],
  ["knowledge_pages.covered_through_session_id", "exclude", "純 id，無外鍵", "knowledge-page-service.ts", "新 Session 數", "", "", CURSOR],
  ["knowledge_page_versions.read_from_session_id", "exclude", "純 id，無外鍵", "knowledge-page-service.ts", "新 Session 數", "", "", CURSOR],
  ["knowledge_pages.review_basis_json", "exclude", "JSON 內巢狀：cited[]、linked[]", "knowledge-page-progress.ts；knowledge-page-service.ts", "新 Session 數", "", "", CURSOR],
  ["knowledge_page_versions.page_id", "exclude", "純 id", "knowledge-page-service.ts", "版本清單", "", "", "頁面自己的歷史列"],
  ["knowledge_page_versions.sections_json", "exclude", "JSON 內巢狀：[].sourceSessionIds[]", "knowledge-page-service.ts", "版本比對", "", "", HISTORY],
  ["knowledge_audit.knowledge_id", "exclude", "純 id", "knowledge-service.ts", "知識歷史", "", "", AUDIT],
  ["knowledge_audit.before_json", "exclude", "JSON 內巢狀", "knowledge-service.ts", "知識歷史、撤回確認", "", "", HISTORY],
  ["knowledge_audit.after_json", "exclude", "JSON 內巢狀", "knowledge-service.ts", "知識歷史", "", "", HISTORY],
  ["report_synthesis_requests.source_session_ids_json", "exclude", "JSON 陣列", "report-synthesis-service.ts", "整理請求、待注意清單", "", "", FROZEN],
  ["knowledge_candidate_requests.source_session_ids_json", "exclude", "JSON 陣列", "knowledge-candidates.ts", "整理請求、候選積壓", "", "", FROZEN],
  ["metadata_backfill_requests.source_session_ids_json", "exclude", "JSON 陣列", "metadata-backfill-service.ts", "回填請求", "", "", FROZEN],
  ["report_summaries.request_id", "exclude", "純 id", "report-synthesis-service.ts", "整理請求", "", "", "成品到請求的來歷，請求不是設計的目標"],
  ["report_summary_replacements.replaced_id", "exclude", "純 id", "report-synthesis-service.ts", "目前版本", "", "", "報告對報告的版本鏈；設計沒有 dst_type=report，也沒有人問"],
  ["report_summary_replacements.replaced_by_id", "exclude", "純 id", "report-synthesis-service.ts", "目前版本", "", "", "同上"],
  ["report_presentations.summary_id", "exclude", "純 id", "report-presentation-service.ts", "報告呈現", "", "", "報告自己的呈現列；state_json 只有段落鍵"],
  ["knowledge_candidates.request_id", "exclude", "純 id", "knowledge-candidates.ts", "整理請求", "", "", "成品到請求的來歷"],
  ["knowledge_candidates.review_request_id", "exclude", "純 id", "agent-review-service.ts", "審查請求", "", "", "成品到請求的來歷"],
  ["session_decisions.session_id", "exclude", "純 id，隨 Session 刪除", "session-decision-service.ts", "Session 詳情", "", "", CHILD],
  ["session_decisions.review_request_id", "exclude", "純 id", "agent-review-service.ts", "審查請求", "", "", "成品到請求的來歷"],
  ["outstanding_item_events.item_id", "exclude", "純 id", "outstanding-item-service.ts", "結案紀錄", "", "", "項目自己的歷史列"],
  ["outstanding_item_events.cleanup_request_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "結案紀錄", "", "", "來歷"],
  ["outstanding_item_events.cleanup_proposal_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "結案紀錄", "", "", "來歷"],
  ["agent_review_request_items.item_id", "exclude", "純 id（種類看 item_kind）", "agent-review-service.ts", "審查請求", "", "", FROZEN],
  ["agent_review_request_items.source_session_id", "exclude", "純 id", "agent-review-service.ts", "審查請求", "", "", `${FROZEN}；由項目自己的來源複製`],
  ["agent_review_request_items.knowledge_id", "exclude", "純 id", "agent-review-service.ts", "審查結果", "", "", "審查產生的知識；成品自己記著"],
  ["agent_review_request_items.request_id", "exclude", "純 id", "agent-review-service.ts", "審查請求", "", "", "請求自己的列"],
  ["agent_review_request_items.submission_id", "exclude", "純 id", "agent-review-service.ts", "審查請求", "", "", "請求自己的列"],
  ["agent_review_submissions.request_id", "exclude", "純 id", "agent-review-service.ts", "重送判斷", "", "", AUDIT],
  ["agent_review_submissions.results_json", "exclude", "JSON 內巢狀", "agent-review-service.ts", "重送時回同一答案", "", "", AUDIT],
  ["agent_review_requests.completion_pages_json", "exclude", "JSON 陣列（slug、標題）", "agent-review-service.ts", "完成摘要", "", "", AUDIT],
  ["outstanding_cleanup_request_items.item_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "整理請求", "", "", FROZEN],
  ["outstanding_cleanup_request_items.source_session_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "整理請求", "", "", `${FROZEN}；由項目自己的來源複製`],
  ["outstanding_cleanup_request_items.text", "exclude", "文字內的號碼", "outstanding-cleanup-service.ts", "整理請求", "", "", `${FROZEN}；是 outstanding_items.text 的複本`],
  ["outstanding_cleanup_request_items.request_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "整理請求", "", "", "請求自己的列"],
  ["outstanding_cleanup_request_items.examined_submission_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "整理請求", "", "", "請求自己的列"],
  ["outstanding_cleanup_proposals.request_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "整理提案", "", "", "請求自己的列"],
  ["outstanding_cleanup_proposals.request_item_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "整理提案", "", "", "請求自己的列"],
  ["outstanding_cleanup_proposals.submission_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "整理提案", "", "", "請求自己的列"],
  ["outstanding_cleanup_proposal_evidence.proposal_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "整理提案", "", "", "提案自己的列"],
  ["outstanding_cleanup_submissions.request_id", "exclude", "純 id", "outstanding-cleanup-service.ts", "重送判斷", "", "", AUDIT],
  ["agent_read_audit.session_ids_json", "exclude", "JSON 陣列", "agent-read-audit-service.ts", "讀取紀錄", "", "", AUDIT],
  ["agent_read_audit.knowledge_ids_json", "exclude", "JSON 陣列", "agent-read-audit-service.ts", "讀取紀錄", "", "", AUDIT],
  ["agent_read_audit_records.audit_id", "exclude", "純 id", "agent-read-audit-service.ts", "讀取紀錄", "", "", AUDIT],
  ["agent_read_audit_records.record_id", "exclude", "純 id（種類看 record_type）", "agent-read-audit-service.ts", "getAgentReadsForRecord", "", "", AUDIT],
  ["void_audit.target_id", "exclude", "純 id（種類看 target_type）", "session-record-service.ts", "作廢歷史", "", "", AUDIT],
  ["void_audit.session_id", "exclude", "純 id", "session-record-service.ts", "作廢歷史", "", "", AUDIT],
  ["session_deletion_audit.session_id", "exclude", "純 id", "session-deletion-service.ts", "刪除稽核", "", "", AUDIT],
  ["knowledge_page_deletion_audit.page_id", "exclude", "純 id", "knowledge-page-deletion-service.ts", "刪除稽核", "", "", AUDIT],
  ["attention_preferences.source_id", "exclude", "純 id（種類看 kind）", "attention-service.ts", "待注意清單", "", "", "使用者的稍後提醒設定，不是引用"],
  ...[
    ["evidence", "store.ts"],
    ["raw_snapshots", "store.ts"],
    ["session_diagrams", "diagram-service.ts"],
    ["session_summary_updates", "session-record-service.ts"],
    ["session_verification_updates", "session-record-service.ts"],
    ["session_work_summary_updates", "session-record-service.ts"],
    ["work_events", "server-facts.ts"],
  ].map(([table, writer]) => [
    `${table}.session_id`,
    "exclude",
    "純 id，隨 Session 刪除",
    writer,
    "Session 詳情",
    "",
    "",
    CHILD,
  ]),
  ["work_events.details_json", "exclude", "JSON，自由內容", "server-facts.ts", "Session 詳情", "", "", "工作歷史事件的附註；下面的資料掃描沒有在裡面看到 id"],
  ["related_work_paths.doc_id", "exclude", "純 id", "related-work-service.ts", "相關工作", "", "", DERIVED],
  ["related_work_dirty.session_id", "exclude", "純 id", "觸發器", "相關工作", "", "", QUEUE],
  ["search_chunks.doc_id", "exclude", "純 id", "search-repository.ts", "搜尋", "", "", DERIVED],
  ["search_paths.doc_id", "exclude", "純 id", "search-repository.ts", "搜尋", "", "", DERIVED],
  ["search_dirty.doc_id", "exclude", "純 id", "觸發器", "搜尋索引", "", "", QUEUE],
];

/** Free text of a Session that can hold `#N` too; the design does not say whether the role `issue` reads it. */
export const OTHER_ISSUE_TEXTS = [
  "sessions.title",
  "sessions.summary",
  "sessions.work_summary_json",
  "session_decisions.text",
  "knowledge.title",
  "knowledge.body",
  "knowledge_pages.sections_json",
  "evidence.reference",
];

/** Columns that hold no reference to a record, `project_id` (the scope of a row) and a row's own id included. */
export const NOT_A_REFERENCE = {
  agent_read_audit:
    "id created_at tool agent_client project_id outcome returned_count omitted_session_count omitted_knowledge_count duration_ms error_code response_chars connection_id",
  agent_read_audit_records:
    "record_type",
  agent_review_request_items:
    "id project_id item_kind position fingerprint verdict outcome reason decided_at overturned_at decision_sequence walk_seq",
  agent_review_requests:
    "id project_id idempotency_key status requested_at started_at completed_at failure_reason item_count omitted_count",
  agent_review_submissions:
    "id project_id idempotency_key payload_hash created_at",
  attention_preferences:
    "id project_id kind source_revision state snoozed_until revision updated_at",
  change_revisions:
    "singleton database_id data_revision audit_revision",
  database_maintenance_runs:
    "id started_at completed_at status backup_file_name indexed_sessions indexed_knowledge indexed_chunks indexed_paths failure_code",
  evidence:
    "id project_id kind summary captured_at voided_at void_reason state_changed_at walk_seq",
  knowledge:
    "id project_id idempotency_key kind title body tags_json status created_at updated_at applies_to_json last_confirmed_at convention_confirmed_at convention_withdrawal_json change_seq walk_seq",
  knowledge_audit:
    "id project_id action changed_fields_json occurred_at sequence walk_seq",
  knowledge_candidate_requests:
    "id project_id status requested_at started_at completed_at failure_reason candidate_count",
  knowledge_candidates:
    "id project_id kind title body tags_json applies_to_json rationale status created_at decided_at reviewed_by review_reason walk_seq",
  knowledge_feedback:
    "id project_id kind occurred_at reversed_at walk_seq",
  knowledge_page_deletion_audit:
    "id deleted_at project_id deleted_counts_json",
  knowledge_page_versions:
    "id project_id version title question author idempotency_key created_at walk_seq read_from_completed_at",
  knowledge_pages:
    "id project_id slug title question version sourced_through update_requested_at last_author created_at updated_at covered_through_completed_at reviewed_through_revision",
  metadata_backfill_requests:
    "id idempotency_key scope_type project_id status requested_at started_at completed_at failure_reason walk_seq",
  outstanding_cleanup_proposal_evidence:
    "id project_id session_updated_at session_fingerprint session_completed_at",
  outstanding_cleanup_proposals:
    "id project_id target_status reason review_status created_at decided_at kind",
  outstanding_cleanup_request_items:
    "id project_id position item_updated_at source_updated_at source_fingerprint source_completed_at",
  outstanding_cleanup_requests:
    "id project_id idempotency_key status requested_at completed_at item_count walk_seq",
  outstanding_cleanup_submissions:
    "id project_id idempotency_key payload_hash created_at",
  outstanding_item_events:
    "id project_id from_status to_status source created_at",
  outstanding_items:
    "id project_id position status created_at updated_at walk_seq retired_at",
  project_data_import_audits:
    "id source_digest imported_at additions_json skipped_json conflicts_json remapped_paths_json",
  project_deletion_audit:
    "id deleted_at project_id deleted_counts_json",
  project_location_audit:
    "id changed_at project_id paths_changed",
  projects:
    "id name root_path status created_at updated_at last_ingested_at repository_url follow_worktrees git_checkout_root",
  raw_snapshots:
    "id project_id kind source_path content captured_at",
  related_work_dirty:
    "project_id",
  related_work_paths:
    "project_id path doc_date",
  report_presentations:
    "id revision state_json actor created_at",
  report_summaries:
    "id period range_from range_to project_id title executive_summary generated_by_agent generated_by_model prompt_version created_at calendar_key",
  report_summary_replacements:
    "id project_id period range_from range_to calendar_key",
  report_synthesis_requests:
    "id idempotency_key scope_type project_id period range_from range_to status requested_at started_at completed_at failure_reason time_zone calendar_json calendar_key walk_seq",
  schema_migrations:
    "version name applied_at report",
  search_chunks:
    "id doc_type project_id field heading content weight doc_date content_hash",
  search_dirty:
    "doc_type",
  search_fts:
    "tokens search_fts rank",
  search_fts_config:
    "k v",
  search_fts_data:
    "id block",
  search_fts_docsize:
    "id sz origin",
  search_fts_idx:
    "segid term pgno",
  search_paths:
    "doc_type project_id path basename weight doc_date",
  session_decisions:
    "id project_id position text origin review_status reviewed_at reviewed_by review_reason retired_at",
  session_deletion_audit:
    "id deleted_at project_id deleted_counts_json",
  session_diagrams:
    "id project_id idempotency_key title kind format_version source created_at voided_at void_reason state_changed_at",
  session_links:
    "id relation source created_at removed_at changed_at walk_seq",
  session_summary_updates:
    "id idempotency_key mode summary previous_summary resulting_summary created_at",
  session_verification_updates:
    "id source previous_json resulting_json created_at",
  session_work_summary_updates:
    "id idempotency_key mode work_summary_json previous_work_summary_json resulting_work_summary_json created_at",
  sessions:
    "id project_id external_session_id idempotency_key title summary work_summary_json status execution_status completed_at created_at commit_sha git_branch changed_files_json changed_files_provenance_json changed_file_changes_json verification_json voided_at void_reason started_at updated_at changed_files_confirmed redaction_count agent_client agent_model content_updated_at receipt_revision walk_seq change_seq checkout request_fingerprint",
  void_audit:
    "id target_type project_id action reason occurred_at",
  work_events:
    "id type summary occurred_at origin",
};
