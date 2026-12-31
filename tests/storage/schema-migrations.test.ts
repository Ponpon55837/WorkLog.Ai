import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  applySchemaMigrations as applyRuntimeMigrations,
  LATEST_SCHEMA_VERSION,
  SCHEMA_MIGRATION_VERSIONS,
  schemaMigrationSql,
} from "../../packages/storage/src/schema-migrations.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applyMigrationsThrough, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

const migration31ProjectDataTables = [
  "projects",
  "sessions",
  "work_events",
  "raw_snapshots",
  "evidence",
  "void_audit",
  "session_verification_updates",
  "session_links",
  "knowledge",
  "session_decisions",
  "knowledge_pages",
  "knowledge_page_versions",
  "session_diagrams",
  "knowledge_audit",
  "knowledge_feedback",
  "knowledge_candidate_requests",
  "knowledge_candidates",
  "report_synthesis_requests",
  "report_summaries",
  "report_presentations",
  "attention_preferences",
  "metadata_backfill_requests",
  "session_summary_updates",
  "session_work_summary_updates",
  "outstanding_items",
  "outstanding_item_events",
  "outstanding_cleanup_requests",
  "outstanding_cleanup_submissions",
  "outstanding_cleanup_request_items",
  "outstanding_cleanup_proposals",
  "outstanding_cleanup_proposal_evidence",
  "agent_review_requests",
  "agent_review_submissions",
  "agent_review_request_items",
] as const;

const migration31Operations = ["INSERT", "UPDATE", "DELETE"] as const;

function normalizeSql(sql: string | undefined): string {
  return (sql ?? "").replace(/\s+/g, " ").trim().replace(/;$/, "");
}

function migration31DataRevisionTriggerSql(
  table: (typeof migration31ProjectDataTables)[number],
  operation: (typeof migration31Operations)[number],
): string {
  return (
    "CREATE TRIGGER trg_data_revision_" +
    table +
    "_" +
    operation.toLowerCase() +
    " AFTER " +
    operation +
    " ON " +
    table +
    " BEGIN UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1; END;"
  );
}

function migration31AgentReadRevisionTriggerSql(operation: (typeof migration31Operations)[number]): string {
  return (
    "CREATE TRIGGER trg_agent_read_revision_" +
    operation.toLowerCase() +
    " AFTER " +
    operation +
    " ON agent_read_audit BEGIN UPDATE change_revisions SET audit_revision = audit_revision + 1 WHERE singleton = 1; END;"
  );
}

function expectedMigration31RevisionTriggers(): Array<{ name: string; sql: string }> {
  const dataTriggers = migration31ProjectDataTables.flatMap((table) =>
    migration31Operations.map((operation) => ({
      name: "trg_data_revision_" + table + "_" + operation.toLowerCase(),
      sql: migration31DataRevisionTriggerSql(table, operation),
    })),
  );
  const agentReadTriggers = migration31Operations.map((operation) => ({
    name: "trg_agent_read_revision_" + operation.toLowerCase(),
    sql: migration31AgentReadRevisionTriggerSql(operation),
  }));
  return [...dataTriggers, ...agentReadTriggers].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
}

function applySchemaMigrations(db: DatabaseSync): void {
  for (const [table, version] of [
    ["report_synthesis_requests", 8],
    ["metadata_backfill_requests", 0],
    ["knowledge", 0],
    ["session_decisions", 15],
    ["knowledge_pages", 16],
  ] as const) {
    if (
      (version === 0 || db.prepare("SELECT 1 FROM schema_migrations WHERE version=?").get(version)) &&
      !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
    )
      db.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY)`);
  }
  // Migration 36 indexes these two tables on columns the id-only stubs above do not have.
  db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_candidates (id TEXT PRIMARY KEY, project_id TEXT, decided_at TEXT);
  `);
  for (const column of ["project_id", "origin", "reviewed_at"]) {
    const columns = db.prepare("PRAGMA table_info(session_decisions)").all() as Array<{ name: string }>;
    if (columns.length > 0 && !columns.some((entry) => entry.name === column))
      db.exec(`ALTER TABLE session_decisions ADD COLUMN ${column} TEXT`);
  }
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (31, 'database-change-revisions', 'fixture')",
  ).run();
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (33, 'candidate-overlaps-and-session-lookups', 'fixture')",
  ).run();
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (42, 'session-content-updated-at', 'fixture')",
  ).run();
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (44, 'void-state-changed-at', 'fixture')",
  ).run();
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (45, 'search-symbol-language-tokens', 'fixture')",
  ).run();
  // Migration 47 only adds indexes on sessions columns these partial fixtures lack; its own test covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (47, 'bounded-query-indexes', 'fixture')",
  ).run();
  // Migration 49 likewise only adds indexes on columns these partial fixtures lack (knowledge.status); its own test covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (49, 'candidate-context-indexes', 'fixture')",
  ).run();
  // Migration 51 likewise only adds indexes on columns these partial fixtures lack (sessions.voided_at); its own test covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (51, 'agent-client-indexes', 'fixture')",
  ).run();
  // Migration 52 likewise only adds indexes on columns these partial fixtures lack (session_links.removed_at); its own
  // test covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (52, 'list-order-indexes', 'fixture')",
  ).run();
  // Migration 53 stamps Knowledge rows from the change_revisions counter these partial fixtures lack; its own test
  // covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (53, 'agent-decision-sequence', 'fixture')",
  ).run();
  // Migration 54 likewise stamps Session links from that counter.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (54, 'session-link-walk-seq', 'fixture')",
  ).run();
  // Migration 55 likewise stamps the keyset tables and rebuilds triggers and indexes these partial fixtures lack.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (55, 'keyset-walk-seq', 'fixture')",
  ).run();
  // Migration 56 writes replacement records, whose data-revision triggers need that counter; its own test covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (56, 'report-summary-versions', 'fixture')",
  ).run();
  // Migrations 58 and 59 index `walk_seq` columns these partial fixtures lack (59 also stamps Evidence from that
  // counter); their own tests cover them.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (58, 'page-version-list-index', 'fixture')",
  ).run();
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (59, 'graph-walk', 'fixture')",
  ).run();
  // Migration 61 reads `knowledge.session_id`, which some of these partial fixtures lack; its own test covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (61, 'knowledge-own-session', 'fixture')",
  ).run();
  // Migration 62 indexes tables some of these partial fixtures lack; session-list-plans.test.ts checks its indexes.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (62, 'session-feedback-successor-overturned-and-path-type-indexes', 'fixture')",
  ).run();
  // Migration 63 indexes `outstanding_item_events`, which some of these partial fixtures lack; its own test covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (63, 'sessions-prefix-indexes-and-actor-events-index', 'fixture')",
  ).run();
  // Migration 64 stamps cleanup requests from that counter, whose triggers these partial fixtures lack; its own test
  // covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (64, 'cleanup-request-walk', 'fixture')",
  ).run();
  // Migration 65 stamps the report synthesis and metadata backfill requests the same way; its own test covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (65, 'request-list-walk', 'fixture')",
  ).run();
  // Migration 67 gives `sessions` a write stamp and rebuilds its stamp triggers, which these partial fixtures lack; its
  // own test covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (67, 'session-change-seq', 'fixture')",
  ).run();
  // Migration 68 adds `sessions.checkout` and `projects.follow_worktrees` and generates the Session guard again from the
  // table, which these partial fixtures lack the triggers of; checkout-migration.test.ts covers it on a real 67.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (68, 'session-checkout', 'fixture')",
  ).run();
  // Migration 69 adds `work_events.origin`, a table these partial fixtures lack; the origin tests cover it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (69, 'work-event-origin', 'fixture')",
  ).run();
  // Migration 70 adds `projects.git_checkout_root` and replaces a trigger of 68; git-checkout-root.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (70, 'project-git-checkout-root', 'fixture')",
  ).run();
  // Migration 71 adds `sessions.request_fingerprint`; request-fingerprint-column.test.ts covers it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (71, 'session-request-fingerprint', 'fixture')",
  ).run();
  // Migration 72 adds the Knowledge page review columns; these partial fixtures lack the tables' triggers.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (72, 'knowledge-page-review-basis', 'fixture')",
  ).run();
  // Migration 73 adds `outstanding_items.retired_at` and places the rows; outstanding-item-membership.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (73, 'outstanding-item-membership', 'fixture')",
  ).run();
  // Migration 74 closes and indexes the request tables some of these partial fixtures lack; request-upgrade.test.ts
  // covers it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (74, 'one-open-request-per-scope', 'fixture')",
  ).run();
  // Migration 75 reads `knowledge.supersedes_id`, which these stubs lack; superseded-upgrade.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (75, 'superseded-knowledge-archived', 'fixture')",
  ).run();
  // Migration 76 puts triggers on every queued table, which these stubs lack; change-map.test.ts and
  // record-changes.test.ts cover it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (76, 'record-changes', 'fixture')",
  ).run();
  // Migration 77 stamps `sessions` again from every column, which these stubs lack; session-content-seq.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (77, 'session-paths', 'fixture')",
  ).run();
  // Migration 78 changes a table of 77.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (78, 'graph-files', 'fixture')",
  ).run();
  // Migration 79 changes a table of 76; session-text-search.test.ts covers it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (79, 'session-text', 'fixture')",
  ).run();
  // Migration 81 reads `sessions.content_updated_at`, which these stubs lack; session-content-time.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (81, 'attention-seen-records', 'fixture')",
  ).run();
  // Migration 82 indexes `sessions` columns these stubs lack; session-time-indexes.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (82, 'session-time-indexes', 'fixture')",
  ).run();
  // Migration 83 indexes `sessions` by columns these stubs lack; session-list-plans.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (83, 'session-list-keys', 'fixture')",
  ).run();
  // Migration 84 generates the triggers of `knowledge_feedback` again and indexes a table of 77, which these stubs lack;
  // knowledge-waiting.test.ts and record-changes.test.ts cover it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (84, 'knowledge-waiting', 'fixture')",
  ).run();
  // Migration 85 makes the queue triggers again, which an older schema has not.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (85, 'knowledge-page-state', 'fixture')",
  ).run();
  // Migration 86 stamps `attention_preferences` and reads columns these stubs lack; open-sessions.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (86, 'attention-streams', 'fixture')",
  ).run();
  // Migration 87 indexes tables and columns these stubs lack; foreign-key-indexes.test.ts covers it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (87, 'foreign-key-child-indexes', 'fixture')",
  ).run();
  // Migration 88 adds a column to a table of 30; file-rewrite-debt.test.ts covers it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (88, 'file-rewrite-debt', 'fixture')",
  ).run();
  // Migration 89 reads and indexes the links these stubs lack; session-link-pair-migration.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (89, 'one-link-per-pair', 'fixture')",
  ).run();
  // Migration 90 changes a CHECK these stubs lack; request-status-migration.test.ts covers it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (90, 'request-status-elsewhere', 'fixture')",
  ).run();
  // Migration 91 puts triggers on tables these stubs lack; deletion-record.test.ts covers it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (91, 'deletion-record', 'fixture')",
  ).run();
  // Migration 92 indexes `sessions`, `knowledge` and `void_audit` by columns these stubs lack; session-list-plans.test.ts
  // covers it on a real database.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (92, 'answer-row-indexes', 'fixture')",
  ).run();
  // Migration 93 rewrites the triggers of 85, which these stubs lack; first-key-migration.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (93, 'first-idempotency-key', 'fixture')",
  ).run();
  // Migration 94 rebuilds triggers over tables these stubs lack; knowledge-page-request-upgrade.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (94, 'knowledge-page-update-requests', 'fixture')",
  ).run();
  // Migration 95 adds a column to `knowledge`, whose triggers these stubs lack; knowledge-own-status.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (95, 'knowledge-own-status', 'fixture')",
  ).run();
  // Migration 96 does the same to nine tables; row-versions.test.ts covers it.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (96, 'row-versions', 'fixture')",
  ).run();
  // Migrations 97 and 98 make triggers again that these stubs lack; decision-left.test.ts and
  // unreadable-versions.test.ts cover them.
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (97, 'decision-left', 'fixture'), (98, 'unreadable-versions', 'fixture')",
  ).run();
  applyRuntimeMigrations(db, { timeHashes: null });
}

