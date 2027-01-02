import { ATTENTION_INDEXES } from "./query/attention-index-sql.js";
import { CONFIRMED_CONVENTION_SQL } from "./query/knowledge-index-sql.js";
import {
  indexedVerificationSql,
  LENGTH_CLASS_SQL,
  LONG_SESSION_SQL,
  UPDATED_LATER_SQL,
} from "./query/session-index-sql.js";

export const DATABASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('unregistered', 'tracked', 'paused', 'ignored')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_ingested_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  external_session_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  work_summary_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status = 'finalized'),
  execution_status TEXT NOT NULL DEFAULT 'completed' CHECK (execution_status = 'completed'),
  completed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  commit_sha TEXT,
  git_branch TEXT,
  changed_files_json TEXT NOT NULL DEFAULT '[]',
  changed_files_provenance_json TEXT NOT NULL DEFAULT '[]',
  changed_file_changes_json TEXT NOT NULL DEFAULT '[]',
  verification_json TEXT
);

CREATE TABLE IF NOT EXISTS work_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('planning', 'execution', 'verification', 'closing', 'note', 'finalized')),
  summary TEXT NOT NULL,
  details_json TEXT,
  occurred_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS raw_snapshots (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind = 'handoff'),
  source_path TEXT,
  content TEXT NOT NULL,
  captured_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evidence (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  reference TEXT NOT NULL,
  summary TEXT,
  captured_at TEXT NOT NULL,
  UNIQUE(session_id, kind, reference)
);

CREATE TABLE IF NOT EXISTS knowledge (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('decision', 'pattern', 'gotcha', 'procedure', 'skill')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  references_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS knowledge_audit (
  id TEXT PRIMARY KEY,
  knowledge_id TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'archived', 'restored')),
  before_json TEXT,
  after_json TEXT NOT NULL,
  changed_fields_json TEXT NOT NULL DEFAULT '[]',
  occurred_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS report_synthesis_requests (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('all', 'project')),
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  period TEXT NOT NULL CHECK (period IN ('day', 'week', 'month', 'quarter', 'year', 'custom')),
  range_from TEXT NOT NULL,
  range_to TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
  requested_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  failure_reason TEXT,
  source_session_ids_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS report_summaries (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES report_synthesis_requests(id) ON DELETE CASCADE,
  period TEXT NOT NULL CHECK (period IN ('day', 'week', 'month', 'quarter', 'year', 'custom')),
  range_from TEXT NOT NULL,
  range_to TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  executive_summary TEXT NOT NULL,
  themes_json TEXT NOT NULL DEFAULT '[]',
  highlights_json TEXT NOT NULL DEFAULT '[]',
  verification_json TEXT NOT NULL DEFAULT '[]',
  comparison_json TEXT NOT NULL DEFAULT '[]',
  risks_json TEXT NOT NULL DEFAULT '[]',
  decisions_json TEXT NOT NULL DEFAULT '[]',
  next_steps_json TEXT NOT NULL DEFAULT '[]',
  source_session_ids_json TEXT NOT NULL DEFAULT '[]',
  generated_by_agent TEXT NOT NULL,
  generated_by_model TEXT,
  prompt_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  is_current INTEGER NOT NULL DEFAULT 1 CHECK (is_current IN (0, 1))
);

CREATE TABLE IF NOT EXISTS metadata_backfill_requests (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('all', 'project')),
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
  requested_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  failure_reason TEXT,
  source_session_ids_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS session_summary_updates (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('replace', 'append')),
  summary TEXT NOT NULL,
  previous_summary TEXT NOT NULL,
  resulting_summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_work_summary_updates (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('replace', 'patch')),
  work_summary_json TEXT NOT NULL,
  previous_work_summary_json TEXT NOT NULL DEFAULT '{}',
  resulting_work_summary_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);
