/*
 * What one bad text breaks today, by finding. A line leaves this list with its fault: `DAMAGED_CELLS=every` is red for
 * a fault that is not here and for a line that no longer has one.
 *
 *   H1  a stored text is used as the type it should have, and the call throws
 *   H2  a diagram that cannot be read stops whatever masks the whole database or project
 *   H3  the patterns of one Knowledge item stop the projection that reads the files of new Sessions
 *   H4  a text that cannot be read is answered as if there was nothing
 *   H5  a text that cannot be read is written on as if there was nothing
 *   H6  a write replaces the bad text, and nothing keeps it
 *   H7  the export hands on a bad text that the import refuses together with the whole file
 *   M1  as H1, where only the damaged record is asked for
 *   L1  the JSON text `null` becomes no value
 */
import type { Known } from "./damaged-cell-grid.js";
import type { KnownColumns } from "./damaged-cell-lifecycle.js";

/** `column fault`: its finding, and the entries of the MCP server and of the REST router that show it. */
export const KNOWN: Known = {
  "knowledge.applies_to_json overwrites": [
    "H6",
    ["PATCH /api/knowledge/:knowledgeId", "work_update_knowledge", "work_update_knowledge that archives"],
  ],
  "knowledge.convention_withdrawal_json overwrites": [
    "H6",
    [
      "PATCH /api/knowledge/:knowledgeId",
      "PUT /api/knowledge/:knowledgeId/convention",
      "work_record_knowledge that supersedes",
      "work_update_knowledge",
      "work_update_knowledge that archives",
    ],
  ],
  "knowledge.references_json overwrites": [
    "H6",
    ["PATCH /api/knowledge/:knowledgeId", "work_update_knowledge", "work_update_knowledge that archives"],
  ],
  "knowledge.tags_json overwrites": [
    "H6",
    ["PATCH /api/knowledge/:knowledgeId", "work_update_knowledge", "work_update_knowledge that archives"],
  ],
  "knowledge_candidate_requests.source_session_ids_json hides": [
    "H4",
    ["POST /api/knowledge/candidate-requests", "work_submit_knowledge_candidates"],
  ],
  "knowledge_page_versions.sections_json throws": ["H1", ["GET /api/knowledge-pages/:pageId/versions/:versionId"]],
  "knowledge_pages.sections_json throws": [
    "H1",
    [
      "GET /api/context?projectRoot=:projectRoot",
      "GET /api/knowledge-pages",
      "GET /api/sessions/:sessionId/void-impact",
      "PATCH /api/knowledge-pages/:pageId",
      "POST /api/knowledge-pages/:pageId/request-answers",
      "work_get_context",
      "work_get_knowledge_page_context",
      "work_mark_knowledge_page_checked",
      "work_save_knowledge_page",
    ],
  ],
  "knowledge_pages.source_marks_json throws": ["M1", ["work_save_knowledge_page"]],
  "knowledge_waiting.patterns_json hides": ["H3", ["POST /api/work/finalize", "work_finalize_session"]],
  "metadata_backfill_requests.source_session_ids_json throws": [
    "M1",
    [
      "GET /api/backfill/metadata-requests/:requestId/context",
      "POST /api/backfill/metadata",
      "work_apply_metadata_backfill",
      "work_get_metadata_backfill_context",
    ],
  ],
  "project_deletion_audit.deleted_counts_json throws": ["H1", ["GET /api/project-deletion-audits"]],
  "report_synthesis_requests.calendar_json throws": [
    "M1",
    [
      "GET /api/reports/synthesis-requests/:requestId/context",
      "POST /api/reports/synthesis-requests/:requestId/retry",
      "work_get_report_context",
      "work_get_report_context of every project",
      "work_retry_report_synthesis",
    ],
  ],
  "report_synthesis_requests.source_session_ids_json hides": [
    "H4",
    [
      "GET /api/reports/synthesis-requests/:requestId/context",
      "POST /api/reports/summaries",
      "work_get_report_context",
      "work_get_report_context of every project",
      "work_save_report_summary",
    ],
  ],
  "report_synthesis_requests.source_session_ids_json throws": [
    "H1",
    [
      "GET /api/context?projectRoot=:projectRoot",
      "GET /api/reports/synthesis-requests/:requestId/context",
      "POST /api/reports/summaries",
      "work_get_context",
      "work_get_report_context",
      "work_get_report_context of every project",
      "work_save_report_summary",
    ],
  ],
  "sessions.changed_file_changes_json throws": [
    "M1",
    [
      "PATCH /api/sessions/:sessionId/metadata",
      "work_finalize_session that completes a start record",
      "work_update_session_metadata",
    ],
  ],
  "sessions.changed_files_provenance_json throws": [
    "M1",
    [
      "PATCH /api/sessions/:sessionId/metadata",
      "work_finalize_session that completes a start record",
      "work_update_session_metadata",
    ],
  ],
  "sessions.verification_json hides": ["M1", ["work_finalize_session that completes a start record"]],
  "sessions.verification_json overwrites": [
    "H6",
    ["PATCH /api/sessions/:sessionId/verification", "work_update_session_metadata"],
  ],
};