describe("the migration list", () => {
  it("runs in strictly increasing version order and ends at the latest version", () => {
    // The write gate and the backup check compare a database's newest migration with the list's last; a merge that put
    // a migration before a lower number would refuse every write on a database that has it (graph red team r8 L3).
    for (const [index, version] of SCHEMA_MIGRATION_VERSIONS.entries()) {
      if (index > 0) expect(version, `migration ${version}`).toBeGreaterThan(SCHEMA_MIGRATION_VERSIONS[index - 1]!);
    }
    expect(LATEST_SCHEMA_VERSION).toBe(Math.max(...SCHEMA_MIGRATION_VERSIONS));
  });
});

describe("custom report synthesis migration", () => {
  it("preserves existing requests and summaries while allowing custom periods", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
        CREATE TABLE session_links (id TEXT PRIMARY KEY);
        INSERT INTO schema_migrations (version, name, applied_at)
        VALUES
          (1, 'search-index', '2026-09-01T00:00:00.000Z'),
          (2, 'void-sessions-and-evidence', '2026-09-01T00:00:00.000Z'),
          (3, 'verification-audit', '2026-09-01T00:00:00.000Z'),
          (4, 'session-links', '2026-09-01T00:00:00.000Z'),
          (5, 'knowledge-trust', '2026-09-01T00:00:00.000Z'),
          (6, 'session-started-updated-at', '2026-09-01T00:00:00.000Z'),
          (7, 'knowledge-candidates', '2026-09-01T00:00:00.000Z');
        CREATE TABLE projects (id TEXT PRIMARY KEY);
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          changed_files_json TEXT NOT NULL DEFAULT '[]',
          work_summary_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT '2026-09-01T00:00:00.000Z',
          updated_at TEXT
        );
        CREATE TABLE knowledge (id TEXT PRIMARY KEY, project_id TEXT, last_confirmed_at TEXT);
        CREATE TABLE search_chunks (
          id INTEGER PRIMARY KEY,
          doc_type TEXT NOT NULL,
          doc_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          field TEXT NOT NULL,
          heading TEXT,
          content TEXT NOT NULL,
          weight REAL NOT NULL,
          doc_date TEXT NOT NULL
        );
        CREATE TABLE search_dirty (doc_type TEXT NOT NULL, doc_id TEXT NOT NULL, PRIMARY KEY (doc_type, doc_id))
          WITHOUT ROWID;
        CREATE TABLE knowledge_audit (
          id TEXT PRIMARY KEY,
          knowledge_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          action TEXT NOT NULL DEFAULT 'updated',
          before_json TEXT,
          after_json TEXT NOT NULL,
          changed_fields_json TEXT NOT NULL DEFAULT '[]',
          occurred_at TEXT NOT NULL
        );
        INSERT INTO sessions (id, changed_files_json)
        VALUES
          ('legacy-files', '["src/legacy.ts"]'),
          ('legacy-empty', '[]');
        CREATE TABLE report_synthesis_requests (
          id TEXT PRIMARY KEY,
          idempotency_key TEXT NOT NULL UNIQUE,
          scope_type TEXT NOT NULL CHECK (scope_type IN ('all', 'project')),
          project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
          period TEXT NOT NULL CHECK (period IN ('day', 'week', 'month', 'quarter', 'year')),
          range_from TEXT NOT NULL,
          range_to TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
          requested_at TEXT NOT NULL,
          started_at TEXT,
          completed_at TEXT,
          failure_reason TEXT,
          source_session_ids_json TEXT NOT NULL DEFAULT '[]'
        );
        CREATE TABLE report_summaries (
          id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL REFERENCES report_synthesis_requests(id) ON DELETE CASCADE,
          period TEXT NOT NULL CHECK (period IN ('day', 'week', 'month', 'quarter', 'year')),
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
        INSERT INTO report_synthesis_requests (
          id, idempotency_key, scope_type, period, range_from, range_to,
          status, requested_at, completed_at, source_session_ids_json
        ) VALUES (
          'legacy-request', 'legacy-request-key', 'all', 'week', '2026-09-14', '2026-09-20',
          'completed', '2026-09-21T09:00:00.000Z', '2026-09-21T09:01:00.000Z', '["source-session"]'
        );
        INSERT INTO report_summaries (
          id, request_id, period, range_from, range_to, title, executive_summary,
          highlights_json, source_session_ids_json, generated_by_agent, generated_by_model,
          prompt_version, created_at, is_current
        ) VALUES (
          'legacy-summary', 'legacy-request', 'week', '2026-09-14', '2026-09-20',
          '舊版摘要', '既有摘要內容必須保留。', '[{"title":"成果"}]', '["source-session"]',
          'claude', 'legacy-model', 'report-synthesis-v3', '2026-09-21T09:01:00.000Z', 1
        );
      `);

      // Partial legacy fixtures marked migration 19 as applied; include its diagram table before the rebuild.
      if (
        db.prepare("SELECT 1 FROM schema_migrations WHERE version = 19").get() &&
        !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_diagrams'").get()
      )
        db.exec(schemaMigrationSql(19, db)!);
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");

      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 8").get()).toEqual({
        version: 8,
        name: "custom-report-synthesis-ranges",
      });
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 10").get()).toEqual({
        version: 10,
        name: "confirmed-empty-changed-files",
      });
      expect(db.prepare("SELECT id, changed_files_confirmed FROM sessions ORDER BY id").all()).toEqual([
        { id: "legacy-empty", changed_files_confirmed: 0 },
        { id: "legacy-files", changed_files_confirmed: 1 },
      ]);
      expect(db.prepare("SELECT id, redaction_count FROM sessions ORDER BY id").all()).toEqual([
        { id: "legacy-empty", redaction_count: 0 },
        { id: "legacy-files", redaction_count: 0 },
      ]);
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 14").get()).toEqual({
        version: 14,
        name: "session-redaction-count",
      });
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 15").get()).toEqual({
        version: 15,
        name: "session-decisions",
      });
      expect(
        (db.prepare("PRAGMA table_info(session_decisions)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      ).toEqual([
        "id",
        "session_id",
        "project_id",
        "position",
        "text",
        "origin",
        "review_status",
        "reviewed_at",
        "knowledge_id",
        "reviewed_by",
        "review_reason",
        "review_request_id",
        "retired_at",
      ]);
      expect(
        db
          .prepare("SELECT id, period, range_from, range_to, source_session_ids_json FROM report_synthesis_requests")
          .get(),
      ).toEqual({
        id: "legacy-request",
        period: "week",
        range_from: "2026-09-14",
        range_to: "2026-09-20",
        source_session_ids_json: '["source-session"]',
      });
      expect(
        db.prepare("SELECT id, title, executive_summary, generated_by_model, is_current FROM report_summaries").get(),
      ).toEqual({
        id: "legacy-summary",
        title: "舊版摘要",
        executive_summary: "既有摘要內容必須保留。",
        generated_by_model: "legacy-model",
        is_current: 1,
      });

      db.prepare(
        `INSERT INTO report_synthesis_requests (
          id, idempotency_key, scope_type, period, range_from, range_to, status, requested_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "custom-request",
        "custom-request-key",
        "all",
        "custom",
        "2026-09-01",
        "2026-09-10",
        "pending",
        "2026-09-10T00:00:00.000Z",
      );
      db.prepare(
        `INSERT INTO report_summaries (
          id, request_id, period, range_from, range_to, title, executive_summary,
          generated_by_agent, prompt_version, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "custom-summary",
        "custom-request",
        "custom",
        "2026-09-01",
        "2026-09-10",
        "自訂摘要",
        "可儲存自訂期間摘要。",
        "codex",
        "report-synthesis-v3",
        "2026-09-10T00:00:00.000Z",
      );
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("SELECT period FROM report_summaries WHERE id = 'custom-summary'").get()).toEqual({
        period: "custom",
      });
    } finally {
      db.close();
    }
  });

  it("adds the content-free project location audit when upgrading from schema 12", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
        CREATE TABLE session_links (id TEXT PRIMARY KEY);
        CREATE TABLE projects (id TEXT PRIMARY KEY);
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          work_summary_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT '2026-09-01T00:00:00.000Z',
          updated_at TEXT
        );
        CREATE TABLE knowledge (id TEXT PRIMARY KEY, project_id TEXT, last_confirmed_at TEXT);
        CREATE TABLE search_chunks (
          id INTEGER PRIMARY KEY,
          doc_type TEXT NOT NULL,
          doc_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          field TEXT NOT NULL,
          heading TEXT,
          content TEXT NOT NULL,
          weight REAL NOT NULL,
          doc_date TEXT NOT NULL
        );
        CREATE TABLE search_dirty (doc_type TEXT NOT NULL, doc_id TEXT NOT NULL, PRIMARY KEY (doc_type, doc_id))
          WITHOUT ROWID;
        CREATE TABLE knowledge_audit (
          id TEXT PRIMARY KEY,
          knowledge_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          action TEXT NOT NULL DEFAULT 'updated',
          before_json TEXT,
          after_json TEXT NOT NULL,
          changed_fields_json TEXT NOT NULL DEFAULT '[]',
          occurred_at TEXT NOT NULL
        );
      `);
      const markApplied = db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)");
      for (let version = 1; version <= 12; version += 1) {
        markApplied.run(version, `legacy-${version}`, "2026-09-27T00:00:00.000Z");
      }

      applySchemaMigrations(db);

      expect(
        (db.prepare("PRAGMA table_info(project_location_audit)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      ).toEqual(["id", "changed_at", "project_id", "paths_changed"]);
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 13").get()).toEqual({
        version: 13,
        name: "project-location-audit",
      });
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 14").get()).toEqual({
        version: 14,
        name: "session-redaction-count",
      });
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 15").get()).toEqual({
        version: 15,
        name: "session-decisions",
      });
      expect(
        (db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).map((column) => column.name),
      ).toContain("redaction_count");
    } finally {
      db.close();
    }
  });

  it("adds raw content hashes and schedules existing Sessions for index rebuild", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
        CREATE TABLE session_links (id TEXT PRIMARY KEY);
        CREATE TABLE knowledge (id TEXT PRIMARY KEY, project_id TEXT, last_confirmed_at TEXT);
        CREATE TABLE knowledge_audit (
          id TEXT PRIMARY KEY,
          knowledge_id TEXT,
          project_id TEXT,
          action TEXT,
          before_json TEXT,
          after_json TEXT,
          changed_fields_json TEXT,
          occurred_at TEXT
        );
        CREATE TABLE knowledge_feedback (
          id TEXT PRIMARY KEY,
          knowledge_id TEXT,
          project_id TEXT,
          session_id TEXT,
          kind TEXT,
          occurred_at TEXT
        );
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          root_path TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          work_summary_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT '2026-09-01T00:00:00.000Z',
          updated_at TEXT
        );
        CREATE TABLE search_chunks (
          id INTEGER PRIMARY KEY,
          doc_type TEXT NOT NULL,
          doc_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          field TEXT NOT NULL,
          heading TEXT,
          content TEXT NOT NULL,
          weight REAL NOT NULL,
          doc_date TEXT NOT NULL
        );
        CREATE TABLE search_dirty (
          doc_type TEXT NOT NULL,
          doc_id TEXT NOT NULL,
          PRIMARY KEY (doc_type, doc_id)
        ) WITHOUT ROWID;
        CREATE TABLE knowledge_pages (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          slug TEXT NOT NULL,
          title TEXT NOT NULL,
          question TEXT NOT NULL,
          sections_json TEXT NOT NULL DEFAULT '[]',
          version INTEGER NOT NULL DEFAULT 0,
          sourced_through TEXT,
          update_requested_at TEXT,
          last_author TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO sessions (id) VALUES ('legacy-plan'), ('legacy-clean');
        INSERT INTO search_chunks (doc_type, doc_id, project_id, field, content, weight, doc_date)
        VALUES ('session', 'legacy-plan', 'project', 'raw', 'old planning section', 0.2, '2026-09-01T00:00:00.000Z');
      `);
      const markApplied = db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)");
      for (let version = 1; version <= 19; version += 1) {
        markApplied.run(version, `legacy-${version}`, "2026-09-27T00:00:00.000Z");
      }

      if (
        db.prepare("SELECT 1 FROM schema_migrations WHERE version = 19").get() &&
        !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_diagrams'").get()
      )
        db.exec(schemaMigrationSql(19, db)!);
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");

      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 20").get()).toEqual({
        version: 20,
        name: "raw-handoff-content-hashes",
      });
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 21").get()).toEqual({
        version: 21,
        name: "knowledge-page-review-checkpoint",
      });
      expect(
        (db.prepare("PRAGMA table_info(knowledge_pages)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      ).toContain("checked_through_session_id");
      expect(
        (db.prepare("PRAGMA table_info(search_chunks)").all() as Array<{ name: string }>).map((column) => column.name),
      ).toContain("content_hash");
      expect(db.prepare("SELECT content_hash FROM search_chunks WHERE id = 1").get()).toEqual({ content_hash: null });
      expect(db.prepare("SELECT doc_type, doc_id FROM search_dirty ORDER BY doc_id").all()).toEqual([
        { doc_type: "session", doc_id: "legacy-clean" },
        { doc_type: "session", doc_id: "legacy-plan" },
      ]);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_search_chunks_raw_content_hash'",
          )
          .get(),
      ).toEqual({ name: "idx_search_chunks_raw_content_hash" });
    } finally {
      db.close();
    }
  });
});

describe("outstanding item migration", () => {
  it("backfills every legacy nextSteps string as pending without inferring completion", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      db.prepare(
        `INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
         VALUES (?, ?, ?, 'tracked', ?, ?)`,
      ).run(
        "legacy-project",
        "Legacy project",
        "/tmp/legacy-project",
        "2026-09-20T00:00:00.000Z",
        "2026-09-20T00:00:00.000Z",
      );
      const insertSession = db.prepare(
        `INSERT INTO sessions (
          id, project_id, idempotency_key, title, summary, work_summary_json, status,
          execution_status, completed_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'finalized', 'completed', ?, ?, ?)`,
      );
      insertSession.run(
        "legacy-with-steps",
        "legacy-project",
        "legacy-with-steps-key",
        "Legacy work",
        "Legacy summary",
        JSON.stringify({ nextSteps: ["Looks complete", "Still unresolved"] }),
        "2026-09-20T00:00:00.000Z",
        "2026-09-20T00:00:00.000Z",
        "2026-09-21T00:00:00.000Z",
      );
      insertSession.run(
        "legacy-empty-steps",
        "legacy-project",
        "legacy-empty-key",
        "Legacy empty",
        "Legacy summary",
        JSON.stringify({ nextSteps: [] }),
        "2026-09-20T00:00:00.000Z",
        "2026-09-20T00:00:00.000Z",
        "2026-09-21T00:00:00.000Z",
      );
      insertSession.run(
        "legacy-invalid-json",
        "legacy-project",
        "legacy-invalid-key",
        "Legacy invalid",
        "Legacy summary",
        "not json",
        "2026-09-20T00:00:00.000Z",
        "2026-09-20T00:00:00.000Z",
        "2026-09-21T00:00:00.000Z",
      );
      insertSession.run(
        "legacy-non-array-steps",
        "legacy-project",
        "legacy-non-array-key",
        "Legacy non-array",
        "Legacy summary",
        JSON.stringify({ nextSteps: "Already done" }),
        "2026-09-20T00:00:00.000Z",
        "2026-09-20T00:00:00.000Z",
        "2026-09-21T00:00:00.000Z",
      );
      undoMigrationsAfter(db, 21);

      if (
        db.prepare("SELECT 1 FROM schema_migrations WHERE version = 19").get() &&
        !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_diagrams'").get()
      )
        db.exec(schemaMigrationSql(19, db)!);
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");

      expect(
        db
          .prepare(
            "SELECT source_session_id, position, text, status FROM outstanding_items ORDER BY source_session_id, position",
          )
          .all(),
      ).toEqual([
        { source_session_id: "legacy-with-steps", position: 0, text: "Looks complete", status: "pending" },
        { source_session_id: "legacy-with-steps", position: 1, text: "Still unresolved", status: "pending" },
      ]);
      expect(
        db.prepare("SELECT from_status, to_status, source, actor_session_id FROM outstanding_item_events").all(),
      ).toEqual([
        { from_status: null, to_status: "pending", source: "migration", actor_session_id: null },
        { from_status: null, to_status: "pending", source: "migration", actor_session_id: null },
      ]);
    } finally {
      db.close();
    }
  });
});

describe("outstanding cleanup review migration", () => {
  it("preserves schema-22 outstanding rows and leaves new audit links empty", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
        CREATE TABLE session_links (id TEXT PRIMARY KEY);
        CREATE TABLE knowledge (id TEXT PRIMARY KEY, project_id TEXT, last_confirmed_at TEXT);
        CREATE TABLE knowledge_audit (
          id TEXT PRIMARY KEY,
          knowledge_id TEXT,
          project_id TEXT,
          action TEXT,
          before_json TEXT,
          after_json TEXT,
          changed_fields_json TEXT,
          occurred_at TEXT
        );
        CREATE TABLE knowledge_feedback (
          id TEXT PRIMARY KEY,
          knowledge_id TEXT,
          project_id TEXT,
          session_id TEXT,
          kind TEXT,
          occurred_at TEXT
        );
        CREATE TABLE projects (id TEXT PRIMARY KEY);
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          UNIQUE (id, project_id)
        );
        CREATE TABLE outstanding_items (
          id TEXT PRIMARY KEY,
          source_session_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          position INTEGER NOT NULL,
          text TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE outstanding_item_events (
          id TEXT PRIMARY KEY,
          item_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          from_status TEXT,
          to_status TEXT NOT NULL,
          source TEXT NOT NULL,
          actor_session_id TEXT,
          created_at TEXT NOT NULL
        );
        INSERT INTO schema_migrations (version, name, applied_at)
          SELECT value, 'legacy-schema-version', '2026-09-30T00:00:00.000Z'
          FROM json_each('[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22]');
        INSERT INTO projects (id) VALUES ('migration-project');
        INSERT INTO sessions (id, project_id) VALUES ('migration-session', 'migration-project');
        INSERT INTO outstanding_items (
          id, source_session_id, project_id, position, text, status, created_at, updated_at
        ) VALUES (
          'migration-item', 'migration-session', 'migration-project', 0, 'Pending survives migration',
          'pending', '2026-09-20T00:00:00.000Z', '2026-09-20T00:00:00.000Z'
        );
        INSERT INTO outstanding_item_events (
          id, item_id, project_id, from_status, to_status, source, actor_session_id, created_at
        ) VALUES (
          'migration-event', 'migration-item', 'migration-project', NULL, 'pending', 'migration', NULL,
          '2026-09-20T00:00:00.000Z'
        );
      `);

      if (
        db.prepare("SELECT 1 FROM schema_migrations WHERE version = 19").get() &&
        !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_diagrams'").get()
      )
        db.exec(schemaMigrationSql(19, db)!);
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");

      expect(db.prepare("SELECT id, status FROM outstanding_items").all()).toEqual([
        { id: "migration-item", status: "pending" },
      ]);
      expect(
        db.prepare("SELECT id, cleanup_request_id, cleanup_proposal_id FROM outstanding_item_events").all(),
      ).toEqual([{ id: "migration-event", cleanup_request_id: null, cleanup_proposal_id: null }]);
      expect(db.prepare("SELECT version, name FROM schema_migrations WHERE version = 23").get()).toEqual({
        version: 23,
        name: "outstanding-cleanup-review",
      });
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("adds empty agent source columns on upgrade from schema 23 and leaves old Sessions unknown", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      db.exec(
        "INSERT INTO projects (id, name, root_path, status, created_at, updated_at) VALUES ('p1', 'Fiction', '/fiction', 'tracked', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
      );
      undoMigrationsAfter(db, 23);
      db.exec(
        "INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at) VALUES ('s1', 'p1', 'k1', 'Old', 'Old summary', 'finalized', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
      );
      expect(db.prepare("SELECT name FROM pragma_table_info('sessions') WHERE name LIKE 'agent_%'").all()).toEqual([]);

      if (
        db.prepare("SELECT 1 FROM schema_migrations WHERE version = 19").get() &&
        !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_diagrams'").get()
      )
        db.exec(schemaMigrationSql(19, db)!);
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");

      expect(db.prepare("SELECT agent_client, agent_model FROM sessions WHERE id = 's1'").get()).toEqual({
        agent_client: null,
        agent_model: null,
      });
      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 24").get()).toEqual({
        name: "session-agent-source",
      });
    } finally {
      db.close();
    }
  });

  it("adds the empty Agent read audit tables on upgrade from schema 24", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 24);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'agent_read_audit%'").all()).toEqual([]);

      if (
        db.prepare("SELECT 1 FROM schema_migrations WHERE version = 19").get() &&
        !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_diagrams'").get()
      )
        db.exec(schemaMigrationSql(19, db)!);
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");

      expect(db.prepare("SELECT COUNT(*) AS count FROM agent_read_audit").get()).toEqual({ count: 0 });
      expect(db.prepare("SELECT COUNT(*) AS count FROM agent_read_audit_records").get()).toEqual({ count: 0 });
      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 25").get()).toEqual({
        name: "agent-read-audit",
      });
    } finally {
      db.close();
    }
  });

  it("adds the Session deletion audit and lets item history cascade only after its item on upgrade from schema 25", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 25);
      // Rewinding restores the schema-25 definition of the trigger the upgrade replaces.

      if (
        db.prepare("SELECT 1 FROM schema_migrations WHERE version = 19").get() &&
        !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_diagrams'").get()
      )
        db.exec(schemaMigrationSql(19, db)!);
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");

      expect(db.prepare("SELECT COUNT(*) AS count FROM session_deletion_audit").get()).toEqual({ count: 0 });
      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 26").get()).toEqual({
        name: "session-permanent-deletion",
      });
      const trigger = db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_outstanding_item_events_no_delete'",
        )
        .get() as { sql: string };
      expect(trigger.sql).toContain("FROM outstanding_items WHERE id = OLD.item_id");
    } finally {
      db.close();
    }
  });
});

