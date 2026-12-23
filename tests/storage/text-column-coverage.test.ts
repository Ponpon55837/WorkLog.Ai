// Every portable TEXT column is masked, a key, a time (*_at), held to fixed values by a CHECK, or listed below with a reason.
// Text a caller writes is masked; the exception is a value the server only compares, as given, with something outside
// the row: the caller's next request (a key) or the working copy (a path, a Git name).
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { REDACTED_TEXT_FIELDS } from "../../packages/storage/src/database-redaction.js";
import { REDACTABLE_FIELDS } from "../../packages/storage/src/project-data-export.js";

const KEPT_AS_WRITTEN: Readonly<Record<string, readonly string[]>> = {
  "an id, or a list of ids, of rows of this database": [
    "agent_review_request_items.item_id",
    "agent_review_request_items.source_session_id",
    "agent_review_request_items.submission_id",
    "attention_preferences.source_id",
    "knowledge.last_confirmed_session_id",
    "knowledge.supersedes_id",
    "knowledge_candidate_requests.source_session_ids_json",
    "knowledge_pages.covered_through_session_id",
    "metadata_backfill_requests.source_session_ids_json",
    "outstanding_item_events.actor_session_id",
    "report_summaries.source_session_ids_json",
    "report_synthesis_requests.source_session_ids_json",
    "void_audit.session_id",
    "void_audit.target_id",
  ],
  "a hash, fingerprint or revision the server computes": [
    "agent_review_request_items.fingerprint",
    "agent_review_submissions.payload_hash",
    "attention_preferences.source_revision",
    "outstanding_cleanup_proposal_evidence.session_fingerprint",
    "outstanding_cleanup_request_items.source_fingerprint",
    "outstanding_cleanup_submissions.payload_hash",
  ],
  "a date": [
    "attention_preferences.snoozed_until",
    "knowledge_pages.sourced_through",
    "report_summaries.range_from",
    "report_summaries.range_to",
    "report_synthesis_requests.range_from",
    "report_synthesis_requests.range_to",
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
  "from a caller, the working copy or the Web UI: a path, Git name or project setting matched against the working copy as given":
    [
      "projects.name",
      "projects.repository_url",
      "projects.root_path",
      "raw_snapshots.source_path",
      "sessions.changed_file_changes_json",
      "sessions.changed_files_json",
      "sessions.commit_sha",
      "sessions.git_branch",
    ],
  "written by the server from fixed values and ids; only a hand-edited import file can put other text here": [
    "agent_review_requests.failure_reason",
    "knowledge.convention_withdrawal_json",
    "knowledge_candidates.overlaps_json",
  ],
};

interface Column {
  name: string;
  type: string;
  pk: number;
}

const db = new DatabaseSync(":memory:");
initializeWorkIntelligenceDatabase(db, ":memory:");

function textColumns(table: (typeof PROJECT_DATA_TABLES)[number]): Column[] {
  const portable = new Set<string>(projectDataExportTableColumns[table]);
  return (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Column[]).filter(
    (column) => portable.has(column.name) && /TEXT|^$/i.test(column.type),
  );
}

function unaccounted(): string[] {
  return PROJECT_DATA_TABLES.flatMap((table) => {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as {
      sql: string;
    };
    const keys = new Set(
      (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ from: string }>).map((key) => key.from),
    );
    const masked = new Set(REDACTABLE_FIELDS[table] ?? []);
    return textColumns(table)
      .filter(({ name, pk }) => !pk && !keys.has(name) && !masked.has(name) && !name.endsWith("_at"))
      .filter(({ name }) => !new RegExp(`CHECK\\s*\\([^)]*\\b${name}\\b\\s*(IN\\s*\\(|=\\s*')`, "i").test(sql))
      .map(({ name }) => `${table}.${name}`);
  }).sort();
}

describe("which portable text is masked", () => {
  it("accounts for every portable TEXT column: masked, a key, a time, constrained, or listed with a reason", () => {
    expect(unaccounted()).toEqual(Object.values(KEPT_AS_WRITTEN).flat().sort());
  });

  it("lists only portable TEXT columns as masked", () => {
    for (const [table, fields] of Object.entries(REDACTABLE_FIELDS)) {
      const columns = new Set(textColumns(table as (typeof PROJECT_DATA_TABLES)[number]).map((column) => column.name));
      expect(
        fields.filter((field) => !columns.has(field)),
        table,
      ).toEqual([]);
    }
  });

  it("uses one list for export, both imports and db:redact", () => {
    expect(REDACTED_TEXT_FIELDS).toBe(REDACTABLE_FIELDS);
  });
});