-- idx_sessions_project_completed, made here up to schema 62, is dropped by migration 63 (see there).
-- idx_sessions_completed, made here up to schema 82, is dropped by migration 83 (see there).
-- Migration 55 rebuilds idx_knowledge_audit_knowledge_occurred on (knowledge_id, occurred_at DESC, sequence DESC,
-- walk_seq DESC); this is the form a fresh database starts from.
CREATE INDEX IF NOT EXISTS idx_events_session_occurred ON work_events(session_id, occurred_at ASC);
-- Context decisions now come from workSummary.decisions; drop the old note/closing event index.
DROP INDEX IF EXISTS idx_events_decisions_occurred;
CREATE INDEX IF NOT EXISTS idx_snapshots_session ON raw_snapshots(session_id);
CREATE INDEX IF NOT EXISTS idx_evidence_session_captured ON evidence(session_id, captured_at ASC);
CREATE INDEX IF NOT EXISTS idx_knowledge_project_updated ON knowledge(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_session_updated ON knowledge(session_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_audit_knowledge_occurred ON knowledge_audit(knowledge_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_report_synthesis_requests_status ON report_synthesis_requests(status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_synthesis_requests_scope ON report_synthesis_requests(project_id, period, range_from, range_to, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_summaries_request_created ON report_summaries(request_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_metadata_backfill_requests_status ON metadata_backfill_requests(status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_metadata_backfill_requests_scope ON metadata_backfill_requests(project_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_session_summary_updates_session ON session_summary_updates(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_session_work_summary_updates_session ON session_work_summary_updates(session_id, created_at DESC);
`;

/**
 * The indexes a read names with `INDEXED BY`, each with its table and either its form after the last migration or, for
 * the index SQLite makes for a table's PRIMARY KEY or UNIQUE constraint, its origin (`"pk"` or `"u"`). A statement that
 * names a missing index fails instead of reading another way, so the open-time check of the base schema's objects
 * (`schemaObjectsCurrent`) checks these too, from the one `sqlite_master` read it already makes: a created index by name
 * and definition, a constraint index by name and its origin in `pragma_index_list`. The migration path puts back a
 * created index that is missing or in another form (a base-schema index comes back from the base schema in its first
 * form, before the migration that rebuilt it). A constraint index cannot be dropped and keeps its name unless its table
 * is rebuilt with other constraints, so it is never put back: a file without it is refused. A migration that changes one of these changes its entry here. Reads
 * name them only through `throughIndex`, so a name outside this list does not compile; `session-list-plans.test.ts`
 * checks that a fresh and an upgraded database have exactly these, that each created index is put back after it is
 * dropped, and that no product statement names an index another way.
 */
export const NAMED_READ_INDEXES = {
  idx_sessions_walk_place: {
    table: "sessions",
    sql: "CREATE INDEX idx_sessions_walk_place ON sessions(walk_seq, voided_at, project_id, completed_at, id)",
  },
  // Partial: a comparison with a bound key implies its condition.
  idx_sessions_first_key: {
    table: "sessions",
    sql: `CREATE INDEX idx_sessions_first_key ON sessions(project_id, first_idempotency_key)
        WHERE first_idempotency_key IS NOT NULL`,
  },
  idx_deletion_record_key: {
    table: "deletion_record",
    sql: "CREATE INDEX idx_deletion_record_key ON deletion_record(key_hash) WHERE key_hash IS NOT NULL",
  },
  idx_session_paths_key: {
    table: "session_paths",
    sql: "CREATE INDEX idx_session_paths_key ON session_paths(key_hash, counted, completed_at)",
  },
  idx_session_paths_spelling: {
    table: "session_paths",
    // The rows whose name is not the key itself: a common file has many rows, and a rare spelling of it is one seek.
    sql: `CREATE INDEX idx_session_paths_spelling ON session_paths(key_hash, id & 31)
        WHERE folded_key IS NOT NULL OR stored_as IS NOT NULL`,
  },
  idx_path_stats_rank: {
    table: "path_stats",
    // Ascending and read backwards: paths arrive in time order, and a descending key would split each page in half.
    sql: `CREATE INDEX idx_path_stats_rank
        ON path_stats(project, session_count, failed_count, last_changed_at, path_key DESC)`,
  },
  idx_agent_review_items_effective: {
    table: "agent_review_request_items",
    sql: `CREATE INDEX idx_agent_review_items_effective
      ON agent_review_request_items(project_id, item_kind, item_id, decided_at DESC, decision_sequence DESC, id DESC)
      WHERE outcome = 'applied' AND overturned_at IS NULL`,
  },
  idx_report_synthesis_requests_scope: {
    table: "report_synthesis_requests",
    // A group of requests (`REPORT_GROUP_COLUMNS`) in its order: the later requests of one are one range.
    sql: `CREATE INDEX idx_report_synthesis_requests_scope
        ON report_synthesis_requests(project_id, period, range_from, range_to, calendar_key, requested_at, id)`,
  },
  idx_agent_read_audit_records_record: {
    table: "agent_read_audit_records",
    sql: "CREATE INDEX idx_agent_read_audit_records_record ON agent_read_audit_records(record_type, record_id)",
  },
  idx_knowledge_candidate_requests_project: {
    table: "knowledge_candidate_requests",
    sql: "CREATE INDEX idx_knowledge_candidate_requests_project ON knowledge_candidate_requests(project_id, status, requested_at DESC)",
  },
  idx_knowledge_candidate_requests_processing: {
    table: "knowledge_candidate_requests",
    sql: "CREATE INDEX idx_knowledge_candidate_requests_processing ON knowledge_candidate_requests(started_at) WHERE status = 'processing'",
  },
  idx_knowledge_pages_project_slug: {
    table: "knowledge_pages",
    sql: "CREATE UNIQUE INDEX idx_knowledge_pages_project_slug ON knowledge_pages(project_id, slug)",
  },
  // The pending requests of a page (`answered_by IS NULL`) lie together in time order, apart from every answered one.
  idx_knowledge_page_update_requests_page: {
    table: "knowledge_page_update_requests",
    sql: `CREATE INDEX idx_knowledge_page_update_requests_page
        ON knowledge_page_update_requests(page_id, answered_by, requested_at, id)`,
  },
  // The pending requests of a project, page by page.
  idx_knowledge_page_update_requests_project: {
    table: "knowledge_page_update_requests",
    sql: `CREATE INDEX idx_knowledge_page_update_requests_project
        ON knowledge_page_update_requests(project_id, answered_by, page_id, requested_at)`,
  },
  idx_report_synthesis_requests_status: {
    table: "report_synthesis_requests",
    sql: "CREATE INDEX idx_report_synthesis_requests_status ON report_synthesis_requests(status, requested_at DESC)",
  },
  idx_report_synthesis_requests_list: {
    table: "report_synthesis_requests",
    sql: `CREATE INDEX idx_report_synthesis_requests_list
        ON report_synthesis_requests(project_id, status, requested_at DESC, walk_seq DESC)`,
  },
  idx_metadata_backfill_requests_scope: {
    table: "metadata_backfill_requests",
    sql: `CREATE INDEX idx_metadata_backfill_requests_scope
        ON metadata_backfill_requests(project_id, status, requested_at DESC, walk_seq DESC)`,
  },
  idx_metadata_backfill_requests_status: {
    table: "metadata_backfill_requests",
    sql: "CREATE INDEX idx_metadata_backfill_requests_status ON metadata_backfill_requests(status, requested_at DESC)",
  },
  idx_agent_review_items_overturned: {
    table: "agent_review_request_items",
    sql: `CREATE INDEX idx_agent_review_items_overturned ON agent_review_request_items(project_id, item_kind, item_id)
        WHERE overturned_at IS NOT NULL`,
  },
  idx_agent_review_items_project_kind_decided: {
    table: "agent_review_request_items",
    sql: `CREATE INDEX idx_agent_review_items_project_kind_decided
      ON agent_review_request_items(project_id, item_kind, decided_at DESC, walk_seq DESC)`,
  },
  idx_knowledge_page_versions_list: {
    table: "knowledge_page_versions",
    sql: `CREATE INDEX idx_knowledge_page_versions_list
      ON knowledge_page_versions(page_id, version DESC, walk_seq DESC, id, title, author, created_at)`,
  },
  idx_knowledge_feedback_knowledge_occurred_walk: {
    table: "knowledge_feedback",
    sql: `CREATE INDEX idx_knowledge_feedback_knowledge_occurred_walk
      ON knowledge_feedback(knowledge_id, occurred_at DESC, walk_seq DESC)`,
  },
  idx_sessions_project_voided_completed: {
    table: "sessions",
    // The last column is the verification state, so a count per state reads only the rows it does not tell.
    sql: `CREATE INDEX idx_sessions_project_voided_completed ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC, ${indexedVerificationSql("verification_json")})`,
  },
  idx_sessions_long_completed: {
    table: "sessions",
    // Partial: a statement that names it states `LONG_SESSION_SQL`, and seeks one length class (`LENGTH_CLASS_SQL`).
    sql: `CREATE INDEX idx_sessions_long_completed ON sessions(project_id, ${LENGTH_CLASS_SQL("")}, completed_at DESC, walk_seq DESC, started_at)
        WHERE ${LONG_SESSION_SQL("")}`,
  },
  // Partial: a statement that names it states `voided_at IS NULL`. The last column tells which are in progress.
  idx_sessions_readable: {
    table: "sessions",
    sql: `CREATE INDEX idx_sessions_readable ON sessions(project_id, completed_at, id, receipt_revision, ${indexedVerificationSql("verification_json")})
        WHERE voided_at IS NULL`,
  },
  // Partial: a statement that names it states `UPDATED_LATER_SQL`.
  idx_sessions_updated_later: {
    table: "sessions",
    sql: `CREATE INDEX idx_sessions_updated_later ON sessions(project_id, updated_at, completed_at)
        WHERE ${UPDATED_LATER_SQL("")}`,
  },
  idx_knowledge_pages_project_walk: {
    table: "knowledge_pages",
    sql: "CREATE INDEX idx_knowledge_pages_project_walk ON knowledge_pages(project_id, walk_seq, id)",
  },
  idx_knowledge_page_state_seen: {
    table: "knowledge_page_state",
    sql: "CREATE INDEX idx_knowledge_page_state_seen ON knowledge_page_state(project, seen)",
  },
  idx_knowledge_page_state_project_saved: {
    table: "knowledge_page_state",
    sql: "CREATE INDEX idx_knowledge_page_state_project_saved ON knowledge_page_state(project, saved_at)",
  },
  idx_knowledge_page_state_saved: {
    table: "knowledge_page_state",
    sql: "CREATE INDEX idx_knowledge_page_state_saved ON knowledge_page_state(saved_at)",
  },
  idx_knowledge_page_state_project_waiting: {
    table: "knowledge_page_state",
    sql: `CREATE INDEX idx_knowledge_page_state_project_waiting ON knowledge_page_state(project, reason, at)
        WHERE reason IS NOT NULL`,
  },
  idx_knowledge_page_state_waiting: {
    table: "knowledge_page_state",
    sql: `CREATE INDEX idx_knowledge_page_state_waiting ON knowledge_page_state(reason, at)
        WHERE reason IS NOT NULL`,
  },
  sqlite_autoindex_knowledge_page_state_1: { table: "knowledge_page_state", origin: "u" },
  idx_knowledge_page_sources_session: {
    table: "knowledge_page_sources",
    sql: "CREATE INDEX idx_knowledge_page_sources_session ON knowledge_page_sources(session_id, page_id)",
  },
  idx_sessions_id_project: {
    table: "sessions",
    sql: "CREATE UNIQUE INDEX idx_sessions_id_project ON sessions(id, project_id)",
  },
  // Partial: a statement that names it states `receipt_revision > 0` as a literal (a bound value fails at prepare).
  idx_sessions_project_receipt: {
    table: "sessions",
    sql: "CREATE INDEX idx_sessions_project_receipt ON sessions(project_id, receipt_revision) WHERE receipt_revision > 0",
  },
  idx_outstanding_items_session: {
    table: "outstanding_items",
    sql: `CREATE INDEX idx_outstanding_items_session
        ON outstanding_items(source_session_id, position, id)`,
  },
  // Partial: a statement that names it states `source = 'agent' AND from_status = 'pending'` as literals.
  idx_outstanding_item_events_actor: {
    table: "outstanding_item_events",
    sql: `CREATE INDEX idx_outstanding_item_events_actor ON outstanding_item_events(actor_session_id, to_status, created_at, id)
        WHERE source = 'agent' AND from_status = 'pending'`,
  },
  // The child key of an event's foreign key to the cleanup verdict it applied (migration 66).
  idx_outstanding_item_events_cleanup_proposal: {
    table: "outstanding_item_events",
    sql: `CREATE INDEX idx_outstanding_item_events_cleanup_proposal ON outstanding_item_events(cleanup_proposal_id)
        WHERE cleanup_proposal_id IS NOT NULL`,
  },
  idx_outstanding_cleanup_requests_date: {
    table: "outstanding_cleanup_requests",
    sql: `CREATE INDEX idx_outstanding_cleanup_requests_date
        ON outstanding_cleanup_requests(project_id, requested_at DESC, walk_seq DESC)`,
  },
  // Partial and unique: a project has at most one open cleanup request. A statement that names it states the index's
  // WHERE clause as written here (`OPEN_CLEANUP_REQUEST`, outstanding-cleanup-requests.ts).
  idx_outstanding_cleanup_active_project: {
    table: "outstanding_cleanup_requests",
    sql: `CREATE UNIQUE INDEX idx_outstanding_cleanup_active_project ON outstanding_cleanup_requests(project_id)
        WHERE status IN ('pending', 'awaiting_review')`,
  },
  idx_outstanding_cleanup_items_page: {
    table: "outstanding_cleanup_request_items",
    sql: "CREATE INDEX idx_outstanding_cleanup_items_page ON outstanding_cleanup_request_items(request_id, position)",
  },
  idx_outstanding_cleanup_proposals_review: {
    table: "outstanding_cleanup_proposals",
    sql: "CREATE INDEX idx_outstanding_cleanup_proposals_review ON outstanding_cleanup_proposals(request_id, review_status, created_at, id)",
  },
  // The child key of the evidence's foreign key to its Session (migration 66): the Session deletion's cascade and its
  // pending-cleanup check seek it.
  idx_outstanding_cleanup_evidence_session: {
    table: "outstanding_cleanup_proposal_evidence",
    sql: "CREATE INDEX idx_outstanding_cleanup_evidence_session ON outstanding_cleanup_proposal_evidence(session_id, project_id)",
  },
  idx_outstanding_cleanup_evidence_proposal: {
    table: "outstanding_cleanup_proposal_evidence",
    sql: "CREATE INDEX idx_outstanding_cleanup_evidence_proposal ON outstanding_cleanup_proposal_evidence(proposal_id, session_id)",
  },
  // A project's changed paths, the newest first (migration 84).
  idx_path_stats_newest: {
    table: "path_stats",
    sql: "CREATE INDEX idx_path_stats_newest ON path_stats(project, last_changed_at)",
  },
  // The Knowledge that hold a Session, and through `previous_at` those it alone made stale (migration 84).
  idx_knowledge_waiting_latest_session: {
    table: "knowledge_waiting",
    sql: `CREATE INDEX idx_knowledge_waiting_latest_session ON knowledge_waiting(latest_walk_seq, previous_at)
      WHERE latest_walk_seq IS NOT NULL`,
  },
  idx_knowledge_waiting_previous_session: {
    table: "knowledge_waiting",
    sql: `CREATE INDEX idx_knowledge_waiting_previous_session ON knowledge_waiting(previous_walk_seq)
      WHERE previous_walk_seq IS NOT NULL`,
  },
  // What waits for a person, in the order it is listed (migration 84).
  idx_knowledge_waiting_reason: {
    table: "knowledge_waiting",
    sql: `CREATE INDEX idx_knowledge_waiting_reason ON knowledge_waiting(project, reason, at)
      WHERE reason IS NOT NULL`,
  },
  idx_knowledge_waiting_context: {
    table: "knowledge_waiting",
    sql: "CREATE INDEX idx_knowledge_waiting_context ON knowledge_waiting(project, context)",
  },
  sqlite_autoindex_knowledge_waiting_1: { table: "knowledge_waiting", origin: "u" },
  // The Knowledge whose appliesTo may cover a path (migration 80); the primary key it carries holds the Knowledge id.
  idx_knowledge_applies_key: {
    table: "knowledge_applies",
    sql: "CREATE INDEX idx_knowledge_applies_key ON knowledge_applies(key_hash, status, project)",
  },
  idx_knowledge_project_status_updated_walk: {
    table: "knowledge",
    sql: "CREATE INDEX idx_knowledge_project_status_updated_walk ON knowledge(project_id, status, updated_at DESC, walk_seq DESC)",
  },
  // Partial: a statement that names it states `CONFIRMED_CONVENTION_SQL`.
  idx_knowledge_conventions: {
    table: "knowledge",
    sql: `CREATE INDEX idx_knowledge_conventions ON knowledge(project_id, convention_confirmed_at, id)
        WHERE ${CONFIRMED_CONVENTION_SQL("")}`,
  },
  idx_sessions_commit_sha: {
    table: "sessions",
    sql: "CREATE INDEX idx_sessions_commit_sha ON sessions(commit_sha)",
  },
  idx_outstanding_items_project_status: {
    table: "outstanding_items",
    sql: `CREATE INDEX idx_outstanding_items_project_status
        ON outstanding_items(project_id, status, source_session_id, position)`,
  },
  idx_outstanding_items_project_status_walk: {
    table: "outstanding_items",
    sql: "CREATE INDEX idx_outstanding_items_project_status_walk ON outstanding_items(project_id, status, walk_seq)",
  },
  ux_sessions_walk_seq: {
    table: "sessions",
    sql: "CREATE UNIQUE INDEX ux_sessions_walk_seq ON sessions(walk_seq)",
  },
  ux_projects_walk_seq: {
    table: "projects",
    sql: "CREATE UNIQUE INDEX ux_projects_walk_seq ON projects(walk_seq)",
  },
  ux_knowledge_walk_seq: {
    table: "knowledge",
    sql: "CREATE UNIQUE INDEX ux_knowledge_walk_seq ON knowledge(walk_seq)",
  },
  idx_projects_status_updated: {
    table: "projects",
    sql: "CREATE INDEX idx_projects_status_updated ON projects(status, updated_at DESC, name)",
  },
  idx_projects_status_id: {
    table: "projects",
    sql: "CREATE INDEX idx_projects_status_id ON projects(status, id)",
  },
  idx_session_links_from_walk: {
    table: "session_links",
    sql: `CREATE INDEX idx_session_links_from_walk ON session_links(session_id, relation, walk_seq) WHERE removed_at IS NULL`,
  },
  idx_session_links_to_walk: {
    table: "session_links",
    sql: `CREATE INDEX idx_session_links_to_walk ON session_links(related_session_id, relation, walk_seq)
        WHERE removed_at IS NULL`,
  },
  idx_session_links_pair: {
    table: "session_links",
    sql: `CREATE UNIQUE INDEX idx_session_links_pair
      ON session_links(min(session_id, related_session_id), max(session_id, related_session_id))`,
  },
  idx_knowledge_session_active: {
    table: "knowledge",
    sql: `CREATE INDEX idx_knowledge_session_active ON knowledge(session_id, updated_at DESC, walk_seq DESC)
        WHERE status = 'active'`,
  },
  idx_evidence_session_live: {
    table: "evidence",
    sql: `CREATE INDEX idx_evidence_session_live ON evidence(session_id, captured_at, walk_seq) WHERE voided_at IS NULL`,
  },
  idx_knowledge_project_unattached: {
    table: "knowledge",
    sql: `CREATE INDEX idx_knowledge_project_unattached ON knowledge(project_id, updated_at DESC, walk_seq DESC)
        WHERE status = 'active' AND session_id IS NULL`,
  },
  idx_sessions_project_voided_walk: {
    table: "sessions",
    sql: `CREATE INDEX idx_sessions_project_voided_walk ON sessions(project_id, walk_seq DESC) WHERE voided_at IS NOT NULL`,
  },
  idx_sessions_project_voided_only: {
    table: "sessions",
    sql: `CREATE INDEX idx_sessions_project_voided_only ON sessions(project_id, completed_at DESC, walk_seq DESC)
      WHERE voided_at IS NOT NULL`,
  },
  idx_events_session_occurred: {
    table: "work_events",
    sql: "CREATE INDEX idx_events_session_occurred ON work_events(session_id, occurred_at ASC)",
  },
  idx_snapshots_session_captured: {
    table: "raw_snapshots",
    sql: "CREATE INDEX idx_snapshots_session_captured ON raw_snapshots(session_id, captured_at)",
  },
  idx_agent_review_requests_date: {
    table: "agent_review_requests",
    sql: "CREATE INDEX idx_agent_review_requests_date ON agent_review_requests(project_id, requested_at, id)",
  },
  idx_agent_review_requests_open_project: {
    table: "agent_review_requests",
    sql: `CREATE UNIQUE INDEX idx_agent_review_requests_open_project ON agent_review_requests(project_id)
        WHERE status IN ('pending', 'processing', 'failed')`,
  },
  idx_report_summaries_created: {
    table: "report_summaries",
    sql: "CREATE INDEX idx_report_summaries_created ON report_summaries(created_at DESC, id DESC)",
  },
  idx_report_summaries_project_created: {
    table: "report_summaries",
    sql: "CREATE INDEX idx_report_summaries_project_created ON report_summaries(project_id, created_at DESC, id DESC)",
  },
  idx_report_summary_replacements_group: {
    table: "report_summary_replacements",
    sql: `CREATE INDEX idx_report_summary_replacements_group
        ON report_summary_replacements(project_id, period, range_from, range_to, calendar_key)`,
  },
  idx_report_summaries_request_created: {
    table: "report_summaries",
    sql: "CREATE INDEX idx_report_summaries_request_created ON report_summaries(request_id, created_at DESC)",
  },
  idx_session_decisions_agent_reviewed: {
    table: "session_decisions",
    sql: `CREATE INDEX idx_session_decisions_agent_reviewed ON session_decisions(project_id, reviewed_by, reviewed_at)
        WHERE origin = 'agent_autonomous'`,
  },
  idx_session_decisions_pending_project: {
    table: "session_decisions",
    sql: "CREATE INDEX idx_session_decisions_pending_project ON session_decisions(project_id, review_status, session_id) WHERE origin = 'agent_autonomous'",
  },
  idx_sessions_project_completed_walk: {
    table: "sessions",
    sql: "CREATE INDEX idx_sessions_project_completed_walk ON sessions(project_id, completed_at DESC, walk_seq DESC)",
  },
  idx_sessions_agent_client_project: {
    table: "sessions",
    sql: `CREATE INDEX idx_sessions_agent_client_project
      ON sessions(agent_client, project_id, (voided_at IS NULL), completed_at DESC, walk_seq DESC)`,
  },
  // The child key of a candidate's foreign key to the Session it came from (migration 66).
  idx_knowledge_candidates_session: {
    table: "knowledge_candidates",
    sql: "CREATE INDEX idx_knowledge_candidates_session ON knowledge_candidates(session_id) WHERE session_id IS NOT NULL",
  },
  idx_knowledge_candidates_project_status: {
    table: "knowledge_candidates",
    sql: "CREATE INDEX idx_knowledge_candidates_project_status ON knowledge_candidates(project_id, status, created_at DESC, walk_seq DESC)",
  },
  idx_knowledge_candidates_project_status_decided: {
    table: "knowledge_candidates",
    sql: "CREATE INDEX idx_knowledge_candidates_project_status_decided ON knowledge_candidates(project_id, status, decided_at DESC, walk_seq DESC)",
  },
  idx_knowledge_candidates_reviewed_by: {
    table: "knowledge_candidates",
    sql: "CREATE INDEX idx_knowledge_candidates_reviewed_by ON knowledge_candidates(project_id, reviewed_by, decided_at DESC, walk_seq DESC)",
  },
  idx_agent_read_audit_project: {
    table: "agent_read_audit",
    sql: "CREATE INDEX idx_agent_read_audit_project ON agent_read_audit(project_id, created_at)",
  },
  idx_knowledge_feedback_against: {
    table: "knowledge_feedback",
    sql: "CREATE INDEX idx_knowledge_feedback_against ON knowledge_feedback(knowledge_id, session_id) WHERE kind = 'contradicted' AND reversed_at IS NULL",
  },
  idx_knowledge_feedback_person: {
    table: "knowledge_feedback",
    sql: "CREATE UNIQUE INDEX idx_knowledge_feedback_person ON knowledge_feedback(knowledge_id, occurred_at) WHERE session_id IS NULL",
  },
  idx_knowledge_feedback_session: {
    table: "knowledge_feedback",
    sql: "CREATE UNIQUE INDEX idx_knowledge_feedback_session ON knowledge_feedback(knowledge_id, session_id, kind) WHERE session_id IS NOT NULL",
  },
  idx_knowledge_project_created_walk: {
    table: "knowledge",
    sql: "CREATE INDEX idx_knowledge_project_created_walk ON knowledge(project_id, created_at DESC, walk_seq DESC)",
  },
  idx_knowledge_feedback_project_occurred_walk: {
    table: "knowledge_feedback",
    sql: "CREATE INDEX idx_knowledge_feedback_project_occurred_walk ON knowledge_feedback(project_id, occurred_at DESC, walk_seq DESC)",
  },
  idx_knowledge_project_superseding: {
    table: "knowledge",
    sql: "CREATE INDEX idx_knowledge_project_superseding ON knowledge(project_id, created_at DESC, walk_seq DESC) WHERE supersedes_id IS NOT NULL",
  },
  idx_search_raw_chunks_hash: {
    table: "search_raw_chunks",
    sql: "CREATE INDEX idx_search_raw_chunks_hash ON search_raw_chunks(content_hash)",
  },
  idx_knowledge_feedback_session_occurred: {
    table: "knowledge_feedback",
    sql: `CREATE INDEX idx_knowledge_feedback_session_occurred ON knowledge_feedback(session_id, occurred_at DESC)
        WHERE session_id IS NOT NULL`,
  },
  idx_knowledge_supersedes: {
    table: "knowledge",
    sql: "CREATE INDEX idx_knowledge_supersedes ON knowledge(supersedes_id) WHERE supersedes_id IS NOT NULL",
  },
  idx_agent_read_audit_created: {
    table: "agent_read_audit",
    sql: "CREATE INDEX idx_agent_read_audit_created ON agent_read_audit(created_at)",
  },
  idx_agent_read_audit_client_project: {
    table: "agent_read_audit",
    sql: "CREATE INDEX idx_agent_read_audit_client_project ON agent_read_audit(agent_client, project_id)",
  },
  idx_evidence_session_captured: {
    table: "evidence",
    sql: "CREATE INDEX idx_evidence_session_captured ON evidence(session_id, captured_at ASC)",
  },
  idx_knowledge_session_updated: {
    table: "knowledge",
    sql: "CREATE INDEX idx_knowledge_session_updated ON knowledge(session_id, updated_at DESC)",
  },
  idx_knowledge_audit_knowledge_occurred: {
    table: "knowledge_audit",
    sql: `CREATE INDEX idx_knowledge_audit_knowledge_occurred
      ON knowledge_audit(knowledge_id, occurred_at DESC, sequence DESC, walk_seq DESC)`,
  },
  idx_session_decisions_session_position: {
    table: "session_decisions",
    sql: "CREATE UNIQUE INDEX idx_session_decisions_session_position ON session_decisions(session_id, position)",
  },
  idx_session_diagrams_session: {
    table: "session_diagrams",
    sql: "CREATE INDEX idx_session_diagrams_session ON session_diagrams(session_id, created_at)",
  },
  idx_session_verification_updates_session: {
    table: "session_verification_updates",
    sql: "CREATE INDEX idx_session_verification_updates_session ON session_verification_updates(session_id, created_at DESC)",
  },
  // By the target: an import of 1.7 did not check that a Session's void row names that Session in `session_id` too.
  idx_void_audit_target: {
    table: "void_audit",
    sql: `CREATE INDEX idx_void_audit_target ON void_audit(target_id, occurred_at) WHERE target_type = 'session'`,
  },
  idx_void_audit_session: {
    table: "void_audit",
    sql: "CREATE INDEX idx_void_audit_session ON void_audit(session_id, occurred_at DESC)",
  },
  sqlite_autoindex_knowledge_1: { table: "knowledge", origin: "pk" },
  sqlite_autoindex_knowledge_2: { table: "knowledge", origin: "u" },
  sqlite_autoindex_evidence_1: { table: "evidence", origin: "pk" },
  sqlite_autoindex_outstanding_items_1: { table: "outstanding_items", origin: "pk" },
  sqlite_autoindex_outstanding_cleanup_requests_1: { table: "outstanding_cleanup_requests", origin: "pk" },
  sqlite_autoindex_outstanding_cleanup_proposals_1: { table: "outstanding_cleanup_proposals", origin: "pk" },
  sqlite_autoindex_outstanding_cleanup_request_items_1: { table: "outstanding_cleanup_request_items", origin: "pk" },
  sqlite_autoindex_outstanding_cleanup_request_items_2: { table: "outstanding_cleanup_request_items", origin: "u" },
  sqlite_autoindex_outstanding_cleanup_request_items_3: { table: "outstanding_cleanup_request_items", origin: "u" },
  sqlite_autoindex_knowledge_candidates_1: { table: "knowledge_candidates", origin: "pk" },
  sqlite_autoindex_knowledge_pages_1: { table: "knowledge_pages", origin: "pk" },
  sqlite_autoindex_session_decisions_1: { table: "session_decisions", origin: "pk" },
  sqlite_autoindex_agent_read_audit_records_1: { table: "agent_read_audit_records", origin: "pk" },
  sqlite_autoindex_agent_read_audit_1: { table: "agent_read_audit", origin: "pk" },
  sqlite_autoindex_report_presentations_2: { table: "report_presentations", origin: "u" },
  sqlite_autoindex_report_summaries_1: { table: "report_summaries", origin: "pk" },
  sqlite_autoindex_report_synthesis_requests_1: { table: "report_synthesis_requests", origin: "pk" },
  // UNIQUE(idempotency_key), the table's second constraint.
  sqlite_autoindex_report_synthesis_requests_2: { table: "report_synthesis_requests", origin: "u" },
  sqlite_autoindex_metadata_backfill_requests_1: { table: "metadata_backfill_requests", origin: "pk" },
  // UNIQUE(idempotency_key), the table's second constraint.
  sqlite_autoindex_metadata_backfill_requests_2: { table: "metadata_backfill_requests", origin: "u" },
  sqlite_autoindex_knowledge_candidate_requests_1: { table: "knowledge_candidate_requests", origin: "pk" },
  // UNIQUE(session_id, related_session_id), the table's second constraint.
  sqlite_autoindex_session_links_2: { table: "session_links", origin: "u" },
  sqlite_autoindex_projects_1: { table: "projects", origin: "pk" },
  sqlite_autoindex_sessions_1: { table: "sessions", origin: "pk" },
  sqlite_autoindex_search_documents_1: { table: "search_documents", origin: "u" },
  sqlite_autoindex_agent_review_requests_1: { table: "agent_review_requests", origin: "pk" },
  sqlite_autoindex_agent_review_request_items_2: { table: "agent_review_request_items", origin: "u" },
  // UNIQUE(request_id, position), the table's third constraint: a snapshot in position order.
  sqlite_autoindex_agent_review_request_items_3: { table: "agent_review_request_items", origin: "u" },
  sqlite_autoindex_sessions_2: { table: "sessions", origin: "u" },
  // UNIQUE(project_id, kind, source_id), the table's second constraint.
  sqlite_autoindex_attention_preferences_2: { table: "attention_preferences", origin: "u" },
  // UNIQUE(kind, session_id); the table's key is its rowid.
  sqlite_autoindex_open_sessions_1: { table: "open_sessions", origin: "u" },
  idx_outstanding_item_events_item: {
    table: "outstanding_item_events",
    sql: "CREATE INDEX idx_outstanding_item_events_item ON outstanding_item_events(item_id, created_at, id)",
  },
  ...ATTENTION_INDEXES,
} as const satisfies Record<string, { table: string; sql: string } | { table: string; origin: "pk" | "u" }>;

export type NamedReadIndex = keyof typeof NAMED_READ_INDEXES;

/**
 * A FROM-clause table read through one named index: `<table> <alias> INDEXED BY <index>`. Join it after a driving
 * list with `CROSS JOIN` to fix both the order and the index (`${list} CROSS JOIN ${throughIndex(...)} ON ...`).
 */
export function throughIndex(index: NamedReadIndex, alias: string): string {
  return `${NAMED_READ_INDEXES[index].table} ${alias} INDEXED BY ${index}`;
}

/** The tables a read joins by their own key. */
export type KeyedTable =
  | "attention_preferences"
  | "graph_file_totals"
  | "knowledge_page_state"
  | "knowledge_waiting"
  | "metadata_backfill_requests"
  | "open_sessions"
  | "path_stats"
  | "report_synthesis_requests"
  | "search_documents"
  | "search_path_refs"
  | "search_paths"
  | "search_raw_chunks"
  | "session_paths"
  | "sessions";

/**
 * A FROM-clause table read by its rowid, or a WITHOUT ROWID table by its primary key: `<table> <alias> NOT INDEXED`.
 * On a rowid table that leaves the rowid as the only seek. On a WITHOUT ROWID table SQLite still takes a secondary
 * index whose leading column a condition names, so such a condition is written `+alias.column`. Neither key has an
 * index `throughIndex` could name.
 */
export function byRowid(table: KeyedTable, alias: string): string {
  return `${table} ${alias} NOT INDEXED`;
}

/** An index definition as `sqlite_schema` stores it, with its whitespace made one space, for comparison. */
export function indexDefinition(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

/**
 * What the open-time check compares for a named index: its definition with the whitespace made one space, or
 * `origin pk` or `origin u` for a constraint index (the form `SCHEMA_OBJECTS_SQL` reads for it).
 */
export function namedIndexForm(index: NamedReadIndex): string {
  const entry: { sql: string } | { origin: "pk" | "u" } = NAMED_READ_INDEXES[index];
  return "sql" in entry ? indexDefinition(entry.sql) : `origin ${entry.origin}`;
}