describe("versioned diagrams migration", () => {
  it("upgrades 26 to 27 preserving Mermaid rows, tie order, void state and constraints", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 26);
      db.exec("PRAGMA foreign_keys = OFF");
      db.exec(`INSERT INTO session_diagrams (id, session_id, project_id, idempotency_key, title, kind, source, created_at, voided_at, void_reason)
        VALUES ('z-first','s','p','one','First','mermaid','flowchart LR; A --> B','2026-10-01T00:00:00Z','2026-10-02T00:00:00Z','Old'),
        ('a-second','s','p','two','Second','mermaid','flowchart LR; B --> C','2026-10-01T00:00:00Z',NULL,NULL);`);
      applySchemaMigrations(db);
      expect(
        db.prepare("SELECT id, format_version, void_reason FROM session_diagrams ORDER BY created_at, rowid").all(),
      ).toEqual([
        { id: "z-first", format_version: 1, void_reason: "Old" },
        { id: "a-second", format_version: 1, void_reason: null },
      ]);
      expect(() => db.exec("UPDATE session_diagrams SET kind = 'html'")).toThrow();
      expect(() => db.exec("UPDATE session_diagrams SET format_version = 0")).toThrow();
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE name='idx_session_diagrams_session'").get(),
      ).toBeDefined();
    } finally {
      db.close();
    }
  });
});

