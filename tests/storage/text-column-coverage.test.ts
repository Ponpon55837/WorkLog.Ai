// adv-675 part 9 (R7-4): which stored text is masked is decided per column, from the schema itself.
// A TEXT column is one of: masked (REDACTED_TEXT_FIELDS), a key (primary or foreign), a time (TIME_COLUMNS), held to
// a fixed set of values by a CHECK, or listed below with what it holds. A new column that is none of these fails here.
//
// Part 10 (item 2), the rule for what a caller supplies: text a caller writes is masked, on every path. The one
// exception is a value the server only ever compares, as given, with something outside the row: the same caller's
// next request (a key) or the working copy (a path, a Git name). Masking maps different texts to one, so a masked key
// or path would name another request or file. A name a caller gives itself is not such a value: the names of clients
// and models, and the prompt version of a report, are masked like the rest.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { TIME_COLUMNS } from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { REDACTED_TEXT_FIELDS } from "../../packages/storage/src/database-redaction.js";
import { REDACTABLE_FIELDS } from "../../packages/storage/src/project-data-export.js";

/** What each unmasked, unconstrained TEXT column holds, by the code that writes it. */
const NOT_PROSE: Readonly<Record<string, readonly string[]>> = {
  "an id, or a list or count of ids, of rows of this database": [
    "agent_read_audit.project_id",
    "agent_read_audit.session_ids_json",
    "agent_read_audit.knowledge_ids_json",
    "agent_read_audit.connection_id",
    "agent_review_request_items.item_id",
    "agent_review_request_items.source_session_id",
    "agent_review_request_items.submission_id",
    "attention_preferences.source_id",
    "change_revisions.database_id",
    "knowledge.last_confirmed_session_id",
    "knowledge.supersedes_id",
    "knowledge_candidate_requests.source_session_ids_json",
    "knowledge_page_deletion_audit.page_id",
    "knowledge_page_deletion_audit.project_id",
    "knowledge_page_deletion_audit.deleted_counts_json",
    "knowledge_pages.covered_through_session_id",
    "knowledge_page_versions.read_from_session_id",
    // What the page was last reviewed against: Session ids and the file paths their records list, written by the server.
    "knowledge_pages.review_basis_json",
    // Each section's revision and the ids of the Sessions it still has to check, written by the server.
    "knowledge_pages.source_marks_json",
    "metadata_backfill_requests.source_session_ids_json",
    "outstanding_item_events.actor_session_id",
    "project_deletion_audit.project_id",
    "project_deletion_audit.deleted_counts_json",
    "project_location_audit.project_id",
    "report_summaries.source_session_ids_json",
    "report_summary_replacements.replaced_id",
    "report_summary_replacements.replaced_by_id",
    "report_summary_replacements.project_id",
    "report_synthesis_requests.source_session_ids_json",
    "session_deletion_audit.session_id",
    "session_deletion_audit.project_id",
    "session_deletion_audit.deleted_counts_json",
    "void_audit.target_id",
    "void_audit.session_id",
  ],
  "a hash, fingerprint or revision the server computes": [
    "agent_review_request_items.fingerprint",
    "agent_review_submissions.payload_hash",
    "attention_preferences.source_revision",
    "outstanding_cleanup_proposal_evidence.session_fingerprint",
    "outstanding_cleanup_request_items.source_fingerprint",
    "outstanding_cleanup_submissions.payload_hash",
    "project_data_import_audits.source_digest",
    "sessions.request_fingerprint",
  ],
  "from a caller: a key its next request is matched against as given": [
    "agent_review_requests.idempotency_key",
    "agent_review_submissions.idempotency_key",
    "knowledge.idempotency_key",
    "knowledge_page_versions.idempotency_key",
    "knowledge_pages.slug",
    "metadata_backfill_requests.idempotency_key",
    "outstanding_cleanup_requests.idempotency_key",
    "outstanding_cleanup_submissions.idempotency_key",
    "report_synthesis_requests.idempotency_key",
    "session_diagrams.idempotency_key",
    "session_summary_updates.idempotency_key",
    "session_work_summary_updates.idempotency_key",
    "sessions.external_session_id",
    "sessions.idempotency_key",
  ],
  "a code, date, calendar or counts the server writes from fixed values": [
    "agent_read_audit.tool",
    "agent_read_audit.outcome",
    "agent_read_audit.error_code",
    "agent_review_requests.failure_reason",
    "database_maintenance_runs.started_at",
    "database_maintenance_runs.completed_at",
    "database_maintenance_runs.backup_file_name",
    "knowledge.convention_withdrawal_json",
    "knowledge_candidates.overlaps_json",
    "project_data_import_audits.additions_json",
    "project_data_import_audits.skipped_json",
    "project_data_import_audits.conflicts_json",
    "project_data_import_audits.remapped_paths_json",
    "report_summaries.range_from",
    "report_summaries.range_to",
    "report_summaries.calendar_key",
    "report_summary_replacements.range_from",
    "report_summary_replacements.range_to",
    "report_summary_replacements.calendar_key",
    "report_synthesis_requests.range_from",
    "report_synthesis_requests.range_to",
    "report_synthesis_requests.time_zone",
    "report_synthesis_requests.calendar_json",
    "schema_migrations.name",
    "schema_migrations.applied_at",
    "schema_migrations.report",
  ],
  "from a caller, the working copy or the Web UI: a path, Git name or project setting matched against the working copy as given":
    [
      "projects.name",
      "projects.root_path",
      "projects.repository_url",
      "raw_snapshots.source_path",
      "sessions.commit_sha",
      "sessions.git_branch",
      "sessions.changed_files_json",
      "sessions.changed_file_changes_json",
    ],
  "a projection's rows, read from the record's own row and forgotten whole when it is redacted or restored": [
    "knowledge_applies.project_id",
    "knowledge_applies.status",
    "knowledge_page_state.project_id",
    "knowledge_page_state.requested_at",
    "knowledge_page_state.saved_at",
    "knowledge_page_waiting.project_id",
    "knowledge_page_waiting.at",
    "knowledge_waiting.project_id",
    "knowledge_waiting.own_session_id",
    "knowledge_waiting.project_name",
    "knowledge_waiting.root_path",
    "knowledge_waiting.patterns_json",
    "knowledge_waiting.latest_session_id",
    "knowledge_waiting.previous_session_id",
    "open_sessions.completed_at",
    "open_sessions.project_id",
    "open_sessions.session_id",
    "session_paths.path_key",
    "session_paths.project_id",
    "session_paths.stored_as",
    "session_paths.verification_status",
    "session_texts.completed_at",
    "session_texts.project_id",
    "session_texts.text_hash",
    "session_texts.voided_at",
  ],
  "a projection's bookkeeping: ids and cursors the server writes": [
    "projection_skips.project_id",
    "projection_state.owed_segments",
    "projection_walks.position",
  ],
  "the search index, rebuilt from the masked columns": [
    "search_chunks.doc_id",
    "search_chunks.project_id",
    "search_chunks.field",
    "search_chunks.heading",
    "search_chunks.content",
    "search_chunks.doc_date",
    "search_chunks.content_hash",
    "search_paths.project_id",
    "search_paths.basename",
    "search_paths.doc_date",
  ],
};