export const REBUILD: KnownColumns = {};
export const SWEEP: KnownColumns = { "knowledge_waiting.patterns_json": "H3" };
export const EXPORT: KnownColumns = { "knowledge_pages.sections_json": "H1", "session_diagrams.source": "H2" };
/** The columns whose bad text makes the whole file unwelcome; most of them lose the text `null` instead (L1). */
export const REFUSED_FILE: KnownColumns = {
  "agent_review_requests.completion_pages_json": "H7",
  "agent_review_submissions.results_json": "H7",
  "knowledge.applies_to_json": "H7",
  "knowledge.convention_withdrawal_json": "H7",
  "knowledge.references_json": "H7",
  "knowledge.review_json": "H7",
  "knowledge.tags_json": "H7",
  "knowledge_audit.after_json": "H7",
  "knowledge_audit.before_json": "H7",
  "knowledge_audit.changed_fields_json": "H7",
  "knowledge_candidate_requests.source_session_ids_json": "H7",
  "knowledge_candidates.applies_to_json": "H7",
  "knowledge_candidates.overlaps_json": "H7",
  "knowledge_candidates.references_json": "H7",
  "knowledge_candidates.tags_json": "H7",
  "knowledge_feedback.seen_json": "H7",
  "knowledge_page_versions.sections_json": "H7",
  "knowledge_pages.sections_json": "H1",
  "session_decisions.left_json": "H7",
  "session_diagrams.source": "H2",
  "session_verification_updates.previous_json": "H7",
  "session_verification_updates.resulting_json": "H7",
  "session_work_summary_updates.previous_work_summary_json": "H7",
  "session_work_summary_updates.resulting_work_summary_json": "H7",
  "session_work_summary_updates.work_summary_json": "H7",
  "sessions.changed_file_changes_json": "H7",
  "sessions.changed_files_json": "H7",
  "sessions.changed_files_provenance_json": "H7",
  "sessions.verification_json": "H7",
  "sessions.work_summary_json": "H7",
  "work_events.details_json": "H7",
};
export const LOCAL: KnownColumns = {
  "knowledge_feedback.seen_json": "H6",
  "knowledge_page_versions.sections_json": "H1",
  "knowledge_pages.sections_json": "H1",
  "session_decisions.left_json": "H1",
  "session_diagrams.source": "H2",
  "sessions.work_summary_json": "H5",
};
export const MAINTAIN: KnownColumns = {};
export const REDACT: KnownColumns = { "session_diagrams.source": "H2" };
export const REPAIR: KnownColumns = { "schema_migrations.report": "M1" };
export const RESTORE: KnownColumns = {};
export const UPGRADE: KnownColumns = { "knowledge_pages.sections_json": "H1", "sessions.work_summary_json": "H5" };