describe("attention display preference migration", () => {
  it("upgrades schema 29 while preserving original sources and starts with no hidden issues", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 29);
      db.exec(
        "INSERT INTO projects (id,name,root_path,status,created_at,updated_at) VALUES ('fictional','Orchard','/fictional/orchard','tracked','2026-09-01T00:00:00.000Z','2026-09-01T00:00:00.000Z')",
      );
      applySchemaMigrations(db);
      expect(db.prepare("SELECT COUNT(*) AS count FROM attention_preferences").get()).toEqual({ count: 0 });
      expect(db.prepare("SELECT status FROM projects WHERE id='fictional'").get()).toEqual({ status: "tracked" });
      expect(
        JSON.stringify(
          db
            .prepare(
              "EXPLAIN QUERY PLAN SELECT * FROM attention_preferences WHERE project_id='fictional' AND kind='decision' AND source_id='source'",
            )
            .all(),
        ),
      ).toContain("sqlite_autoindex_attention_preferences");
    } finally {
      db.close();
    }
  });
});

describe("database change revision migration", () => {
  it("upgrades schema 30 with one database identity and revision counters", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 30);
      const futureTable = "future_project_data";
      db.exec("CREATE TABLE " + futureTable + " (id TEXT PRIMARY KEY)");
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='change_revisions'").get()).toBe(
        undefined,
      );

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({
        version: LATEST_SCHEMA_VERSION,
      });
      expect(
        db.prepare("SELECT singleton, database_id, data_revision, audit_revision FROM change_revisions").get(),
      ).toMatchObject({
        singleton: 1,
        data_revision: 0,
        audit_revision: 0,
      });
      expect(db.prepare("SELECT database_id FROM change_revisions").get()).toMatchObject({
        database_id: expect.any(String),
      });
      expect(
        db
          // Migration 55 replaces the Session insert trigger with the stamp trigger, which moves the counter too, and
          // migration 76 renames it.
          .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_queue_sessions_insert'")
          .get(),
      ).toBeDefined();
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_agent_read_revision_insert'")
          .get(),
      ).toBeDefined();
      const changeRevisionsSql = db
        .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='change_revisions'")
        .get() as { sql: string } | undefined;
      // Migration 88 adds the last column.
      expect(normalizeSql(changeRevisionsSql?.sql)).toBe(
        "CREATE TABLE change_revisions ( singleton INTEGER PRIMARY KEY CHECK (singleton = 1), database_id TEXT NOT NULL, data_revision INTEGER NOT NULL CHECK (data_revision >= 0), audit_revision INTEGER NOT NULL CHECK (audit_revision >= 0) , rewrite_owed_revision INTEGER, author TEXT NOT NULL DEFAULT '')",
      );
      const laterSql = Array.from(
        { length: LATEST_SCHEMA_VERSION - 31 },
        (_, index) => schemaMigrationSql(32 + index, db) ?? "",
      );
      // A later migration may add a project-data table migration 31 did not know, with its own revision triggers (56:
      // report_summary_replacements).
      const addedLater = new Set(
        laterSql.flatMap((sql) =>
          [...sql.matchAll(/CREATE\s+TABLE\s+(?:IF NOT EXISTS\s+)?(\w+)/gi)].map(([, table]) => table),
        ),
      );
      const actualRevisionTriggers = (
        db
          .prepare(
            "SELECT name, tbl_name, sql FROM sqlite_master WHERE type='trigger' AND (name GLOB 'trg_data_revision_*' OR name GLOB 'trg_agent_read_revision_*') ORDER BY name",
          )
          .all() as Array<{ name: string; tbl_name: string; sql: string }>
      ).filter(
        ({ tbl_name }) =>
          !addedLater.has(tbl_name) || (migration31ProjectDataTables as readonly string[]).includes(tbl_name),
      );
      // Later migrations may replace a revision trigger with a stamping one (53: Knowledge insert and update). What 96
      // replaced is not in its text here, which is made for tables that have the stamp.
      const replacedLater = new Set([
        ...["session_decisions", "session_diagrams"].flatMap((table) => [
          `trg_data_revision_${table}_insert`,
          `trg_data_revision_${table}_update`,
        ]),
        ...laterSql.flatMap((sql) =>
          [...sql.matchAll(/DROP\s+TRIGGER\s+(?:IF EXISTS\s+)?(\w+)/gi)].map(([, name]) => name),
        ),
      ]);
      const expectedRevisionTriggers = expectedMigration31RevisionTriggers().filter(
        ({ name }) => !replacedLater.has(name),
      );
      expect(actualRevisionTriggers.map(({ name }) => name)).toEqual(expectedRevisionTriggers.map(({ name }) => name));
      const actualTriggerSql = new Map(actualRevisionTriggers.map(({ name, sql }) => [name, sql]));
      for (const expected of expectedRevisionTriggers) {
        expect(normalizeSql(actualTriggerSql.get(expected.name))).toBe(normalizeSql(expected.sql));
      }
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='trigger' AND name GLOB 'trg_data_revision_future_project_data_*'",
          )
          .all(),
      ).toEqual([]);
      expect(schemaMigrationSql(31, db) ?? "").not.toContain(futureTable);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_data_revision_search_chunks_insert'",
          )
          .get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });
});