interface Column {
  name: string;
  type: string;
  pk: number;
}

/** Every TEXT column of the schema that nothing in the schema or the masked list accounts for. */
function unaccounted(db: DatabaseSync): string[] {
  const tables = (
    db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string; sql: string }>
  ).filter((table) => !/^(search_fts|session_text_(fts|terms))/.test(table.name));
  const found: string[] = [];
  for (const table of tables) {
    const keys = new Set(
      (db.prepare(`PRAGMA foreign_key_list(${table.name})`).all() as Array<{ from: string }>).map((key) => key.from),
    );
    const masked = new Set((REDACTED_TEXT_FIELDS as Record<string, readonly string[]>)[table.name] ?? []);
    const times = new Set(Object.keys((TIME_COLUMNS as Record<string, object>)[table.name] ?? {}));
    for (const column of db.prepare(`PRAGMA table_info(${table.name})`).all() as unknown as Column[]) {
      if (!/TEXT|^$/i.test(column.type)) continue;
      if (column.pk || keys.has(column.name) || masked.has(column.name) || times.has(column.name)) continue;
      const constrained =
        new RegExp(`CHECK\\s*\\([^)]*\\b${column.name}\\b\\s+(IN|IS|=|GLOB|LIKE)`, "i").test(table.sql) ||
        new RegExp(`\\b${column.name}\\b[^,]*CHECK`, "i").test(table.sql);
      if (!constrained) found.push(`${table.name}.${column.name}`);
    }
  }
  return found.sort();
}

describe("which stored text is masked", () => {
  const db = new DatabaseSync(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");

  it("accounts for every TEXT column of the schema: masked, a key, a time, constrained, or listed with a reason", () => {
    expect(unaccounted(db)).toEqual(Object.values(NOT_PROSE).flat().sort());
  });

  it("leaves text a caller supplies unmasked only where it is matched as given", () => {
    const fromCaller = Object.keys(NOT_PROSE).filter((holds) => holds.startsWith("from a caller"));
    expect(fromCaller).toHaveLength(2);
    for (const holds of fromCaller) expect(holds).toMatch(/matched against (.* )?as given$/);
    // The names a caller gives itself, and the version it gives its prompt, are text it writes.
    expect(REDACTED_TEXT_FIELDS.sessions).toEqual(expect.arrayContaining(["agent_client", "agent_model"]));
    expect(REDACTED_TEXT_FIELDS.agent_read_audit).toEqual(["agent_client"]);
    expect(REDACTED_TEXT_FIELDS.report_summaries).toEqual(
      expect.arrayContaining(["generated_by_agent", "generated_by_model", "prompt_version"]),
    );
    // Export and import mask the same columns of the tables they carry.
    for (const [table, fields] of Object.entries(REDACTABLE_FIELDS)) {
      expect(fields, table).toEqual((REDACTED_TEXT_FIELDS as Record<string, readonly string[]>)[table]);
    }
  });

  it("masks every column that holds a copy of masked text", () => {
    // The pages an Agent review ends with carry each page's title, which the page itself masks.
    expect(REDACTED_TEXT_FIELDS.agent_review_requests).toContain("completion_pages_json");
    for (const [table, fields] of Object.entries(REDACTED_TEXT_FIELDS)) {
      const columns = new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Column[]).map((column) => column.name),
      );
      for (const field of fields) expect(columns.has(field), `${table}.${field}`).toBe(true);
    }
  });
});