describe("agent read audit timing migration", () => {
  it("upgrades schema 31 leaving old audit rows with unknown duration and error code", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 31);
      db.exec(`INSERT INTO agent_read_audit
        (id, created_at, tool, agent_client, project_id, outcome, returned_count, session_ids_json, knowledge_ids_json,
         omitted_session_count, omitted_knowledge_count)
        VALUES ('old-read', '2026-11-01T00:00:00.000Z', 'work_search', 'Fictional Agent', NULL, 'ok', 0, '[]', '[]', 0, 0)`);
      const before = db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get() as {
        data_revision: number;
        audit_revision: number;
      };

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({
        version: LATEST_SCHEMA_VERSION,
      });
      expect(db.prepare("SELECT id, duration_ms, error_code FROM agent_read_audit").all()).toEqual([
        { id: "old-read", duration_ms: null, error_code: null },
      ]);
      db.exec(`INSERT INTO agent_read_audit
        (id, created_at, tool, outcome, returned_count, session_ids_json, knowledge_ids_json,
         omitted_session_count, omitted_knowledge_count, duration_ms, error_code)
        VALUES ('new-read', '2026-11-02T00:00:00.000Z', 'work_search', 'error', 0, '[]', '[]', 0, 0, 12, 'database_busy')`);
      expect(db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get()).toEqual({
        data_revision: before.data_revision,
        audit_revision: before.audit_revision + 1,
      });
    } finally {
      db.close();
    }
  });
});

describe("candidate overlap and Session lookup migration", () => {
  it("upgrades schema 32 with an empty advisory column and two indexes, changing no row", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 32);
      db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
        VALUES ('meadow', 'Meadow', '/fictional/meadow', 'tracked', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`);
      const revisions = db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get();

      // Through 33 only: migration 63 drops the live-Session index again.
      applyMigrationsThrough(db, 33);

      expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 33").get()).toEqual({ version: 33 });
      expect(
        (db.prepare("PRAGMA table_info(knowledge_candidates)").all() as Array<Record<string, unknown>>).find(
          (column) => column.name === "overlaps_json",
        ),
      ).toMatchObject({ type: "TEXT", notnull: 0, dflt_value: null });
      const indexes = db
        .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name IN (?, ?) ORDER BY name")
        .all("idx_sessions_commit_sha", "idx_sessions_live_project") as Array<{ name: string; sql: string }>;
      expect(indexes.map(({ name, sql }) => ({ name, sql: normalizeSql(sql) }))).toEqual([
        { name: "idx_sessions_commit_sha", sql: "CREATE INDEX idx_sessions_commit_sha ON sessions(commit_sha)" },
        {
          name: "idx_sessions_live_project",
          sql: "CREATE INDEX idx_sessions_live_project ON sessions(project_id) WHERE voided_at IS NULL",
        },
      ]);
      expect(db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get()).toEqual(revisions);
      const plan = (sql: string) =>
        (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>)
          .map((row) => row.detail)
          .join(" | ");
      // The live-Session count seeks one of the two indexes that start with the project and the live state.
      expect(plan("SELECT COUNT(*) FROM sessions WHERE project_id = 'meadow' AND voided_at IS NULL")).toMatch(
        /idx_sessions_(live_project|project_voided_completed)/,
      );
      expect(plan("SELECT id FROM sessions WHERE commit_sha >= 'abc1234' AND commit_sha < 'abc1235'")).toContain(
        "idx_sessions_commit_sha",
      );
    } finally {
      db.close();
    }
  });
});

describe("knowledge page Session coverage migration", () => {
  it("upgrades schema 33 with two empty coverage columns, keeping every page and revision", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 33);
      db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
        VALUES ('meadow', 'Meadow', '/fictional/meadow', 'tracked', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');
        INSERT INTO knowledge_pages (id, project_id, slug, title, question, sections_json, version, sourced_through,
          created_at, updated_at)
        VALUES ('page-1', 'meadow', 'architecture', 'Architecture', 'How is it built?', '[]', 2,
          '2026-11-02T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z');`);
      const revisions = db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get()!;

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 34").get()).toEqual({ version: 34 });
      const columns = db.prepare("PRAGMA table_info(knowledge_pages)").all() as Array<Record<string, unknown>>;
      for (const name of ["covered_through_completed_at", "covered_through_session_id"]) {
        expect(columns.find((column) => column.name === name)).toMatchObject({
          type: "TEXT",
          notnull: 0,
          dflt_value: null,
        });
      }
      expect(
        db
          .prepare(
            "SELECT version, sourced_through, covered_through_completed_at, covered_through_session_id FROM knowledge_pages",
          )
          .get(),
      ).toEqual({
        version: 2,
        sourced_through: "2026-11-02T00:00:00.000Z",
        covered_through_completed_at: "2026-11-02T00:00:00.000Z",
        covered_through_session_id: null,
      });
      // Migration 77 numbers the one project and migration 85 stamps the one page.
      expect(db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get()).toEqual({
        ...revisions,
        data_revision: Number(revisions.data_revision) + 2,
      });
    } finally {
      db.close();
    }
  });
});

describe("agent read audit response size migration", () => {
  it("adds a nullable response_chars column and leaves existing reads unknown, not 0", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 34);
      expect(
        (db.prepare("PRAGMA table_info(agent_read_audit)").all() as Array<{ name: string }>).map((c) => c.name),
      ).not.toContain("response_chars");
      db.exec(`INSERT INTO agent_read_audit (id, created_at, tool, outcome, duration_ms)
        VALUES ('old-read', '2026-11-01T00:00:00.000Z', 'work_recall', 'recall', 12)`);
      const revisions = db.prepare("SELECT data_revision FROM change_revisions").get();

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 35").get()).toEqual({ version: 35 });
      const columns = db.prepare("PRAGMA table_info(agent_read_audit)").all() as Array<Record<string, unknown>>;
      expect(columns.find((column) => column.name === "response_chars")).toMatchObject({
        type: "INTEGER",
        notnull: 0,
        dflt_value: null,
      });
      expect(
        db.prepare("SELECT duration_ms, response_chars FROM agent_read_audit WHERE id = 'old-read'").get(),
      ).toEqual({
        duration_ms: 12,
        response_chars: null,
      });
      expect(db.prepare("SELECT data_revision FROM change_revisions").get()).toEqual(revisions);
    } finally {
      db.close();
    }
  });
});

describe("agent review requests migration", () => {
  it("adds the request tables and attribution columns, and leaves earlier reviews without an attribution", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 35);
      const tables = (): string[] =>
        (
          db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'agent_review_%'")
            .all() as Array<{
            name: string;
          }>
        ).map((row) => row.name);
      expect(tables()).toEqual([]);
      db.exec("PRAGMA foreign_keys=OFF");
      db.exec(`INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status, reviewed_at)
        VALUES ('old-decision', 's', 'p', 0, 'Reviewed before agent review', 'agent_autonomous', 'confirmed', '2026-11-01T00:00:00.000Z')`);
      db.exec("PRAGMA foreign_keys=ON");

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 36").get()).toEqual({
        name: "agent-review-requests",
      });
      expect(tables().sort()).toEqual([
        "agent_review_request_items",
        "agent_review_requests",
        "agent_review_submissions",
      ]);
      expect(db.prepare("SELECT reviewed_by, review_reason, review_request_id FROM session_decisions").get()).toEqual({
        reviewed_by: null,
        review_reason: null,
        review_request_id: null,
      });
      for (const table of ["session_decisions", "knowledge_candidates"]) {
        const names = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
        expect(names).toEqual(expect.arrayContaining(["reviewed_by", "review_reason", "review_request_id"]));
      }
      expect(
        db
          .prepare("SELECT dflt_value FROM pragma_table_info('agent_review_requests') WHERE name = 'omitted_count'")
          .get(),
      ).toEqual({ dflt_value: "0" });
      const revisionTriggers = db
        .prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_data_revision_agent_review_%'",
        )
        .get();
      // Migration 55 replaces the request items' insert and update triggers with their stamp triggers.
      expect(revisionTriggers).toEqual({ count: 7 });
    } finally {
      db.close();
    }
  });

  it("allows one open request per project but any number of closed ones", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      db.exec("PRAGMA foreign_keys=OFF");
      const insert = db.prepare(
        `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, item_count)
         VALUES (?, 'project-1', ?, ?, '2026-11-01T00:00:00.000Z', 1)`,
      );
      insert.run("closed-1", "key-1", "completed");
      insert.run("closed-2", "key-2", "cancelled");
      insert.run("open-1", "key-3", "failed");
      expect(() => insert.run("open-2", "key-4", "pending")).toThrow(/UNIQUE/);
      expect(() =>
        db
          .prepare(
            `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, item_count, omitted_count)
             VALUES ('negative', 'project-2', 'key-5', 'pending', '2026-11-01T00:00:00.000Z', 1, -1)`,
          )
          .run(),
      ).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });
});

describe("knowledge page deletion audit migration", () => {
  it("upgrades schema 36 with an empty content-free audit indexed by page id, keeping every page", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 36);
      const auditTable = () =>
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'knowledge_page_deletion_audit'")
          .get();
      expect(auditTable()).toBeUndefined();
      db.exec("PRAGMA foreign_keys=OFF");
      db.exec(`INSERT INTO knowledge_pages (id, project_id, slug, title, question, created_at, updated_at)
        VALUES ('page-1', 'project-1', 'release-process', 'Release', 'How do we release?', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`);
      db.exec("PRAGMA foreign_keys=ON");

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 37").get()).toEqual({
        name: "knowledge-page-deletion-audit",
      });
      expect(auditTable()).toEqual({ name: "knowledge_page_deletion_audit" });
      expect(
        (db.prepare("PRAGMA table_info(knowledge_page_deletion_audit)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      ).toEqual(["id", "deleted_at", "page_id", "project_id", "deleted_counts_json"]);
      expect(db.prepare("SELECT COUNT(*) AS count FROM knowledge_page_deletion_audit").get()).toEqual({ count: 0 });
      expect(db.prepare("SELECT id FROM knowledge_pages").all()).toEqual([{ id: "page-1" }]);
      const plan = db
        .prepare("EXPLAIN QUERY PLAN SELECT page_id FROM knowledge_page_deletion_audit WHERE page_id = ?")
        .all("page-1") as Array<{ detail: string }>;
      expect(plan.map((step) => step.detail).join(" ")).toContain("idx_knowledge_page_deletion_audit_page");
      expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(37);
    } finally {
      db.close();
    }
  });
});

describe("agent review knowledge items migration", () => {
  const requestedAt = "2026-11-01T00:00:00.000Z";

  it("rebuilds the snapshot table for knowledge items, keeping rows, order, indexes and triggers", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 37);
      db.exec("PRAGMA foreign_keys=OFF");
      db.exec(`INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, item_count)
        VALUES ('request-1', 'project-1', 'key-1', 'completed', '${requestedAt}', 3)`);
      const insert = db.prepare(
        `INSERT INTO agent_review_request_items
           (id, request_id, project_id, item_kind, item_id, source_session_id, position, fingerprint, submission_id,
            verdict, outcome, reason, knowledge_id, decided_at, overturned_at)
         VALUES (?, 'request-1', 'project-1', ?, ?, ?, ?, 'fingerprint', NULL, ?, ?, ?, NULL, ?, ?)`,
      );
      insert.run(
        "item-c",
        "candidate",
        "candidate-1",
        "session-1",
        2,
        "accept",
        "applied",
        "Quotes the fix.",
        requestedAt,
        null,
      );
      insert.run(
        "item-a",
        "decision",
        "decision-1",
        "session-1",
        0,
        "promote",
        "applied",
        "Matches the diff.",
        requestedAt,
        requestedAt,
      );
      insert.run("item-b", "decision", "decision-2", "session-2", 1, null, null, null, null, null);
      const readItems = () =>
        db
          .prepare(
            "SELECT rowid AS position_in_file, id, item_kind, verdict, outcome, reason, overturned_at FROM agent_review_request_items ORDER BY rowid",
          )
          .all();
      const before = readItems();
      expect(() =>
        db
          .prepare(
            `INSERT INTO agent_review_request_items (id, request_id, project_id, item_kind, item_id, position, fingerprint)
             VALUES ('late', 'request-1', 'project-1', 'knowledge', 'knowledge-1', 3, 'fingerprint')`,
          )
          .run(),
      ).toThrow(/CHECK/);

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 38").get()).toEqual({
        name: "agent-review-knowledge-items",
      });
      expect(readItems()).toEqual(before);
      expect(before.map((row) => (row as { id: string }).id)).toEqual(["item-c", "item-a", "item-b"]);

      const add = db.prepare(
        `INSERT INTO agent_review_request_items
           (id, request_id, project_id, item_kind, item_id, position, fingerprint, verdict, outcome)
         VALUES (?, 'request-1', 'project-1', ?, ?, ?, 'fingerprint', ?, ?)`,
      );
      add.run("knowledge-confirm", "knowledge", "knowledge-1", 3, "confirm", "applied");
      add.run("knowledge-archive", "knowledge", "knowledge-2", 4, "archive", "applied");
      add.run("knowledge-supersede", "knowledge", "knowledge-3", 5, "supersede", "applied");
      add.run("decision-archive", "decision", "decision-3", 6, "archive", "applied");
      expect(() => add.run("report", "report", "report-1", 7, null, null)).toThrow(/CHECK/);
      expect(() => add.run("odd-verdict", "knowledge", "knowledge-4", 7, "delete", null)).toThrow(/CHECK/);
      expect(() => add.run("repeat", "knowledge", "knowledge-1", 7, null, null)).toThrow(/UNIQUE/);

      const indexes = (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'agent_review_request_items'")
          .all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      expect(indexes).toEqual(
        expect.arrayContaining(["idx_agent_review_items_item", "idx_agent_review_items_source_session"]),
      );
      const revision = (): number =>
        (
          db.prepare("SELECT data_revision FROM change_revisions WHERE singleton = 1").get() as {
            data_revision: number;
          }
        ).data_revision;
      // The insert and update triggers are the stamp triggers since migration 55; the delete one stays.
      for (const name of [
        "trg_stamp_agent_review_request_items_insert",
        "trg_stamp_agent_review_request_items_update",
        "trg_data_revision_agent_review_request_items_delete",
      ]) {
        expect(
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name),
        ).toBeDefined();
      }
      const start = revision();
      add.run("knowledge-extra", "knowledge", "knowledge-5", 8, null, null);
      db.prepare("UPDATE agent_review_request_items SET reason = 'Changed.' WHERE id = 'knowledge-extra'").run();
      db.prepare("DELETE FROM agent_review_request_items WHERE id = 'knowledge-extra'").run();
      expect(revision()).toBe(start + 3);
      expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(38);
    } finally {
      db.close();
    }
  });

  it("adds the nullable connection id to the read audit and keeps existing rows without one", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 38);
      db.prepare(
        `INSERT INTO agent_read_audit (id, created_at, tool, outcome, returned_count, session_ids_json, knowledge_ids_json,
           omitted_session_count, omitted_knowledge_count)
         VALUES ('audit-1', '2030-01-01T00:00:00.000Z', 'work_recall', 'recall', 0, '[]', '[]', 0, 0)`,
      ).run();

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 39").get()).toEqual({
        name: "agent-read-audit-connection-id",
      });
      expect(db.prepare("SELECT connection_id FROM agent_read_audit WHERE id = 'audit-1'").get()).toEqual({
        connection_id: null,
      });
      expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(39);
    } finally {
      db.close();
    }
  });

  it("adds the nullable completion pages column to Agent review requests and leaves completed rows without one", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 39);
      const columns = () =>
        (db.prepare("PRAGMA table_info(agent_review_requests)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        );
      expect(columns()).not.toContain("completion_pages_json");
      db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
        VALUES ('project-1', 'Orchard', '/fictional/orchard', 'tracked', '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z')`);
      db.exec(`INSERT INTO agent_review_requests
        (id, project_id, idempotency_key, status, requested_at, completed_at, item_count, omitted_count)
        VALUES ('request-1', 'project-1', 'key-1', 'completed', '2030-01-01T00:00:00.000Z', '2030-01-01T01:00:00.000Z', 1, 0)`);

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 40").get()).toEqual({
        name: "agent-review-completion-pages",
      });
      expect(columns()).toContain("completion_pages_json");
      expect(
        db.prepare("SELECT status, completion_pages_json FROM agent_review_requests WHERE id = 'request-1'").get(),
      ).toEqual({ status: "completed", completion_pages_json: null });
      expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(40);
    } finally {
      db.close();
    }
  });

  it("adds the nullable convention columns to Knowledge and leaves existing items unmarked", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 40);
      const columns = () =>
        (db.prepare("PRAGMA table_info(knowledge)").all() as Array<{ name: string }>).map((column) => column.name);
      expect(columns()).not.toContain("convention_confirmed_at");
      db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
        VALUES ('project-1', 'Orchard', '/fictional/orchard', 'tracked', '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z')`);
      db.exec(`INSERT INTO knowledge
        (id, project_id, idempotency_key, kind, title, body, tags_json, references_json, status, created_at, updated_at)
        VALUES ('knowledge-1', 'project-1', 'key-1', 'pattern', 'Rule', 'Body.', '[]', '[]', 'active',
          '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z')`);

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 41").get()).toEqual({
        name: "knowledge-conventions",
      });
      expect(columns()).toEqual(expect.arrayContaining(["convention_confirmed_at", "convention_withdrawal_json"]));
      expect(
        db
          .prepare("SELECT convention_confirmed_at, convention_withdrawal_json FROM knowledge WHERE id = 'knowledge-1'")
          .get(),
      ).toEqual({ convention_confirmed_at: null, convention_withdrawal_json: null });
      expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(41);
    } finally {
      db.close();
    }
  });

  it("backfills content_updated_at so a link-only last touch no longer counts as a content change", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 41);
      expect(
        (db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).map((column) => column.name),
      ).not.toContain("content_updated_at");
      db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
        VALUES ('project-1', 'Orchard', '/fictional/orchard', 'tracked', '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z')`);
      const session = (id: string, createdAt: string, updatedAt: string, completedAt = createdAt) =>
        db
          .prepare(
            `INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, execution_status, completed_at, created_at, updated_at)
             VALUES (?, 'project-1', ?, 'Title', 'Summary', 'finalized', 'completed', ?, ?, ?)`,
          )
          .run(id, `key-${id}`, completedAt, createdAt, updatedAt);
      session("linked", "2030-01-01T01:00:00.000Z", "2030-01-01T05:00:00.000Z");
      session("edited", "2030-01-01T01:00:00.000Z", "2030-01-01T06:00:00.000Z");
      session("child", "2030-01-01T05:00:00.000Z", "2030-01-01T05:00:00.000Z");
      session("evidenced", "2030-01-01T01:00:00.000Z", "2030-01-01T07:00:00.000Z");
      session("rewritten", "2030-01-01T01:00:00.000Z", "2030-01-01T10:00:00.000Z", "2030-01-01T09:00:00.000Z");
      session("evidence-voided", "2030-01-01T01:00:00.000Z", "2030-01-01T11:00:00.000Z");
      session("diagram-voided", "2030-01-01T01:00:00.000Z", "2030-01-01T12:00:00.000Z");
      db.exec(`INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
        VALUES ('link-2', 'child', 'rewritten', 'related', 'agent', '2030-01-01T10:00:00.000Z')`);
      session("parent", "2030-01-01T01:00:00.000Z", "2030-01-01T13:00:00.000Z");
      session("started-child", "2030-01-01T09:45:00.000Z", "2030-01-01T13:00:00.000Z", "2030-01-01T13:00:00.000Z");
      db.exec(`INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
        VALUES ('link-3', 'started-child', 'parent', 'continues', 'agent', '2030-01-01T09:45:00.000Z')`);
      db.exec(`INSERT INTO void_audit (id, target_type, target_id, session_id, project_id, action, reason, occurred_at)
        VALUES ('audit-1', 'evidence', 'evidence-x', 'evidence-voided', 'project-1', 'voided', 'Fixture.', '2030-01-01T11:00:00.000Z')`);
      db.exec(`INSERT INTO session_diagrams
        (id, session_id, project_id, idempotency_key, title, kind, source, created_at, voided_at)
        VALUES ('diagram-1', 'diagram-voided', 'project-1', 'diagram-key', 'Flow', 'architecture', '{}',
          '2030-01-01T02:00:00.000Z', '2030-01-01T12:00:00.000Z')`);
      db.exec(`INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
        VALUES ('link-1', 'child', 'linked', 'continues', 'agent', '2030-01-01T05:00:00.000Z')`);
      db.exec(`INSERT INTO session_summary_updates
        (id, session_id, idempotency_key, mode, summary, previous_summary, resulting_summary, created_at)
        VALUES ('summary-1', 'linked', 'summary-key-1', 'replace', 'After', 'Before', 'After', '2030-01-01T03:00:00.000Z')`);
      db.exec(`INSERT INTO session_summary_updates
        (id, session_id, idempotency_key, mode, summary, previous_summary, resulting_summary, created_at)
        VALUES ('summary-2', 'edited', 'summary-key-2', 'replace', 'After', 'Before', 'After', '2030-01-01T06:00:00.000Z')`);
      db.exec(`INSERT INTO evidence (id, session_id, project_id, kind, reference, captured_at)
        VALUES ('evidence-1', 'evidenced', 'project-1', 'test', 'ref', '2030-01-01T07:00:00.000Z')`);

      // Held back, so that what migration 42 backfills is read before migration 81 clears the unreliable part of it;
      // with it 84, which renames report triggers 81 replaces, 94, which drops a column 81 indexes, 96, which reads the
      // table 94 leaves, and 97 and 98, whose triggers count by the author 96 gives.
      const held = [81, 84, 94, 96, 97, 98];
      for (const version of held) {
        db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'held', '')").run(version);
      }
      applyRuntimeMigrations(db, { timeHashes: null });

      const read = () =>
        Object.fromEntries(
          (
            db.prepare("SELECT id, content_updated_at FROM sessions").all() as Array<{
              id: string;
              content_updated_at: string;
            }>
          ).map((row) => [row.id, row.content_updated_at]),
        );
      expect(read()).toEqual({
        linked: "2030-01-01T03:00:00.000Z",
        edited: null,
        child: "2030-01-01T05:00:00.000Z",
        evidenced: "2030-01-01T01:00:00.000Z",
        rewritten: "2030-01-01T09:00:00.000Z",
        parent: "2030-01-01T01:00:00.000Z",
        "started-child": "2030-01-01T13:00:00.000Z",
        "evidence-voided": "2030-01-01T01:00:00.000Z",
        "diagram-voided": "2030-01-01T01:00:00.000Z",
      });
      expect(db.prepare("SELECT updated_at FROM sessions WHERE id = 'linked'").get()).toEqual({
        updated_at: "2030-01-01T05:00:00.000Z",
      });

      db.exec(`DELETE FROM schema_migrations WHERE version IN (${held.join(", ")})`);
      applyRuntimeMigrations(db, { timeHashes: null });
      // No release before it can vouch for a content time, whatever the last touch was.
      expect(Object.values(read())).toEqual(Array(9).fill(null));
    } finally {
      db.close();
    }
  });

  it("applies cleanup verdicts directly: closes unapplied proposals, finishes review requests and rescopes the audit trigger", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 42);
      expect(
        (db.prepare("PRAGMA table_info(outstanding_cleanup_proposals)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      ).not.toContain("kind");
      db.exec("PRAGMA foreign_keys = OFF");
      db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
        VALUES ('p', 'Orchard', '/fictional/orchard', 'tracked', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
      db.exec(`INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, item_count)
        VALUES ('r-review', 'p', 'k1', 'awaiting_review', '2030-01-01T00:00:00.000Z', 2),
               ('r-done', 'p', 'k2', 'completed', '2030-01-02T00:00:00.000Z', 1)`);
      db.exec(`UPDATE outstanding_cleanup_requests SET completed_at = '2030-01-02T01:00:00.000Z' WHERE id = 'r-done'`);
      const proposal = db.prepare(`INSERT INTO outstanding_cleanup_proposals
        (id, request_id, project_id, request_item_id, submission_id, target_status, reason, review_status, created_at, decided_at)
        VALUES (?, ?, 'p', ?, 's', ?, 'Reason.', ?, '2030-01-01T01:00:00.000Z', ?)`);
      proposal.run("pending", "r-review", "i1", "completed", "pending", null);
      proposal.run("accepted", "r-review", "i2", "not_needed", "accepted", "2030-01-01T02:00:00.000Z");
      proposal.run("rejected", "r-done", "i3", "completed", "rejected", "2030-01-02T02:00:00.000Z");

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(
        db
          .prepare(
            "SELECT id, kind, review_status, decided_at IS NOT NULL AS decided FROM outstanding_cleanup_proposals ORDER BY id",
          )
          .all(),
      ).toEqual([
        { id: "accepted", kind: "resolution", review_status: "accepted", decided: 1 },
        { id: "pending", kind: "resolution", review_status: "rejected", decided: 0 },
        { id: "rejected", kind: "resolution", review_status: "rejected", decided: 1 },
      ]);
      expect(
        db
          .prepare(
            "SELECT id, status, completed_at IS NOT NULL AS finished FROM outstanding_cleanup_requests ORDER BY id",
          )
          .all(),
      ).toEqual([
        { id: "r-done", status: "completed", finished: 1 },
        { id: "r-review", status: "completed", finished: 1 },
      ]);
      expect(db.prepare("SELECT completed_at FROM outstanding_cleanup_requests WHERE id = 'r-done'").get()).toEqual({
        completed_at: "2030-01-02T01:00:00.000Z",
      });
      expect(db.prepare("SELECT completed_at FROM outstanding_cleanup_requests WHERE id = 'r-review'").get()).toEqual({
        completed_at: "2030-01-01T00:00:00.000Z",
      });
      expect(() =>
        db
          .prepare(
            "INSERT INTO outstanding_cleanup_proposals (id, request_id, project_id, request_item_id, submission_id, target_status, kind, reason, review_status, created_at) VALUES ('x', 'r-done', 'p', 'i4', 's', 'completed', 'bogus', 'R', 'accepted', '2030-01-01T00:00:00.000Z')",
          )
          .run(),
      ).toThrow();
      const trigger = db
        .prepare("SELECT sql FROM sqlite_master WHERE name = 'trg_outstanding_cleanup_event_scope'")
        .get() as { sql: string };
      expect(trigger.sql).toContain("NEW.source NOT IN ('web', 'agent')");
    } finally {
      db.close();
    }
  });
});

describe("knowledge page version list index migration", () => {
  it("adds the covering list index on upgrade from schema 57 and keeps every version row", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 57);
      const listIndex = () =>
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_knowledge_page_versions_list'")
          .get();
      expect(listIndex()).toBeUndefined();
      db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
        VALUES ('project-1', 'Orchard', '/fictional/orchard', 'tracked', '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z')`);
      db.exec(`INSERT INTO knowledge_pages (id, project_id, slug, title, question, sections_json, version, created_at, updated_at)
        VALUES ('page-1', 'project-1', 'overview', 'Overview', 'What is it?', '[]', 2, '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z')`);
      for (const version of [1, 2]) {
        db.prepare(
          `INSERT INTO knowledge_page_versions (id, page_id, project_id, version, title, question, sections_json, author, created_at)
           VALUES (?, 'page-1', 'project-1', ?, 'Overview', 'What is it?', '[]', 'agent', '2030-01-01T00:00:00.000Z')`,
        ).run(`version-${version}`, version);
      }

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(listIndex()).toEqual({ name: "idx_knowledge_page_versions_list" });
      expect(
        (
          db.prepare("PRAGMA index_xinfo(idx_knowledge_page_versions_list)").all() as Array<{
            name: string | null;
            desc: number;
            key: number;
          }>
        )
          .filter((column) => column.key === 1)
          .map((column) => [column.name, column.desc]),
      ).toEqual([
        ["page_id", 0],
        ["version", 1],
        ["walk_seq", 1],
        ["id", 0],
        ["title", 0],
        ["author", 0],
        ["created_at", 0],
      ]);
      expect(db.prepare("SELECT id FROM knowledge_page_versions ORDER BY version").all()).toEqual([
        { id: "version-1" },
        { id: "version-2" },
      ]);
      expect(db.prepare("SELECT max(version) AS version FROM schema_migrations").get()).toEqual({
        version: LATEST_SCHEMA_VERSION,
      });
    } finally {
      db.close();
    }
  });
});

describe("sessions prefix indexes and actor events index migration", () => {
  it("upgrades schema 62 by dropping two prefix indexes and adding the actor index, changing no row", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 62);
      const indexNames = () =>
        (
          db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (?, ?, ?) ORDER BY name")
            .all(
              "idx_outstanding_item_events_actor",
              "idx_sessions_live_project",
              "idx_sessions_project_completed",
            ) as Array<{
            name: string;
          }>
        ).map((row) => row.name);
      expect(indexNames()).toEqual(["idx_sessions_live_project", "idx_sessions_project_completed"]);
      const revisions = db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get();

      applyRuntimeMigrations(db, { timeHashes: null });

      expect(indexNames()).toEqual(["idx_outstanding_item_events_actor"]);
      expect(db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get()).toEqual(revisions);
      expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 63").get()).toEqual({ version: 63 });
    } finally {
      db.close();
    }
  });
});
