import type { DatabaseSync } from "node:sqlite";
import {
  canonicalTimeZone,
  isVersionedTable,
  RETIRED_TIME_COLUMN_LIST,
  TIME_COLUMN_COPIES,
  TIME_COLUMN_LIST,
  TIME_JSON_FIELDS,
  VERSIONED_TABLES,
  type ProjectDataRow,
  type VersionedTable,
} from "@work-intelligence/core";
import { localTimeZone, nowIso } from "@work-intelligence/shared";
import type { ChangeEntry } from "./change-map.js";
import {
  presentTimeColumns,
  presentTimeJsonFields,
  quoteIdentifier,
  respellStoredTimes,
  StoredTimePreflight,
  storedTimeCopyTriggers,
  storedTimeTriggers,
  storedTimeTriggersSql,
} from "./stored-times.js";
import {
  REPORT_GROUP_COLUMNS,
  legacyReportReplacements,
  legacyReportRequest,
  reportGroupParameters,
  type ReportGroup,
} from "./report-versions.js";
import { MAX_RECORDED_POSITION, missingItemEventId, missingItemId } from "./outstanding-item-membership.js";
import { citesForeignSessionSql, FOREIGN_SESSION_CITATIONS_SQL } from "./knowledge-own-session.js";
import { clearDerived } from "./projector/derived-tables.js";
import { leftActive } from "./knowledge-forks.js";
import { convertStoredReports, conventionsInDoubt, readingStoredAnswers } from "./knowledge-feedback.js";
import { writeFirstVersions } from "./first-versions.js";
import { landSourceMarks } from "./knowledge-page-source-landing.js";
import { OPEN_SESSIONS_SQL } from "./open-sessions-schema.js";
import { allowElsewhereStatus } from "./request-status-migration.js";
import {
  FIRST_VERSION_SQL,
  newVersionAuthor,
  NEXT_VERSION_SQL,
  renewedAuthorSql,
  versionChangedSql,
  writeVersionAuthor,
} from "./row-versions.js";
import { settleLinks, type LinkRow } from "./session-link-merge.js";
import { summaryList } from "./summary-lists.js";
import { CURRENT_REVISION_SQL, withoutTableTriggers } from "./table-triggers.js";
import { rankSuccessor } from "./version-rank.js";

/** What an upgrade is given beyond the database: the owner's readings of stored texts that denote no instant. */
export interface SchemaMigrationContext {
  /** Text → stored instant, from `db:repair-instants --read=<text> --as=<instant>`. */
  instantReadings?: ReadonlyMap<string, string>;
  /**
   * The stored hashes over time text that the respelling keeps current (`stored-time-hashes.ts`). Required, so no caller
   * leaves them out by omission: `initializeWorkIntelligenceDatabase`, the one entry that upgrades a file, always passes
   * `STORED_TIME_HASHES` (B32 round 4, MF-B); null is for a test that runs the migrations on bare tables. Passed in, so the
   * migrations do not import the services that compute them.
   */
  timeHashes: StoredTimeHashCarrier | null;
  /**
   * Archives Knowledge items with their audit rows (`archiveKnowledge`), passed in for the same reason: this module is
   * in the import graph of the export worker, which loads no schema package. `initializeWorkIntelligenceDatabase`
   * always passes it; a database with an item to archive and no archiver fails the upgrade.
   */
  archiveKnowledge?: (db: DatabaseSync, ids: readonly string[], now: string) => unknown;
}

export interface StoredTimeHashCarrier {
  /** Before the respelling: which stored hashes are current. */
  current(db: DatabaseSync): unknown;
  /** After it: those set to the value their respelled sources give. */
  carry(db: DatabaseSync, current: unknown): void;
}

/** What a migration recorded about its own run, stored on its `schema_migrations` row (`report`, from migration 57). */
type SchemaMigrationReport = Readonly<Record<string, number | Readonly<Record<string, number>>>>;

interface SchemaMigration {
  version: number;
  name: string;
  /** The migration's SQL; a function of the database when it is generated from the tables as they are. */
  sql: string | ((db: DatabaseSync) => string);
  /** A step that needs Node on the migration's connection (a function the SQL calls, a check), run right before `sql`. */
  before?: (db: DatabaseSync, context: SchemaMigrationContext) => void;
  /**
   * A step that needs a value only Node has (such as the server's IANA zone), run right after `sql` in the same
   * transaction. What it returns is the migration's report.
   */
  after?: (db: DatabaseSync, context: SchemaMigrationContext) => SchemaMigrationReport | void;
}

/** What migration 17 reads of an audit row `a`; nothing of a cell that does not read as its column's kind. */
const CHANGED_FIELDS_17 = `CASE WHEN json_valid(a.changed_fields_json) THEN
  CASE json_type(a.changed_fields_json) WHEN 'array' THEN a.changed_fields_json ELSE '[]' END ELSE '[]' END`;
const after17 = (path: string) => `CASE WHEN json_valid(a.after_json) THEN json_extract(a.after_json, '${path}') END`;

// Migration 31 is a historical snapshot. New project-data tables need triggers in their own migration.
const MIGRATION_31_PROJECT_DATA_TABLES = [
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
] as const;

const changeRevisionsTableSql = `
  CREATE TABLE change_revisions (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    database_id TEXT NOT NULL,
    data_revision INTEGER NOT NULL CHECK (data_revision >= 0),
    audit_revision INTEGER NOT NULL CHECK (audit_revision >= 0)
  );
  INSERT INTO change_revisions (singleton, database_id, data_revision, audit_revision)
    VALUES (1, lower(hex(randomblob(16))), 0, 0);
`;

const agentReadRevisionTriggersSql = `
  CREATE TRIGGER trg_agent_read_revision_insert AFTER INSERT ON agent_read_audit BEGIN
    UPDATE change_revisions SET audit_revision = audit_revision + 1 WHERE singleton = 1;
  END;
  CREATE TRIGGER trg_agent_read_revision_update AFTER UPDATE ON agent_read_audit BEGIN
    UPDATE change_revisions SET audit_revision = audit_revision + 1 WHERE singleton = 1;
  END;
  CREATE TRIGGER trg_agent_read_revision_delete AFTER DELETE ON agent_read_audit BEGIN
    UPDATE change_revisions SET audit_revision = audit_revision + 1 WHERE singleton = 1;
  END;
`;

function projectDataRevisionTriggersSql(tables: readonly string[]): string {
  return tables
    .flatMap((table) =>
      (["INSERT", "UPDATE", "DELETE"] as const).map(
        (operation) => `CREATE TRIGGER trg_data_revision_${table}_${operation.toLowerCase()}
      AFTER ${operation} ON ${table} BEGIN
        UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1;
      END;`,
      ),
    )
    .join("\n");
}

/**
 * Which entities a write of each project-data table changes, as migration 76 made its triggers (`record_changes`). The
 * key is a table, `type` the entity queued and `id` the column of the table that holds its ID; an entry with `columns`
 * is an input group, queued only by an UPDATE that changes one of them. Frozen: a change to the map is a new migration
 * with a new constant, and `change-map.ts` then points at it.
 *
 * @internal test-only (exported)
 */
export const MIGRATION_76_CHANGES = {
  projects: [{ type: "project_path_inputs", id: "id", columns: ["name", "root_path"] }],
  sessions: [{ type: "session", id: "id" }],
  work_events: [{ type: "session", id: "session_id" }],
  raw_snapshots: [{ type: "session", id: "session_id" }],
  evidence: [],
  void_audit: [],
  session_verification_updates: [],
  session_links: [],
  knowledge: [{ type: "knowledge", id: "id" }],
  session_decisions: [],
  knowledge_pages: [{ type: "knowledge_page", id: "id" }],
  knowledge_page_versions: [],
  session_diagrams: [],
  knowledge_audit: [],
  knowledge_feedback: [],
  knowledge_candidate_requests: [],
  knowledge_candidates: [],
  report_synthesis_requests: [],
  report_summaries: [],
  report_presentations: [],
  attention_preferences: [],
  metadata_backfill_requests: [],
  session_summary_updates: [],
  session_work_summary_updates: [],
  outstanding_items: [],
  outstanding_item_events: [],
  outstanding_cleanup_requests: [],
  outstanding_cleanup_submissions: [],
  outstanding_cleanup_request_items: [],
  outstanding_cleanup_proposals: [],
  outstanding_cleanup_proposal_evidence: [],
  agent_review_requests: [],
  agent_review_submissions: [],
  agent_review_request_items: [],
  report_summary_replacements: [],
} as const satisfies Readonly<Record<string, readonly ChangeEntry[]>>;

/** The map from migration 84 on: a report also changes the Knowledge it is on, whose stored reason to wait reads it. */
const MIGRATION_84_CHANGES = {
  ...MIGRATION_76_CHANGES,
  knowledge_feedback: [{ type: "knowledge", id: "knowledge_id", of: "knowledge" }],
} as const satisfies Readonly<Record<string, readonly ChangeEntry[]>>;

/** A page of the row's project has a position at or after the row's completion, so the row is or was in its past. */
const REACHED_BY_A_PAGE = (row: "NEW" | "OLD") => `EXISTS (
        SELECT 1 FROM knowledge_pages reached
        WHERE reached.project_id = ${row}.project_id AND reached.covered_through_completed_at >= ${row}.completed_at)`;

/** A page whose state is derived cites the Session `column` names; one not derived yet reads the facts when it is. */
const CITED_BY_A_PAGE = (column: string) => (row: "NEW" | "OLD") => `EXISTS (
        SELECT 1 FROM knowledge_page_sources cited
        WHERE cited.session_id = ${row}.${column})`;

/**
 * Migration 85 adds what the state of a Knowledge page depends on. `page_project`: the number of readable Sessions of a
 * project. `page_inputs`: every page of a project, when a Session some page's position has passed changes. `page_source`:
 * the pages that cite a Session, when it or a link of it changes. A version of a page dates its last save. Frozen, as
 * `MIGRATION_84_CHANGES`.
 *
 * @internal test-only
 */
export const MIGRATION_85_CHANGES = {
  ...MIGRATION_84_CHANGES,
  projects: [...MIGRATION_84_CHANGES.projects, { type: "page_project", id: "id" }],
  sessions: [
    ...MIGRATION_84_CHANGES.sessions,
    { type: "page_project", id: "project_id", of: "projects" },
    {
      type: "page_inputs",
      id: "project_id",
      columns: [
        "project_id",
        "completed_at",
        "voided_at",
        "verification_json",
        "changed_files_json",
        "changed_files_confirmed",
        "receipt_revision",
      ],
      when: REACHED_BY_A_PAGE,
    },
    { type: "page_source", id: "id", when: CITED_BY_A_PAGE("id") },
  ],
  session_links: [
    { type: "page_source", id: "session_id", when: CITED_BY_A_PAGE("session_id") },
    { type: "page_source", id: "related_session_id", when: CITED_BY_A_PAGE("related_session_id") },
  ],
  knowledge_page_versions: [{ type: "knowledge_page", id: "page_id", of: "knowledge_pages" }],
} as const satisfies Readonly<Record<string, readonly ChangeEntry[]>>;

/** The map from migration 94 on: an update request is a row, and its page's derived state reads it. */
export const MIGRATION_94_CHANGES = {
  ...MIGRATION_85_CHANGES,
  knowledge_page_update_requests: [{ type: "knowledge_page", id: "page_id", of: "knowledge_pages" }],
} as const satisfies Readonly<Record<string, readonly ChangeEntry[]>>;

/**
 * The queue writes of one row event of `table`, after the counter has moved: one row per entity, keyed `(type, id)`, so
 * a later write replaces its revision and op. An entry that names the table's own primary key owns the entity, and only
 * its DELETE is a `delete`; every other entry says the entity changed, or with `of` that it is gone. An UPDATE that
 * moves a row from one entity to another queues both. Cost: at most two primary-key upserts per entry, O(log n) each.
 */
function queueSql(
  entries: readonly ChangeEntry[],
  primaryKey: string,
  operation: "INSERT" | "UPDATE" | "DELETE",
): string[] {
  return entries.flatMap(({ type, id, columns, when, of }) => {
    const opSql = (row: "NEW" | "OLD", op: "upsert" | "delete" | "input") =>
      of ? `CASE WHEN EXISTS (SELECT 1 FROM ${of} WHERE id = ${row}.${id}) THEN 'upsert' ELSE 'delete' END` : `'${op}'`;
    const upsert = (row: "NEW" | "OLD", op: "upsert" | "delete" | "input", condition = "") =>
      `INSERT INTO record_changes (entity_type, entity_id, revision, op)
      SELECT '${type}', ${row}.${id}, ${CURRENT_REVISION_SQL}, ${opSql(row, op)} WHERE ${row}.${id} IS NOT NULL${condition}
      ON CONFLICT (entity_type, entity_id) DO UPDATE SET revision = excluded.revision, op = excluded.op;`;
    const changed = columns
      ? ` AND (${columns.map((column) => `OLD.${column} IS NOT NEW.${column}`).join(" OR ")})`
      : "";
    if (when) {
      // What a row was and what it is are judged apart: the queue keeps no old value, so a later look could not.
      const rows = { INSERT: ["NEW"], UPDATE: ["NEW", "OLD"], DELETE: ["OLD"] } as const;
      const moved = operation === "UPDATE" ? changed : "";
      return rows[operation].map((row) => upsert(row, "input", `${moved} AND ${when(row)}`));
    }
    if (columns) return operation === "UPDATE" ? [upsert("NEW", "input", changed)] : [];
    if (operation === "INSERT") return [upsert("NEW", "upsert")];
    if (operation === "DELETE") return [upsert("OLD", id === primaryKey ? "delete" : "upsert")];
    return [upsert("NEW", "upsert"), upsert("OLD", "upsert", ` AND OLD.${id} IS NOT NEW.${id}`)];
  });
}

/**
 * What a write of a column says about its Session: `value` counts when the value differs, `presence` (a state kept as a
 * time) when the column goes from no value to one or back, `other` never, `local` is a value of this database alone.
 */
type ColumnClass = "value" | "presence" | "other" | "local";
type ColumnClasses = Readonly<Record<string, ColumnClass>>;

/**
 * The class of every column of `sessions`, from which the `content_seq` condition is generated. Frozen: a column added
 * later is a new entry and a migration that makes the triggers again, one reclassified later needs a constant of its own.
 * @internal test-only (the tests hold it to the table's columns)
 */
export const SESSION_COLUMN_CLASSES = {
  id: "other",
  project_id: "other",
  external_session_id: "other",
  idempotency_key: "other",
  title: "value",
  summary: "value",
  work_summary_json: "value",
  status: "other",
  execution_status: "other",
  completed_at: "value",
  created_at: "other",
  commit_sha: "value",
  git_branch: "value",
  changed_files_json: "value",
  changed_files_provenance_json: "other",
  changed_file_changes_json: "value",
  verification_json: "value",
  voided_at: "presence",
  void_reason: "other",
  started_at: "value",
  updated_at: "other",
  changed_files_confirmed: "value",
  redaction_count: "other",
  agent_client: "other",
  agent_model: "other",
  content_updated_at: "other",
  receipt_revision: "local",
  checkout: "local",
  request_fingerprint: "local",
  walk_seq: "local",
  change_seq: "local",
  content_seq: "local",
  vv: "local",
  // Migration 93; a table without the column gives the condition it had.
  first_idempotency_key: "local",
} as const satisfies ColumnClasses;

/**
 * The twelve triggers that marked documents in `search_dirty`. Dropped before migration 77's SQL is generated, so that
 * the stamp triggers it makes again for `sessions` do not copy them.
 */
const MIGRATION_77_SEARCH_TRIGGERS_SQL = `
      DROP TRIGGER IF EXISTS trg_search_sessions_insert;
      DROP TRIGGER IF EXISTS trg_search_sessions_update;
      DROP TRIGGER IF EXISTS trg_search_sessions_delete;
      DROP TRIGGER IF EXISTS trg_search_events_insert;
      DROP TRIGGER IF EXISTS trg_search_events_update;
      DROP TRIGGER IF EXISTS trg_search_events_delete;
      DROP TRIGGER IF EXISTS trg_search_snapshots_insert;
      DROP TRIGGER IF EXISTS trg_search_snapshots_update;
      DROP TRIGGER IF EXISTS trg_search_snapshots_delete;
      DROP TRIGGER IF EXISTS trg_search_knowledge_insert;
      DROP TRIGGER IF EXISTS trg_search_knowledge_update;
      DROP TRIGGER IF EXISTS trg_search_knowledge_delete;`;

/*
 * Migration 77's search tables (#659): the `search` projection replaces the dirty marks and their twelve triggers. The
 * tables are derived (`DERIVED_TABLES`), so nothing is carried over: with no state row the projection builds them from
 * the facts. An id of `search_raw_chunks` and `search_fts` is walk_seq of its document * 2^12 + position. A project is
 * named by its walk_seq, and `search_path_refs.knowledge` is 1 for a Knowledge record. `search_fts` keeps its table and
 * is emptied: its definition is unchanged, and dropping a virtual table writes a statement journal to the temporary
 * folder (B32 round 5, MF-C). An older build still open on the file fails its search on the missing `search_dirty`
 * rather than answer from rows cut by another rule.
 */
const MIGRATION_77_SEARCH_SQL = `
      DROP TABLE search_dirty;
      DROP TABLE search_chunks;
      DROP TABLE search_paths;
      INSERT INTO search_fts(search_fts) VALUES ('delete-all');
      CREATE TABLE search_documents (
        walk_seq INTEGER PRIMARY KEY,
        doc_type TEXT NOT NULL CHECK (doc_type IN ('session', 'knowledge')),
        doc_id TEXT NOT NULL,
        project INTEGER NOT NULL,
        doc_date TEXT NOT NULL,
        file_weight REAL NOT NULL,
        chunks BLOB NOT NULL,
        paths BLOB NOT NULL,
        UNIQUE (doc_type, doc_id)
      );
      CREATE TABLE search_raw_chunks (id INTEGER PRIMARY KEY, content_hash BLOB NOT NULL);
      CREATE INDEX idx_search_raw_chunks_hash ON search_raw_chunks(content_hash);
      CREATE TABLE search_paths (
        project INTEGER NOT NULL,
        path_hash INTEGER NOT NULL,
        n INTEGER NOT NULL,
        path TEXT NOT NULL,
        PRIMARY KEY (project, path_hash, n)
      ) WITHOUT ROWID;
      CREATE TABLE search_path_refs (
        knowledge INTEGER NOT NULL CHECK (knowledge IN (0, 1)),
        project INTEGER NOT NULL,
        path_hash INTEGER NOT NULL,
        n INTEGER NOT NULL,
        walk_seq INTEGER NOT NULL,
        PRIMARY KEY (knowledge, project, path_hash, n, walk_seq)
      ) WITHOUT ROWID;`;

/**
 * The local stamps a table can carry, each with its column definition and the value an insert leaves in it before its
 * stamp is written (the column's default).
 * - `walk_seq`: the counter's value at the row's insert in this database (its arrival order here). Never changed,
 *   unique, never exported or imported; the keyset lists end their keys in it.
 * - `change_seq`: the counter's value at the row's last write. The expected-state token of an Agent verdict's reversal
 *   on `knowledge`, compared with the value a person read on the database it was read from.
 * - `content_seq`: the counter's value at the row's last write here that changed what it says (`StampedTable.content`).
 *   Compared with the counter a report read at (`read_revision`) and a page knew its sources at.
 * - `vv`: how often each computer changed the row (`version-vector.ts`). The one stamp a file carries, so an import sets
 *   it too, in a statement of its own.
 */
const STAMP_COLUMNS = {
  walk_seq: { definition: "INTEGER", unset: "NULL" },
  change_seq: { definition: "INTEGER NOT NULL DEFAULT 0", unset: "0" },
  content_seq: { definition: "INTEGER NOT NULL DEFAULT 0", unset: "0" },
  vv: { definition: "TEXT NOT NULL DEFAULT '{}'", unset: "'{}'" },
} as const;

type StampColumn = keyof typeof STAMP_COLUMNS;

/** The stamps a later write moves, each to the counter's current value only. */
const WRITE_STAMPS = ["change_seq", "content_seq"] as const satisfies readonly StampColumn[];

/** Over `NEW` and `OLD`: whether the write changed what the row says. Refuses a column without a class. */
function contentChangedSql(columns: readonly string[], classes: ColumnClasses): string {
  const missing = columns.filter((column) => !Object.hasOwn(classes, column));
  if (missing.length > 0) throw new Error(`Columns without a class: ${missing.join(", ")}`);
  return columns
    .flatMap((column) => {
      if (classes[column] === "value") return [`NEW.${column} IS NOT OLD.${column}`];
      if (classes[column] === "presence") return [`(NEW.${column} IS NULL) IS NOT (OLD.${column} IS NULL)`];
      return [];
    })
    .join(" OR ");
}

/**
 * The condition of every AFTER UPDATE trigger on a stamped table: the write changed no stamp column. An update of a
 * stamped table is either a stamp event (it writes stamp columns only) or a business event (it writes none), so this one
 * predicate keeps the counter, `change_seq`, the search and related-work marks and any later trigger off stamp writes.
 */
function businessWriteSql(stamps: readonly StampColumn[]): string {
  return stamps.map((column) => `NEW.${column} IS OLD.${column}`).join(" AND ");
}

const AFTER_UPDATE_TRIGGER =
  /^CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)\s+AFTER\s+UPDATE\s+(OF\s+[\w\s,]+?\s+)?ON\s+(\w+)\s+(?:FOR\s+EACH\s+ROW\s+)?(?:WHEN\s+([\s\S]*?)\s+)?BEGIN\b([\s\S]*)$/i;

/** The business-write condition of any set of stamps, at the start of a trigger's condition, and what follows it. */
const BUSINESS_WRITE_PREFIX = new RegExp(
  `^(?:NEW\\.(${Object.keys(STAMP_COLUMNS).join("|")}) IS OLD\\.\\1(?: AND |$))+(?:\\(([\\s\\S]*)\\))?$`,
);

/**
 * An AFTER UPDATE trigger of `table` that is not a stamp trigger, created again (after the caller dropped it) with the
 * business-write condition in front of its own. A business-write condition it already has (from an earlier stamp) is
 * replaced, so the text depends only on the trigger's own condition and is the same before and after the migration that
 * writes it.
 */
function businessTriggerSql(sql: string, stamps: readonly StampColumn[]): string {
  const parts = AFTER_UPDATE_TRIGGER.exec(sql);
  if (!parts) throw new Error(`Unrecognized AFTER UPDATE trigger: ${sql.slice(0, 80)}`);
  const [, name, of = "", table, when, body] = parts;
  const condition = businessWriteSql(stamps);
  const earlier = when === undefined ? undefined : BUSINESS_WRITE_PREFIX.exec(when);
  const own = earlier ? earlier[2] : when;
  return `CREATE TRIGGER ${name} AFTER UPDATE ${of}ON ${table} WHEN ${own ? `${condition} AND (${own})` : condition} BEGIN${body};`;
}

/**
 * Numbers the existing rows of a table that gains `walk_seq`: `base + ROW_NUMBER() OVER (ORDER BY <order>)` above the
 * current counter, which then moves to the largest value given, so the next allocation is above every value in use
 * (`data_revision >= MAX(walk_seq)`). `order` is one that every list of the table already agreed with on ties
 * (migration 54: the links' `created_at, rowid`; migration 55: the row ID, the last column of every old key), so every
 * list keeps the order of the rows it already showed. It runs while the table has no update trigger (the caller drops
 * them first and creates them after): nothing fires, and the statement can never abort halfway, so SQLite keeps no
 * statement journal (a copy of every page it changes, in the temporary folder, outside `max_page_count`; B32 round 5,
 * MF-C).
 */
function walkSeqBackfillSql(table: string, order: string): string {
  return `
  UPDATE ${table} SET walk_seq = numbered.n
  FROM (
    SELECT rowid AS row_id, ${CURRENT_REVISION_SQL} + ROW_NUMBER() OVER (ORDER BY ${order}) AS n
    FROM ${table}
  ) AS numbered
  WHERE numbered.row_id = ${table}.rowid;
  UPDATE change_revisions
  SET data_revision = MAX(data_revision, (SELECT COALESCE(MAX(walk_seq), 0) FROM ${table}))
  WHERE singleton = 1;`;
}

export const DELETION_RECORD_VERSION = 91;

/**
 * The tables whose rows are deleted by themselves or with a project; every other row goes with a parent the file names.
 * Only of the kinds a file carries: nothing brings a row of the others back.
 */
const RECORDED_TABLES = [
  "projects",
  "sessions",
  "knowledge",
  "knowledge_pages",
  "knowledge_candidate_requests",
  "outstanding_cleanup_requests",
  "agent_review_requests",
];

/**
 * The references a deletion can empty. `said`: those that belong to a review (what it promoted to, which request asked
 * for it), with the columns every review writes: a review that leaves one empty says so, and the kept value goes.
 * Not the texts, which `db:redact` rewrites without a review.
 */
const CLEARABLE_REFERENCES: ReadonlyArray<{
  table: string;
  stamps: readonly StampColumn[];
  columns: readonly string[];
  said?: { columns: readonly string[]; review: readonly string[] };
}> = [
  { table: "knowledge", stamps: ["walk_seq", "change_seq"], columns: ["session_id", "supersedes_id"] },
  {
    table: "session_decisions",
    stamps: [],
    columns: ["knowledge_id", "review_request_id"],
    said: {
      columns: ["knowledge_id", "review_request_id"],
      review: ["review_status", "reviewed_by", "reviewed_at"],
    },
  },
  {
    table: "knowledge_candidates",
    stamps: ["walk_seq"],
    columns: ["session_id", "knowledge_id", "review_request_id"],
    said: {
      columns: ["knowledge_id", "review_request_id"],
      review: ["status", "reviewed_by", "decided_at"],
    },
  },
  { table: "knowledge_pages", stamps: ["walk_seq"], columns: ["checked_through_session_id"] },
];

/**
 * `deletion_record` and `cleared_refs` (`deletion-record.ts`). An AFTER DELETE trigger writes the first, so a cascade
 * records what it takes. It upserts rather than names a conflict policy: inside a foreign-key action SQLite takes the
 * outer statement's instead. `deletion_scope` names the project being deleted while its rows go.
 */
const DELETION_RECORD_SQL = `
  CREATE TABLE deletion_scope (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), project_id TEXT);
  INSERT INTO deletion_scope (singleton) VALUES (1);
  CREATE TABLE deletion_record (
    tbl TEXT NOT NULL, id TEXT NOT NULL, with_project TEXT, key_hash TEXT, PRIMARY KEY (tbl, id)
  ) WITHOUT ROWID;
  CREATE TABLE cleared_refs (
    tbl TEXT NOT NULL, id TEXT NOT NULL, col TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (tbl, id, col)
  ) WITHOUT ROWID;
  INSERT INTO deletion_record (tbl, id)
    SELECT DISTINCT 'sessions', session_id FROM session_deletion_audit WHERE session_id NOT IN (SELECT id FROM sessions)
    UNION ALL
    SELECT DISTINCT 'knowledge_pages', page_id FROM knowledge_page_deletion_audit
      WHERE page_id NOT IN (SELECT id FROM knowledge_pages)
    UNION ALL
    SELECT DISTINCT 'projects', project_id FROM project_deletion_audit
      WHERE project_id NOT IN (SELECT id FROM projects);
  ${RECORDED_TABLES.map(
    (table) => `CREATE TRIGGER trg_deleted_${table} AFTER DELETE ON ${table} BEGIN
    INSERT INTO deletion_record (tbl, id, with_project)
      VALUES ('${table}', OLD.id, ${table === "projects" ? "NULL" : "(SELECT project_id FROM deletion_scope)"})
      ON CONFLICT (tbl, id) DO UPDATE SET with_project = excluded.with_project, key_hash = NULL;
  END;`,
  ).join("\n  ")}
  ${CLEARABLE_REFERENCES.map(({ table, stamps, columns, said }) => {
    const update = (kind: string, of: readonly string[], when: string, gone: string) => {
      const sql = `CREATE TRIGGER trg_ref_${kind}_${table} AFTER UPDATE OF ${of.join(", ")} ON ${table} WHEN ${when} BEGIN
    DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = NEW.id AND (${gone});
  END`;
      return stamps.length > 0 ? businessTriggerSql(sql, stamps) : `${sql};`;
    };
    return [
      `CREATE TRIGGER trg_ref_gone_${table} AFTER DELETE ON ${table} BEGIN
    DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = OLD.id;
  END;`,
      update(
        "set",
        columns,
        columns.map((column) => `NEW.${column} IS NOT NULL`).join(" OR "),
        columns.map((column) => `(col = '${column}' AND NEW.${column} IS NOT NULL)`).join(" OR "),
      ),
      ...(said
        ? [
            update(
              "said",
              said.review,
              said.review.map((column) => `NEW.${column} IS NOT OLD.${column}`).join(" OR "),
              said.columns.map((column) => `col = '${column}'`).join(" OR "),
            ),
          ]
        : []),
    ].join("\n  ");
  }).join("\n  ")}`;

interface StampedTable {
  readonly table: string;
  /** Every stamp the table carries after this migration. */
  readonly stamps: readonly StampColumn[];
  /** The stamps it carried before: their triggers are replaced. With none, its data-revision triggers are. */
  readonly previous: readonly StampColumn[];
  /** The order existing rows are numbered in, when the table gains `walk_seq`. */
  readonly order?: string;
  /**
   * The table's change-map entries. With them, the triggers that move the counter are `trg_queue_*` and queue what the
   * write changed; a table that has them keeps them, so every later run for it passes them.
   */
  readonly changes?: readonly ChangeEntry[];
  /** The class of every column; needed with `content_seq`, whose condition is generated from it. */
  readonly content?: ColumnClasses;
}

/** The triggers that keep a business write from seeing or changing a stamp (`stampedTableSql`, step 3). */
function stampGuardsSql(table: string, stamps: readonly StampColumn[], columns: readonly string[]): string {
  const changed = stamps.map((column) => `NEW.${column} IS NOT OLD.${column}`).join(" OR ");
  return `CREATE TRIGGER trg_stamp_${table}_given BEFORE INSERT ON ${table}
    WHEN ${stamps.map((column) => `NEW.${column} IS NOT ${STAMP_COLUMNS[column].unset}`).join(" OR ")} BEGIN
    SELECT RAISE(ABORT, '${stamps.join(" and ")} ${stamps.length > 1 ? "are" : "is"} assigned by the database');
  END;
  CREATE TRIGGER trg_stamp_${table}_alone BEFORE UPDATE OF ${stamps.join(", ")} ON ${table}
    WHEN (${changed}) AND (${stamps.includes("walk_seq") ? "(OLD.walk_seq IS NOT NULL AND NEW.walk_seq IS NOT OLD.walk_seq) OR " : ""}NOT (${columns.map((column) => `NEW.${column} IS OLD.${column}`).join(" AND ")})) BEGIN
    SELECT RAISE(ABORT, 'a stamp is written alone, and walk_seq is assigned once');
  END;${WRITE_STAMPS.filter((column) => stamps.includes(column))
    .map(
      (column) => `
  CREATE TRIGGER trg_${column}_${table}_fixed BEFORE UPDATE OF ${column} ON ${table}
    WHEN NEW.${column} IS NOT OLD.${column} AND NEW.${column} IS NOT ${CURRENT_REVISION_SQL} BEGIN
    SELECT RAISE(ABORT, '${column} is assigned by the database');
  END;`,
    )
    .join("")}`;
}

/** What a business update writes into the row's stamps, in one statement or none. */
function updateStampsSql(
  table: string,
  stamps: readonly StampColumn[],
  contentWrite: string,
  versioned: string | undefined,
): string[] {
  const stamp = stamps.includes("change_seq") ? `change_seq = ${CURRENT_REVISION_SQL}${contentWrite}` : undefined;
  if (!stamp) {
    return versioned
      ? [`UPDATE ${table} SET vv = ${NEXT_VERSION_SQL} WHERE rowid = NEW.rowid AND (${versioned});`]
      : [];
  }
  const version = versioned ? `, vv = CASE WHEN ${versioned} THEN ${NEXT_VERSION_SQL} ELSE vv END` : "";
  return [`UPDATE ${table} SET ${stamp}${version} WHERE rowid = NEW.rowid;`];
}

/** The guards and the counting triggers a stamped table had, which the generated ones replace. */
function replacedTriggers({ table, previous, changes }: StampedTable): string[] {
  const guards = previous.length
    ? [
        `trg_stamp_${table}_given`,
        `trg_stamp_${table}_alone`,
        ...WRITE_STAMPS.filter((column) => previous.includes(column)).map((column) => `trg_${column}_${table}_fixed`),
      ]
    : [];
  const counting = previous.length ? "stamp" : "data_revision";
  // With `changes`, the counting triggers go by whichever of their names the table has them under, so the text is the
  // same before and after it runs.
  const counters = changes
    ? ["insert", "update", "delete"].flatMap((operation) =>
        ["data_revision", "stamp", "queue"].map((kind) => `IF EXISTS trg_${kind}_${table}_${operation}`),
      )
    : [`trg_${counting}_${table}_insert`, `trg_${counting}_${table}_update`];
  return [...guards.map((name) => `IF EXISTS ${name}`), ...counters];
}

/** The AFTER UPDATE triggers of a table that move no counter: they answer a business write. */
function businessUpdateTriggers(db: DatabaseSync, table: string): Array<{ name: string; sql: string }> {
  const triggers = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? ORDER BY name")
    .all(table) as Array<{ name: string; sql: string }>;
  return triggers.filter(
    ({ name, sql }) =>
      !["stamp", "data_revision", "queue"].some((kind) => name.startsWith(`trg_${kind}_${table}_`)) &&
      /^CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?\w+\s+AFTER\s+UPDATE\b/i.test(sql),
  );
}

/**
 * Makes a table stamped, generated from the table as it is (`db`), its stamp columns and its other columns:
 *
 * 1. the new stamp columns, and the update triggers below (and the old ones they replace) dropped;
 * 2. the existing rows' `walk_seq` when it is new, while no update trigger is there: nothing fires and nothing is
 *    marked (`walkSeqBackfillSql`);
 * 3. a guard that refuses an insert supplying a stamp, and one that refuses an update writing a stamp together with any
 *    other column, or changing a `walk_seq` already set (`change_seq` and `content_seq` keep their own guards: only the
 *    counter's current value). So no business write can see or change a stamp;
 * 4. the stamp triggers, which replace the insert and update data-revision triggers (the delete one stays): on insert,
 *    one counter move and one `UPDATE` naming only the stamp columns; on a business update, one counter move (and the
 *    new `change_seq`, and the new `content_seq` in the same statement when the write changed content);
 * 5. every other AFTER UPDATE trigger of the table, created again in the same order with the business-write condition;
 * 6. the unique index on a new `walk_seq`.
 *
 * With `changes` (from migration 76) the triggers that move the counter, the delete one among them, are named
 * `trg_queue_<table>_<operation>` and also write `record_changes`, whose revision is the counter's new value (on a
 * stamped insert, the row's `walk_seq`). A table with no stamps takes only those three.
 *
 * Nothing depends on `recursive_triggers`. A rolled-back insert rolls the counter back with it, so a value is held by one
 * row only. The text depends only on the table's other columns and triggers and on `changes`, so it is the same before
 * and after it runs.
 */
/** @internal test-only (the undo of a migration that stamps a table runs it with its two lists exchanged). */
export function stampedTableSql(db: DatabaseSync, stamped: StampedTable): string {
  const { table, stamps, previous, order, changes, content = {} } = stamped;
  const info = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; pk: number }>;
  const columns = info.map(({ name }) => name).filter((name) => !(name in STAMP_COLUMNS));
  const businessTriggers = stamps.length ? businessUpdateTriggers(db, table) : [];
  const versioned = stamps.includes("vv") && isVersionedTable(table) ? versionChangedSql(table, columns) : undefined;
  const written = stamps
    .map((column) => `${column} = ${column === "vv" ? FIRST_VERSION_SQL : CURRENT_REVISION_SQL}`)
    .join(", ");
  const contentWrite = stamps.includes("content_seq")
    ? `, content_seq = CASE WHEN ${contentChangedSql(columns, content)} THEN ${CURRENT_REVISION_SQL} ELSE content_seq END`
    : "";
  const backfill = !previous.includes("walk_seq") && stamps.includes("walk_seq") ? order : undefined;
  const counted = (operation: "INSERT" | "UPDATE" | "DELETE", stampWrite: string[]) => {
    const name = `trg_${changes ? "queue" : "stamp"}_${table}_${operation.toLowerCase()}`;
    const when = operation === "UPDATE" && stamps.length ? ` WHEN ${businessWriteSql(stamps)}` : "";
    const primaryKey = info.find(({ pk }) => pk)!.name;
    const author = operation === "UPDATE" && versioned ? `, ${renewedAuthorSql(versioned)}` : "";
    const body = [
      `UPDATE change_revisions SET data_revision = data_revision + 1${author} WHERE singleton = 1;`,
      ...stampWrite,
      ...queueSql(changes ?? [], primaryKey, operation),
    ];
    return `CREATE TRIGGER ${name} AFTER ${operation} ON ${table}${when} BEGIN
    ${body.join("\n    ")}
  END;`;
  };
  const guards = stamps.length ? stampGuardsSql(table, stamps, columns) : "";
  return `
  ${stamps
    .filter((column) => !previous.includes(column))
    .map((column) => `ALTER TABLE ${table} ADD COLUMN ${column} ${STAMP_COLUMNS[column].definition};`)
    .join("\n  ")}
  ${[...replacedTriggers(stamped), ...businessTriggers.map(({ name }) => name)]
    .map((name) => `DROP TRIGGER ${name};`)
    .join("\n  ")}
  ${backfill ? walkSeqBackfillSql(table, backfill) : ""}
  ${guards}
  ${counted("INSERT", stamps.length ? [`UPDATE ${table} SET ${written} WHERE rowid = NEW.rowid;`] : [])}
  ${counted("UPDATE", updateStampsSql(table, stamps, contentWrite, versioned))}
  ${changes ? counted("DELETE", []) : ""}
  ${businessTriggers.map(({ sql }) => businessTriggerSql(sql, stamps)).join("\n  ")}
  ${backfill ? `CREATE UNIQUE INDEX ux_${table}_walk_seq ON ${table}(walk_seq);` : ""}`;
}

/**
 * The `trg_queue_*` triggers of every table the map gives an entry, over the stamps it has; a table with none keeps its
 * triggers as they are.
 * @internal test-only
 */
export function changeTriggersSql(db: DatabaseSync, map: Readonly<Record<string, readonly ChangeEntry[]>>): string {
  return Object.entries(map)
    .filter(([, changes]) => changes.length > 0)
    .map(([table, changes]) => {
      const present = new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(({ name }) => name),
      );
      const stamps = (Object.keys(STAMP_COLUMNS) as StampColumn[]).filter((column) => present.has(column));
      const content = table === "sessions" ? SESSION_COLUMN_CLASSES : undefined;
      return stampedTableSql(db, { table, stamps, previous: stamps, changes, content });
    })
    .join("\n");
}

/**
 * The stamp triggers of `void_audit`, which replace its three data-revision triggers (migration 67). A Session's
 * `change_seq` is the counter at the last write of D(s): its own row, and every `void_audit` row that targets it
 * (`target_type = 'session'`, `target_id = s`). So each row event moves the counter once and then writes the counter
 * into the Session the row targeted: INSERT the new target, UPDATE the new and the old one, DELETE the old one.
 * Evidence is no part of any D(s): its rows move the counter and stamp nothing. The counter moves first so the stamp is
 * a new value: written before it, the stamp would carry the old one, which is the Session's own when it was the last
 * row written, so the update would change no stamp and read as a business write (a search mark, a second counter move).
 * The stamp is a pure stamp event on `sessions`: none of its update triggers fires. These triggers are not generated by
 * `stampedTableSql` (see migration 67). Cost: one primary-key update per row event, O(log n).
 */
function voidAuditStampTriggersSql(): string {
  const session = (row: "NEW" | "OLD") => `CASE WHEN ${row}.target_type = 'session' THEN ${row}.target_id END`;
  const targets = { INSERT: [session("NEW")], UPDATE: [session("NEW"), session("OLD")], DELETE: [session("OLD")] };
  return (Object.keys(targets) as Array<keyof typeof targets>)
    .map(
      (
        operation,
      ) => `CREATE TRIGGER trg_stamp_void_audit_${operation.toLowerCase()} AFTER ${operation} ON void_audit BEGIN
    UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1;
    UPDATE sessions SET change_seq = ${CURRENT_REVISION_SQL} WHERE id IN (${targets[operation].join(", ")});
  END;`,
    )
    .join("\n  ");
}

/**
 * Migration 55's `walk_seq` tables. Existing rows are numbered in ID order: every list these tables had ended its key in
 * the row ID (time first, then `id`, or `sequence` and then `id`), so within any group of rows that tie on the rest of a
 * key, `walk_seq` keeps the order the ID gave, in every list of the table at once (one numbering cannot keep two
 * different time orders, but every old tie was broken by the same ID). The walk lists, which have no screen, read old
 * rows in ID order and new rows in arrival order.
 */
const MIGRATION_55_WALK_TABLES: readonly string[] = [
  "sessions",
  "knowledge",
  "knowledge_candidates",
  "agent_review_request_items",
  "knowledge_audit",
  "knowledge_feedback",
  "knowledge_page_versions",
  "outstanding_items",
];

/** Migration 55's stamped tables, from migration 55's list: `knowledge` already carries `change_seq` (migration 53). */
function keysetWalkSeqSql(db: DatabaseSync): string {
  return MIGRATION_55_WALK_TABLES.map((table) =>
    stampedTableSql(
      db,
      table === "knowledge"
        ? { table, stamps: ["walk_seq", "change_seq"], previous: ["change_seq"], order: "id" }
        : { table, stamps: ["walk_seq"], previous: [], order: "id" },
    ),
  ).join("\n");
}

/**
 * The stored times as of migration 57 (`TIME_COLUMNS`, 79 columns in 40 tables, and `TIME_JSON_FIELDS`). A later change
 * to the list needs its own migration, with these constants frozen as literals first; a test keeps the triggers equal
 * to the live list.
 */
const MIGRATION_57_TIME_COLUMNS = [...TIME_COLUMN_LIST, ...RETIRED_TIME_COLUMN_LIST];
const MIGRATION_57_TIME_JSON_FIELDS = TIME_JSON_FIELDS;
const STORED_TIMES_MIGRATION_VERSION = 57;

/**
 * What migration 57 (and the trigger rebuild) holds between its steps, by connection: the business triggers taken off
 * the listed tables while their values change (put back after), the stored hashes current before the respelling and the
 * values it rewrote per column.
 */
const pendingStoredTimes = new WeakMap<
  DatabaseSync,
  {
    held: Array<{ sql: string }>;
    hashes?: { carrier: StoredTimeHashCarrier; current: unknown };
    rewritten: Map<string, number>;
  }
>();

let generatedStoredTimeTriggers: Map<string, string> | undefined;

/**
 * Migration 57's step before its SQL (and the trigger rebuild's), for the stored times `db` has.
 *
 * Every trigger on a listed table is dropped, the others saved by their text, so no trigger that writes data (the data
 * revision, stamps, search marks) runs while a value's spelling changes; every instant trigger is dropped by name, on
 * any table, so one a table no longer listed kept goes too. Which stored hashes are current is read before any value
 * changes. Then each
 * value that is not stored is respelled (`respellStoredTimes`), while temporary triggers set each derived index copy
 * (`TIME_COLUMN_COPIES`) of a respelled source to the new text. The SQL that follows makes the generated instant
 * triggers.
 *
 * The respelling comes before the instant triggers (B32 round 5, MF-C), each value written by a one-row `UPDATE OR
 * ROLLBACK` keyed by rowid. A statement that may change many rows and may abort (a function call, a `RAISE(ABORT)`
 * trigger, a constraint checked with ABORT) inside a transaction gets a statement journal, holding every page it first
 * changes, in the temporary folder: one `UPDATE` per table made that the size of the table, outside `max_page_count`
 * and the upgrade's space plan. On the copy triggers' tables (Sessions, Knowledge records) a one-row `UPDATE` writes its
 * index copies too; OR ROLLBACK, which governs the triggers' statements as well, leaves nothing that could abort, so no
 * row writes a journal of its pages and copies (B32 round 6, S-h).
 */
function beforeStoredTimes(db: DatabaseSync, context: SchemaMigrationContext): void {
  const hashes = context.timeHashes
    ? { carrier: context.timeHashes, current: context.timeHashes.current(db) }
    : undefined;
  const tables = [
    ...new Set([...MIGRATION_57_TIME_COLUMNS, ...MIGRATION_57_TIME_JSON_FIELDS].map((entry) => entry.table)),
  ];
  const triggers = db
    .prepare(
      `SELECT name, sql FROM sqlite_master WHERE type = 'trigger'
         AND (tbl_name IN (SELECT value FROM json_each(?)) OR substr(name, 1, 12) = 'trg_instant_')
       ORDER BY rowid`,
    )
    .all(JSON.stringify(tables)) as Array<{ name: string; sql: string }>;
  const held = triggers.filter((trigger) => !trigger.name.startsWith("trg_instant_"));
  for (const trigger of triggers) db.exec(`DROP TRIGGER ${quoteIdentifier(trigger.name)}`);
  const columns = presentTimeColumns(db, MIGRATION_57_TIME_COLUMNS);
  const fields = presentTimeJsonFields(db, MIGRATION_57_TIME_JSON_FIELDS);
  const tableOf = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  const copies = storedTimeCopyTriggers(
    columns,
    TIME_COLUMN_COPIES.filter((copy) => tableOf.get(copy.table)),
  );
  db.exec(copies.create);
  const rewritten = respellStoredTimes(db, columns, fields, context.instantReadings);
  db.exec(copies.drop);
  pendingStoredTimes.set(db, { held, hashes, rewritten });
}

/** Migration 57's SQL after its new column (and the trigger rebuild's): the generated instant triggers `db`'s tables take. */
function instantTriggersSql(db: DatabaseSync): string {
  return storedTimeTriggersSql(
    presentTimeColumns(db, MIGRATION_57_TIME_COLUMNS),
    presentTimeJsonFields(db, MIGRATION_57_TIME_JSON_FIELDS),
  );
}

/** A later column of a listed table's stored times: its instant triggers are replaced by the generated ones. */
function tableInstantTriggersSql(db: DatabaseSync, table: string): string {
  return storedTimeTriggers(
    presentTimeColumns(db, MIGRATION_57_TIME_COLUMNS).filter((entry) => entry.table === table),
    presentTimeJsonFields(db, MIGRATION_57_TIME_JSON_FIELDS).filter((field) => field.table === table),
  )
    .map((trigger) => `DROP TRIGGER IF EXISTS ${trigger.name};\n${trigger.sql};`)
    .join("\n");
}

/** The characters JavaScript's `trim` removes, as SQLite's `char()` takes them. */
const JS_WHITE_SPACE =
  "9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279";

/**
 * Migration 73's placing of every Session's rows. Items of the list are those of `listItems`; rows and places of the
 * same words are paired as `membership` pairs them, and every other row is retired behind the list at
 * `pos_j = j + running max(max(n, position_i) - i)`, the closed form of its recurrence. Where nobody can read the
 * summary (one of its sections is no list of texts), the rows on the list are the list, in the order they stand, so none
 * leaves and no two share a place (`summary-lists.ts`). Only rows that change are
 * written, so it writes nothing the second time.
 * @internal test-only
 */
export const LIST_MEMBERSHIP_SQL = `
WITH unread AS MATERIALIZED (
  SELECT id AS sid FROM sessions
  WHERE CASE
      WHEN COALESCE(work_summary_json, '') = '' THEN 0
      WHEN NOT json_valid(work_summary_json) THEN 1
      WHEN json_type(work_summary_json) <> 'object' THEN 1
      ELSE EXISTS (
        SELECT 1 FROM json_each(work_summary_json) AS section
        WHERE section.key IN ('outcomes', 'scope', 'decisions', 'verification', 'nextSteps')
          AND CASE section.type
              WHEN 'array' THEN EXISTS (SELECT 1 FROM json_each(section.value) AS item WHERE item.type <> 'text')
              WHEN 'null' THEN 0
              ELSE 1
            END
      )
    END
),
own AS MATERIALIZED (
  SELECT i.id, i.source_session_id AS sid,
         ROW_NUMBER() OVER (PARTITION BY i.source_session_id ORDER BY i.position, i.id) - 1 AS idx,
         COUNT(*) OVER (PARTITION BY i.source_session_id) AS n
  FROM outstanding_items i
  WHERE i.retired_at IS NULL AND i.source_session_id IN (SELECT sid FROM unread)
),
field AS MATERIALIZED (
  SELECT s.id AS sid, step.value AS text, ROW_NUMBER() OVER (PARTITION BY s.id ORDER BY step.key) - 1 AS idx
  FROM sessions s
  JOIN json_each(
    CASE
      WHEN json_valid(s.work_summary_json) THEN
        CASE
          WHEN json_type(s.work_summary_json, '$.nextSteps') = 'array'
            THEN json_extract(s.work_summary_json, '$.nextSteps')
          ELSE '[]'
        END
      ELSE '[]'
    END
  ) AS step
  WHERE s.id NOT IN (SELECT sid FROM unread) AND step.type = 'text' AND trim(step.value, char(${JS_WHITE_SPACE})) <> ''
),
slot AS MATERIALIZED (
  SELECT sid, text, idx, ROW_NUMBER() OVER (PARTITION BY sid, text ORDER BY idx) AS k,
         COUNT(*) OVER (PARTITION BY sid, text) AS mult
  FROM field
),
words AS MATERIALIZED (SELECT DISTINCT sid, text, mult FROM slot),
size AS MATERIALIZED (
  SELECT sid, COUNT(*) AS n FROM field GROUP BY sid
  UNION ALL
  SELECT DISTINCT sid, n FROM own
),
ranked AS MATERIALIZED (
  SELECT id, source_session_id AS sid, text, position,
         ROW_NUMBER() OVER (
           PARTITION BY source_session_id, text
           ORDER BY retired_at IS NOT NULL, CASE status WHEN 'pending' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END,
                    position, id
         ) AS rn
  FROM outstanding_items
),
chosen AS MATERIALIZED (
  SELECT r.id, r.sid, r.text, ROW_NUMBER() OVER (PARTITION BY r.sid, r.text ORDER BY r.position, r.id) AS k
  FROM ranked r JOIN words w ON w.sid = r.sid AND w.text = r.text
  WHERE r.rn <= w.mult
),
listed AS MATERIALIZED (
  SELECT i.id, i.source_session_id AS sid, i.position, COALESCE(own.idx, slot.idx) AS idx, COALESCE(size.n, 0) AS n
  FROM outstanding_items i
  LEFT JOIN own ON own.id = i.id
  LEFT JOIN chosen c ON c.id = i.id
  LEFT JOIN slot ON slot.sid = c.sid AND slot.text = c.text AND slot.k = c.k
  LEFT JOIN size ON size.sid = i.source_session_id
),
rest AS (
  SELECT id, sid, position, n, ROW_NUMBER() OVER (PARTITION BY sid ORDER BY position, id) - 1 AS j
  FROM listed WHERE idx IS NULL
),
moved AS (
  SELECT id,
         j + MAX(MAX(n, CASE WHEN position > ${MAX_RECORDED_POSITION} THEN n ELSE position END) - j)
             OVER (PARTITION BY sid ORDER BY position, id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS pos
  FROM rest
),
plan AS MATERIALIZED (
  SELECT listed.id, listed.idx, COALESCE(listed.idx, moved.pos) AS pos
  FROM listed LEFT JOIN moved ON moved.id = listed.id
)
UPDATE outstanding_items
SET position = plan.pos,
    retired_at = CASE WHEN plan.idx IS NULL
                   THEN COALESCE(outstanding_items.retired_at, outstanding_items.updated_at) END
FROM plan
WHERE plan.id = outstanding_items.id
  AND (outstanding_items.position IS NOT plan.pos
       OR (plan.idx IS NULL) IS NOT (outstanding_items.retired_at IS NOT NULL));`;

/**
 * Migration 73's last step: a pending row, with a creation event from the migration, for each item of a list that no
 * listed row stands for (as migration 22 added the first rows). Its ID comes from `missingItemId`.
 * @internal test-only
 */
export function addMissingListRows(db: DatabaseSync): void {
  const sessions = db
    .prepare(
      `SELECT id, project_id, work_summary_json, created_at, COALESCE(updated_at, created_at) AS updated_at
       FROM sessions WHERE work_summary_json IS NOT NULL ORDER BY id`,
    )
    .all() as Array<{
    id: string;
    project_id: string;
    work_summary_json: string;
    created_at: string;
    updated_at: string;
  }>;
  const rows = db
    .prepare("SELECT id, source_session_id AS sessionId, position, retired_at FROM outstanding_items")
    .all() as Array<{ id: string; sessionId: string; position: number; retired_at: string | null }>;
  const used = new Set(rows.map((row) => row.id));
  const listed = new Set(
    rows.filter((row) => row.retired_at === null).map((row) => JSON.stringify([row.sessionId, row.position])),
  );
  const insert = db.prepare(
    `INSERT INTO outstanding_items
       (id, source_session_id, project_id, position, text, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
  );
  const insertEvent = db.prepare(
    `INSERT INTO outstanding_item_events
       (id, item_id, project_id, from_status, to_status, source, actor_session_id, created_at)
     VALUES (?, ?, ?, NULL, 'pending', 'migration', NULL, ?)`,
  );
  for (const session of sessions) {
    // Nobody can say what the list of an unreadable summary lacks.
    summaryList(session.work_summary_json, "nextSteps")?.forEach((text, position) => {
      if (listed.has(JSON.stringify([session.id, position]))) return;
      const id = missingItemId(session.id, position, used);
      used.add(id);
      insert.run(id, session.id, session.project_id, position, text, session.created_at, session.updated_at);
      insertEvent.run(missingItemEventId(id), id, session.project_id, session.updated_at);
    });
  }
}

/**
 * Migration 57's step after its SQL (and the trigger rebuild's): the stored hashes carried and the saved triggers put
 * back, unchanged. The search projection needs no step here: it is built from the respelled facts (`clearDerived` after a
 * trigger rebuild that rewrote a value). The report is the rewrites per column.
 */
function afterStoredTimes(db: DatabaseSync): SchemaMigrationReport {
  const pending = pendingStoredTimes.get(db)!;
  pendingStoredTimes.delete(db);
  // Before the held triggers are back, so the carry stamps no revision.
  pending.hashes?.carrier.carry(db, pending.hashes.current);
  for (const trigger of pending.held) db.exec(trigger.sql);
  return {
    rewritten: Object.fromEntries([...pending.rewritten].sort(([left], [right]) => (left < right ? -1 : 1))),
  };
}

/** Two machines that upgrade the same rows archive the same items and date them alike (`leftActive`). */
function archiveBehindSuperseding(db: DatabaseSync, context: SchemaMigrationContext): void {
  const read = db.prepare("SELECT id, project_id, supersedes_id, status, created_at, updated_at FROM knowledge");
  const rows = leftActive(read.all() as ProjectDataRow[]);
  if (rows.length === 0) return;
  if (!context.archiveKnowledge) throw new Error("Superseded Knowledge is left active and nothing can archive it.");
  for (const row of rows.sort((left, right) => (String(left.id) < String(right.id) ? -1 : 1))) {
    context.archiveKnowledge(db, [String(row.id)], rankSuccessor("knowledge", row));
  }
}

/** The migration from which Knowledge answers are computed from the reports. */
const DERIVED_ANSWERS_VERSION = 81;

const MIGRATIONS: SchemaMigration[] = [
  {
    version: 1,
    name: "search-index",
    sql: `
      CREATE TABLE IF NOT EXISTS search_chunks (
        id INTEGER PRIMARY KEY,
        doc_type TEXT NOT NULL CHECK (doc_type IN ('session', 'knowledge')),
        doc_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        field TEXT NOT NULL,
        heading TEXT,
        content TEXT NOT NULL,
        weight REAL NOT NULL,
        doc_date TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_search_chunks_doc ON search_chunks(doc_type, doc_id);
      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        tokens,
        content = '',
        contentless_delete = 1,
        tokenize = 'unicode61 remove_diacritics 0'
      );
      CREATE TABLE IF NOT EXISTS search_paths (
        doc_type TEXT NOT NULL CHECK (doc_type IN ('session', 'knowledge')),
        doc_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        path TEXT NOT NULL,
        basename TEXT NOT NULL,
        weight REAL NOT NULL,
        doc_date TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_search_paths_doc ON search_paths(doc_type, doc_id);
      CREATE INDEX IF NOT EXISTS idx_search_paths_basename ON search_paths(basename);
      CREATE TABLE IF NOT EXISTS search_dirty (
        doc_type TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        PRIMARY KEY (doc_type, doc_id)
      ) WITHOUT ROWID;

      CREATE TRIGGER IF NOT EXISTS trg_search_sessions_insert AFTER INSERT ON sessions BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('session', NEW.id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_sessions_update AFTER UPDATE ON sessions BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('session', NEW.id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_sessions_delete AFTER DELETE ON sessions BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('session', OLD.id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_events_insert AFTER INSERT ON work_events BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('session', NEW.session_id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_events_update AFTER UPDATE ON work_events BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('session', NEW.session_id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_events_delete AFTER DELETE ON work_events BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('session', OLD.session_id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_snapshots_insert AFTER INSERT ON raw_snapshots BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('session', NEW.session_id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_snapshots_update AFTER UPDATE ON raw_snapshots BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('session', NEW.session_id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_snapshots_delete AFTER DELETE ON raw_snapshots BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('session', OLD.session_id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_knowledge_insert AFTER INSERT ON knowledge BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('knowledge', NEW.id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_knowledge_update AFTER UPDATE ON knowledge BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('knowledge', NEW.id);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_search_knowledge_delete AFTER DELETE ON knowledge BEGIN
        INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) VALUES ('knowledge', OLD.id);
      END;

      INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'session', id FROM sessions;
      INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'knowledge', id FROM knowledge;
    `,
  },
  {
    version: 2,
    name: "void-sessions-and-evidence",
    sql: `
      ALTER TABLE sessions ADD COLUMN voided_at TEXT;
      ALTER TABLE sessions ADD COLUMN void_reason TEXT;
      ALTER TABLE evidence ADD COLUMN voided_at TEXT;
      ALTER TABLE evidence ADD COLUMN void_reason TEXT;
      CREATE TABLE IF NOT EXISTS void_audit (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL CHECK (target_type IN ('session', 'evidence')),
        target_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        action TEXT NOT NULL CHECK (action IN ('voided', 'restored')),
        reason TEXT,
        occurred_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_void_audit_session ON void_audit(session_id, occurred_at DESC);
    `,
  },
  {
    version: 3,
    name: "verification-audit",
    sql: `
      CREATE TABLE IF NOT EXISTS session_verification_updates (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK (source IN ('web', 'agent')),
        previous_json TEXT,
        resulting_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_session_verification_updates_session
        ON session_verification_updates(session_id, created_at DESC);
    `,
  },
  {
    version: 4,
    name: "session-links",
    sql: `
      CREATE TABLE IF NOT EXISTS session_links (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        related_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        relation TEXT NOT NULL CHECK (relation IN ('continues', 'related')),
        source TEXT NOT NULL CHECK (source IN ('web', 'agent')),
        created_at TEXT NOT NULL,
        CHECK (session_id <> related_session_id),
        UNIQUE (session_id, related_session_id)
      );
      CREATE INDEX IF NOT EXISTS idx_session_links_related ON session_links(related_session_id);
    `,
  },
  {
    version: 5,
    name: "knowledge-trust",
    sql: `
      ALTER TABLE knowledge ADD COLUMN applies_to_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE knowledge ADD COLUMN last_confirmed_at TEXT;
      ALTER TABLE knowledge ADD COLUMN last_confirmed_session_id TEXT;
      ALTER TABLE knowledge ADD COLUMN supersedes_id TEXT;
      ALTER TABLE knowledge ADD COLUMN review_json TEXT;
    `,
  },
  {
    version: 6,
    name: "session-started-updated-at",
    sql: `
      ALTER TABLE sessions ADD COLUMN started_at TEXT;
      ALTER TABLE sessions ADD COLUMN updated_at TEXT;
      UPDATE sessions SET started_at = (
        SELECT MIN(e.occurred_at) FROM work_events e
        WHERE e.session_id = sessions.id AND e.occurred_at < sessions.completed_at
      );
      UPDATE sessions SET updated_at = MAX(
        created_at,
        COALESCE((SELECT MAX(created_at) FROM session_summary_updates u WHERE u.session_id = sessions.id), ''),
        COALESCE((SELECT MAX(created_at) FROM session_work_summary_updates u WHERE u.session_id = sessions.id), ''),
        COALESCE((SELECT MAX(created_at) FROM session_verification_updates u WHERE u.session_id = sessions.id), ''),
        COALESCE((SELECT MAX(occurred_at) FROM void_audit a WHERE a.session_id = sessions.id), ''),
        COALESCE((SELECT MAX(captured_at) FROM evidence v WHERE v.session_id = sessions.id), ''),
        COALESCE((SELECT MAX(created_at) FROM session_links l
          WHERE l.session_id = sessions.id OR l.related_session_id = sessions.id), '')
      );
    `,
  },
  {
    version: 7,
    name: "knowledge-candidates",
    sql: `
      CREATE TABLE IF NOT EXISTS knowledge_candidate_requests (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
        requested_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        failure_reason TEXT,
        source_session_ids_json TEXT NOT NULL DEFAULT '[]',
        candidate_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_knowledge_candidate_requests_project
        ON knowledge_candidate_requests(project_id, status, requested_at DESC);
      CREATE TABLE IF NOT EXISTS knowledge_candidates (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES knowledge_candidate_requests(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK (kind IN ('decision', 'pattern', 'gotcha', 'procedure', 'skill')),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        references_json TEXT NOT NULL DEFAULT '[]',
        applies_to_json TEXT NOT NULL DEFAULT '[]',
        rationale TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('proposed', 'accepted', 'rejected')),
        knowledge_id TEXT REFERENCES knowledge(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_knowledge_candidates_project_status
        ON knowledge_candidates(project_id, status, created_at DESC);
    `,
  },
  {
    version: 8,
    name: "custom-report-synthesis-ranges",
    sql: `
      CREATE TABLE report_synthesis_requests_next (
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
      INSERT INTO report_synthesis_requests_next (
        id, idempotency_key, scope_type, project_id, period, range_from, range_to,
        status, requested_at, started_at, completed_at, failure_reason, source_session_ids_json
      )
      SELECT
        id, idempotency_key, scope_type, project_id, period, range_from, range_to,
        status, requested_at, started_at, completed_at, failure_reason, source_session_ids_json
      FROM report_synthesis_requests;

      CREATE TABLE report_summaries_next (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES report_synthesis_requests_next(id) ON DELETE CASCADE,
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
      INSERT INTO report_summaries_next (
        id, request_id, period, range_from, range_to, project_id, title, executive_summary,
        themes_json, highlights_json, verification_json, comparison_json, risks_json, decisions_json,
        next_steps_json, source_session_ids_json, generated_by_agent, generated_by_model,
        prompt_version, created_at, is_current
      )
      SELECT
        id, request_id, period, range_from, range_to, project_id, title, executive_summary,
        themes_json, highlights_json, verification_json, comparison_json, risks_json, decisions_json,
        next_steps_json, source_session_ids_json, generated_by_agent, generated_by_model,
        prompt_version, created_at, is_current
      FROM report_summaries;

      DROP TABLE report_summaries;
      DROP TABLE report_synthesis_requests;
      ALTER TABLE report_synthesis_requests_next RENAME TO report_synthesis_requests;
      ALTER TABLE report_summaries_next RENAME TO report_summaries;
      CREATE INDEX IF NOT EXISTS idx_report_synthesis_requests_status ON report_synthesis_requests(status, requested_at DESC);
      CREATE INDEX IF NOT EXISTS idx_report_synthesis_requests_scope
        ON report_synthesis_requests(project_id, period, range_from, range_to, requested_at DESC);
      CREATE INDEX IF NOT EXISTS idx_report_summaries_request_created ON report_summaries(request_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_report_summaries_current_scope
        ON report_summaries(is_current, project_id, period, range_from, range_to, created_at DESC);
    `,
  },
  {
    version: 9,
    name: "project-data-import-audit",
    sql: `
      CREATE TABLE IF NOT EXISTS project_data_import_audits (
        id TEXT PRIMARY KEY,
        source_digest TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        additions_json TEXT NOT NULL,
        skipped_json TEXT NOT NULL,
        conflicts_json TEXT NOT NULL,
        remapped_paths_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_project_data_import_audits_imported_at
        ON project_data_import_audits(imported_at DESC);
    `,
  },
  {
    version: 10,
    name: "confirmed-empty-changed-files",
    sql: `
      ALTER TABLE sessions ADD COLUMN changed_files_confirmed INTEGER NOT NULL DEFAULT 0
        CHECK (changed_files_confirmed IN (0, 1));
      UPDATE sessions
      SET changed_files_confirmed = 1
      WHERE json_valid(changed_files_json)
        AND json_type(changed_files_json) = 'array'
        AND json_array_length(changed_files_json) > 0;
    `,
  },
  {
    version: 11,
    name: "project-deletion-audit",
    sql: `
      CREATE TABLE IF NOT EXISTS project_deletion_audit (
        id TEXT PRIMARY KEY,
        deleted_at TEXT NOT NULL,
        project_id TEXT NOT NULL,
        deleted_counts_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_project_deletion_audit_project_deleted
        ON project_deletion_audit(project_id, deleted_at DESC);
    `,
  },
  {
    version: 12,
    name: "database-maintenance-history",
    sql: `
      CREATE TABLE IF NOT EXISTS database_maintenance_runs (
        id TEXT PRIMARY KEY,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
        backup_file_name TEXT NOT NULL,
        indexed_sessions INTEGER NOT NULL DEFAULT 0 CHECK (indexed_sessions >= 0),
        indexed_knowledge INTEGER NOT NULL DEFAULT 0 CHECK (indexed_knowledge >= 0),
        indexed_chunks INTEGER NOT NULL DEFAULT 0 CHECK (indexed_chunks >= 0),
        indexed_paths INTEGER NOT NULL DEFAULT 0 CHECK (indexed_paths >= 0),
        failure_code TEXT CHECK (failure_code IS NULL OR failure_code IN (
          'DATABASE_INTEGRITY_FAILED', 'DATABASE_MAINTENANCE_FAILED'
        ))
      );
      CREATE INDEX IF NOT EXISTS idx_database_maintenance_runs_started
        ON database_maintenance_runs(started_at DESC);
    `,
  },
  {
    version: 13,
    name: "project-location-audit",
    sql: `
      CREATE TABLE IF NOT EXISTS project_location_audit (
        id TEXT PRIMARY KEY,
        changed_at TEXT NOT NULL,
        project_id TEXT NOT NULL,
        paths_changed INTEGER NOT NULL CHECK (paths_changed IN (0, 1))
      );
      CREATE INDEX IF NOT EXISTS idx_project_location_audit_project_changed
        ON project_location_audit(project_id, changed_at DESC);
    `,
  },
  {
    version: 14,
    name: "session-redaction-count",
    sql: `
      ALTER TABLE sessions ADD COLUMN redaction_count INTEGER NOT NULL DEFAULT 0
        CHECK (redaction_count >= 0);
    `,
  },
  {
    version: 15,
    name: "session-decisions",
    sql: `
      CREATE TABLE session_decisions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position >= 0),
        text TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('user_requested', 'agent_autonomous', 'unspecified')),
        review_status TEXT NOT NULL CHECK (review_status IN ('pending', 'confirmed', 'rejected', 'promoted')),
        reviewed_at TEXT,
        knowledge_id TEXT REFERENCES knowledge(id) ON DELETE SET NULL
      );
      CREATE UNIQUE INDEX idx_session_decisions_session_position
        ON session_decisions(session_id, position);
      CREATE INDEX idx_session_decisions_pending_project
        ON session_decisions(project_id, review_status, session_id)
        WHERE origin = 'agent_autonomous';
    `,
  },
  {
    version: 16,
    name: "knowledge-pages",
    sql: `
      CREATE TABLE knowledge_pages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        question TEXT NOT NULL,
        sections_json TEXT NOT NULL DEFAULT '[]',
        version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
        sourced_through TEXT,
        update_requested_at TEXT,
        last_author TEXT CHECK (last_author IS NULL OR last_author IN ('agent', 'web')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_knowledge_pages_project_slug ON knowledge_pages(project_id, slug);
      CREATE TABLE knowledge_page_versions (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL REFERENCES knowledge_pages(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version >= 1),
        title TEXT NOT NULL,
        question TEXT NOT NULL,
        sections_json TEXT NOT NULL,
        author TEXT NOT NULL CHECK (author IN ('agent', 'web')),
        idempotency_key TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_knowledge_page_versions_page_version ON knowledge_page_versions(page_id, version);
      CREATE UNIQUE INDEX idx_knowledge_page_versions_idempotency
        ON knowledge_page_versions(page_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
    `,
  },
  {
    version: 17,
    name: "knowledge-feedback",
    sql: `
      CREATE TABLE knowledge_feedback (
        id TEXT PRIMARY KEY,
        knowledge_id TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('applied', 'contradicted', 'manual_confirm')),
        occurred_at TEXT NOT NULL,
        CHECK ((kind = 'manual_confirm') = (session_id IS NULL))
      );
      CREATE INDEX idx_knowledge_feedback_knowledge ON knowledge_feedback(knowledge_id, occurred_at DESC);
      CREATE UNIQUE INDEX idx_knowledge_feedback_session
        ON knowledge_feedback(knowledge_id, session_id, kind) WHERE session_id IS NOT NULL;
      INSERT OR IGNORE INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
      SELECT a.id, a.knowledge_id, a.project_id, s.id, 'applied', a.occurred_at
      FROM knowledge_audit a
      JOIN sessions s
        ON s.id = ${after17("$.lastConfirmedSessionId")} AND s.project_id = a.project_id
      WHERE EXISTS (SELECT 1 FROM json_each(${CHANGED_FIELDS_17}) WHERE value = 'lastConfirmedAt')
        AND ${after17("$.lastConfirmedAt")} = a.occurred_at;
      INSERT OR IGNORE INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
      SELECT a.id, a.knowledge_id, a.project_id, NULL, 'manual_confirm', a.occurred_at
      FROM knowledge_audit a
      WHERE EXISTS (SELECT 1 FROM json_each(${CHANGED_FIELDS_17}) WHERE value = 'lastConfirmedAt')
        AND ${after17("$.lastConfirmedAt")} = a.occurred_at
        AND ${after17("$.lastConfirmedSessionId")} IS NULL;
      INSERT OR IGNORE INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
      SELECT a.id, a.knowledge_id, a.project_id, s.id, 'contradicted', a.occurred_at
      FROM knowledge_audit a
      JOIN sessions s
        ON s.id = ${after17("$.review.sessionId")} AND s.project_id = a.project_id
      WHERE EXISTS (SELECT 1 FROM json_each(${CHANGED_FIELDS_17}) WHERE value = 'review')
        AND NOT EXISTS (SELECT 1 FROM json_each(${CHANGED_FIELDS_17}) WHERE value = 'lastConfirmedAt')
        AND ${after17("$.review.reason")} = 'contradicted'
        AND ${after17("$.review.at")} = a.occurred_at;
    `,
  },
  {
    version: 18,
    name: "project-repository-url",
    sql: `
      ALTER TABLE projects ADD COLUMN repository_url TEXT;
    `,
  },
  {
    version: 19,
    name: "session-diagrams",
    sql: `
      CREATE TABLE session_diagrams (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('mermaid')),
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        voided_at TEXT,
        void_reason TEXT,
        UNIQUE (session_id, idempotency_key)
      );
      CREATE INDEX idx_session_diagrams_session ON session_diagrams(session_id, created_at);
    `,
  },
  {
    version: 20,
    name: "raw-handoff-content-hashes",
    sql: `
      ALTER TABLE search_chunks ADD COLUMN content_hash TEXT;
      CREATE INDEX idx_search_chunks_raw_content_hash
        ON search_chunks(project_id, content_hash, doc_date, doc_id)
        WHERE field = 'raw' AND content_hash IS NOT NULL;
      INSERT OR IGNORE INTO search_dirty (doc_type, doc_id)
      SELECT 'session', id FROM sessions;
    `,
  },
  {
    version: 21,
    name: "knowledge-page-review-checkpoint",
    sql: `
      ALTER TABLE knowledge_pages
        ADD COLUMN checked_through_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL;
    `,
  },
  {
    version: 22,
    name: "outstanding-items",
    sql: `
      CREATE TABLE outstanding_items (
        id TEXT PRIMARY KEY,
        source_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'not_needed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_outstanding_items_project_status
        ON outstanding_items(project_id, status, source_session_id, position);
      CREATE INDEX idx_outstanding_items_session
        ON outstanding_items(source_session_id, position, id);

      CREATE TABLE outstanding_item_events (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES outstanding_items(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        from_status TEXT CHECK (from_status IS NULL OR from_status IN ('pending', 'completed', 'not_needed')),
        to_status TEXT NOT NULL CHECK (to_status IN ('pending', 'completed', 'not_needed')),
        source TEXT NOT NULL CHECK (source IN ('agent', 'web', 'migration')),
        actor_session_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_outstanding_item_events_item ON outstanding_item_events(item_id, created_at, id);
      CREATE INDEX idx_outstanding_item_events_project ON outstanding_item_events(project_id, created_at);
      CREATE TRIGGER trg_outstanding_item_events_no_update
        BEFORE UPDATE ON outstanding_item_events BEGIN
          SELECT RAISE(ABORT, 'outstanding item events are append-only');
        END;
      CREATE TRIGGER trg_outstanding_item_events_no_delete
        BEFORE DELETE ON outstanding_item_events
        WHEN EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id) BEGIN
          SELECT RAISE(ABORT, 'outstanding item events are append-only');
        END;

      CREATE TEMP TABLE outstanding_items_migration_backfill (
        id TEXT NOT NULL,
        source_session_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO outstanding_items_migration_backfill
      SELECT lower(hex(randomblob(16))), s.id, s.project_id, CAST(step.key AS INTEGER), step.value,
             s.created_at, COALESCE(s.updated_at, s.created_at)
      FROM sessions s
      JOIN json_each(
        CASE
          WHEN json_valid(s.work_summary_json) THEN
            CASE
              WHEN json_type(s.work_summary_json, '$.nextSteps') = 'array'
                THEN json_extract(s.work_summary_json, '$.nextSteps')
              ELSE '[]'
            END
          ELSE '[]'
        END
      ) AS step
      WHERE step.type = 'text' AND length(trim(step.value)) > 0;
      INSERT INTO outstanding_items (
        id, source_session_id, project_id, position, text, status, created_at, updated_at
      )
      SELECT id, source_session_id, project_id, position, text, 'pending', created_at, updated_at
      FROM outstanding_items_migration_backfill;
      INSERT INTO outstanding_item_events (
        id, item_id, project_id, from_status, to_status, source, actor_session_id, created_at
      )
      SELECT lower(hex(randomblob(16))), id, project_id, NULL, 'pending', 'migration', NULL, updated_at
      FROM outstanding_items_migration_backfill;
      DROP TABLE outstanding_items_migration_backfill;
    `,
  },
  {
    version: 23,
    name: "outstanding-cleanup-review",
    sql: `
      CREATE UNIQUE INDEX idx_sessions_id_project ON sessions(id, project_id);
      CREATE UNIQUE INDEX idx_outstanding_items_id_project ON outstanding_items(id, project_id);
      CREATE TABLE outstanding_cleanup_requests (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK (status IN ('pending', 'awaiting_review', 'completed', 'cancelled')),
        requested_at TEXT NOT NULL,
        completed_at TEXT,
        item_count INTEGER NOT NULL CHECK (item_count >= 0),
        UNIQUE (id, project_id)
      );
      CREATE UNIQUE INDEX idx_outstanding_cleanup_active_project ON outstanding_cleanup_requests(project_id)
        WHERE status IN ('pending', 'awaiting_review');
      CREATE INDEX idx_outstanding_cleanup_requests_date ON outstanding_cleanup_requests(project_id, requested_at, id);
      CREATE TABLE outstanding_cleanup_submissions (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (request_id, idempotency_key),
        UNIQUE (id, request_id, project_id),
        FOREIGN KEY (request_id, project_id) REFERENCES outstanding_cleanup_requests(id, project_id) ON DELETE CASCADE
      );
      CREATE TABLE outstanding_cleanup_request_items (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        source_session_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK (position >= 0),
        text TEXT NOT NULL,
        item_updated_at TEXT NOT NULL,
        source_updated_at TEXT NOT NULL,
        source_fingerprint TEXT NOT NULL,
        source_completed_at TEXT NOT NULL,
        examined_submission_id TEXT,
        UNIQUE (request_id, item_id),
        UNIQUE (request_id, position),
        UNIQUE (id, request_id, project_id),
        FOREIGN KEY (request_id, project_id) REFERENCES outstanding_cleanup_requests(id, project_id) ON DELETE CASCADE,
        FOREIGN KEY (item_id, project_id) REFERENCES outstanding_items(id, project_id) ON DELETE CASCADE,
        FOREIGN KEY (source_session_id, project_id) REFERENCES sessions(id, project_id) ON DELETE CASCADE,
        FOREIGN KEY (examined_submission_id, request_id, project_id)
          REFERENCES outstanding_cleanup_submissions(id, request_id, project_id) ON DELETE CASCADE
      );
      CREATE INDEX idx_outstanding_cleanup_items_page ON outstanding_cleanup_request_items(request_id, position);
      CREATE TABLE outstanding_cleanup_proposals (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        request_item_id TEXT NOT NULL UNIQUE,
        submission_id TEXT NOT NULL,
        target_status TEXT NOT NULL CHECK (target_status IN ('completed', 'not_needed')),
        reason TEXT NOT NULL,
        review_status TEXT NOT NULL CHECK (review_status IN ('pending', 'accepted', 'rejected')),
        created_at TEXT NOT NULL,
        decided_at TEXT,
        UNIQUE (id, project_id),
        FOREIGN KEY (request_id, project_id) REFERENCES outstanding_cleanup_requests(id, project_id) ON DELETE CASCADE,
        FOREIGN KEY (request_item_id, request_id, project_id)
          REFERENCES outstanding_cleanup_request_items(id, request_id, project_id) ON DELETE CASCADE,
        FOREIGN KEY (submission_id, request_id, project_id)
          REFERENCES outstanding_cleanup_submissions(id, request_id, project_id) ON DELETE CASCADE
      );
      CREATE INDEX idx_outstanding_cleanup_proposals_review ON outstanding_cleanup_proposals(request_id, review_status, created_at, id);
      CREATE TABLE outstanding_cleanup_proposal_evidence (
        id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        session_updated_at TEXT NOT NULL,
        session_fingerprint TEXT NOT NULL,
        session_completed_at TEXT NOT NULL,
        UNIQUE (proposal_id, session_id),
        FOREIGN KEY (proposal_id, project_id) REFERENCES outstanding_cleanup_proposals(id, project_id) ON DELETE CASCADE,
        FOREIGN KEY (session_id, project_id) REFERENCES sessions(id, project_id) ON DELETE CASCADE
      );
      CREATE INDEX idx_outstanding_cleanup_evidence_proposal ON outstanding_cleanup_proposal_evidence(proposal_id, session_id);
      ALTER TABLE outstanding_item_events ADD COLUMN cleanup_request_id TEXT
        REFERENCES outstanding_cleanup_requests(id) ON DELETE CASCADE;
      ALTER TABLE outstanding_item_events ADD COLUMN cleanup_proposal_id TEXT
        REFERENCES outstanding_cleanup_proposals(id) ON DELETE CASCADE;
      CREATE TRIGGER trg_outstanding_cleanup_event_scope
        BEFORE INSERT ON outstanding_item_events
        WHEN NEW.cleanup_request_id IS NOT NULL OR NEW.cleanup_proposal_id IS NOT NULL BEGIN
          SELECT CASE WHEN NEW.source <> 'web'
            OR NEW.cleanup_request_id IS NULL OR NEW.cleanup_proposal_id IS NULL
            OR NOT EXISTS (
              SELECT 1 FROM outstanding_cleanup_proposals cp
              JOIN outstanding_cleanup_request_items ci ON ci.id = cp.request_item_id
              WHERE cp.id = NEW.cleanup_proposal_id AND cp.request_id = NEW.cleanup_request_id
                AND cp.project_id = NEW.project_id AND ci.item_id = NEW.item_id
                AND cp.review_status = 'accepted' AND cp.target_status = NEW.to_status
            ) THEN RAISE(ABORT, 'invalid cleanup audit scope') END;
        END;
    `,
  },
  {
    version: 24,
    name: "session-agent-source",
    sql: `
      ALTER TABLE sessions ADD COLUMN agent_client TEXT;
      ALTER TABLE sessions ADD COLUMN agent_model TEXT;
    `,
  },
  {
    version: 25,
    name: "agent-read-audit",
    sql: `
      CREATE TABLE agent_read_audit (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        tool TEXT NOT NULL,
        agent_client TEXT,
        project_id TEXT,
        outcome TEXT NOT NULL,
        returned_count INTEGER NOT NULL DEFAULT 0,
        session_ids_json TEXT NOT NULL DEFAULT '[]',
        knowledge_ids_json TEXT NOT NULL DEFAULT '[]',
        omitted_session_count INTEGER NOT NULL DEFAULT 0,
        omitted_knowledge_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_agent_read_audit_created ON agent_read_audit(created_at);
      CREATE INDEX idx_agent_read_audit_project ON agent_read_audit(project_id, created_at);
      CREATE TABLE agent_read_audit_records (
        audit_id TEXT NOT NULL REFERENCES agent_read_audit(id) ON DELETE CASCADE,
        record_type TEXT NOT NULL CHECK (record_type IN ('session', 'knowledge')),
        record_id TEXT NOT NULL,
        PRIMARY KEY (audit_id, record_type, record_id)
      );
      CREATE INDEX idx_agent_read_audit_records_record ON agent_read_audit_records(record_type, record_id);
    `,
  },
  {
    version: 26,
    name: "session-permanent-deletion",
    sql: `
      CREATE TABLE session_deletion_audit (
        id TEXT PRIMARY KEY,
        deleted_at TEXT NOT NULL,
        session_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        deleted_counts_json TEXT NOT NULL
      );
      CREATE INDEX idx_session_deletion_audit_project ON session_deletion_audit(project_id, deleted_at DESC);

      -- Item events stay append-only while their item exists; deleting the item's source Session
      -- cascades through the item, and only then may its history go with it.
      DROP TRIGGER IF EXISTS trg_outstanding_item_events_no_delete;
      CREATE TRIGGER trg_outstanding_item_events_no_delete
        BEFORE DELETE ON outstanding_item_events
        WHEN EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
          AND EXISTS (SELECT 1 FROM outstanding_items WHERE id = OLD.item_id) BEGIN
          SELECT RAISE(ABORT, 'outstanding item events are append-only');
        END;
    `,
  },
  {
    version: 27,
    name: "versioned-architecture-diagrams",
    sql: `
      CREATE TABLE session_diagrams_v27 (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('mermaid', 'architecture')),
        format_version INTEGER NOT NULL DEFAULT 1 CHECK (format_version >= 1),
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        voided_at TEXT,
        void_reason TEXT,
        UNIQUE (session_id, idempotency_key)
      );
      INSERT INTO session_diagrams_v27
        (id, session_id, project_id, idempotency_key, title, kind, source, created_at, voided_at, void_reason)
        SELECT id, session_id, project_id, idempotency_key, title, kind, source, created_at, voided_at, void_reason
        FROM session_diagrams ORDER BY rowid;
      DROP TABLE session_diagrams;
      ALTER TABLE session_diagrams_v27 RENAME TO session_diagrams;
      CREATE INDEX idx_session_diagrams_session ON session_diagrams(session_id, created_at);
    `,
  },
  {
    version: 28,
    name: "related-work-file-postings",
    sql: `
      CREATE TABLE related_work_paths (
        doc_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        doc_date TEXT NOT NULL,
        PRIMARY KEY (doc_id,path)
      ) WITHOUT ROWID;
      CREATE INDEX idx_related_work_project_path ON related_work_paths(project_id,path,doc_date DESC,doc_id);
      CREATE TABLE related_work_dirty (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE
      ) WITHOUT ROWID;
      CREATE INDEX idx_related_work_dirty_project ON related_work_dirty(project_id,session_id);
      INSERT INTO related_work_dirty SELECT id,project_id FROM sessions WHERE project_id IS NOT NULL;
      CREATE TRIGGER trg_related_work_insert AFTER INSERT ON sessions BEGIN
        INSERT INTO related_work_dirty VALUES (NEW.id,NEW.project_id) ON CONFLICT(session_id) DO UPDATE SET project_id=excluded.project_id;
      END;
      CREATE TRIGGER trg_related_work_update AFTER UPDATE ON sessions BEGIN
        INSERT INTO related_work_dirty VALUES (NEW.id,NEW.project_id) ON CONFLICT(session_id) DO UPDATE SET project_id=excluded.project_id;
      END;
      CREATE TRIGGER trg_related_work_project_update AFTER UPDATE OF root_path,name,status ON projects BEGIN
        INSERT OR IGNORE INTO related_work_dirty SELECT id,project_id FROM sessions WHERE project_id=NEW.id;
      END;
    `,
  },
  {
    version: 29,
    name: "report-presentation-revisions",
    sql: `CREATE TABLE report_presentations (
      id TEXT PRIMARY KEY,
      summary_id TEXT NOT NULL REFERENCES report_summaries(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision>0),
      state_json TEXT NOT NULL,
      actor TEXT NOT NULL CHECK(actor='web'),
      created_at TEXT NOT NULL,
      UNIQUE(summary_id,revision)
    );`,
  },
  {
    version: 30,
    name: "attention-display-preferences",
    sql: `CREATE TABLE attention_preferences (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('synthesis','backfill','cleanup','decision','knowledge','knowledge_page','outstanding','metadata')),
      source_id TEXT NOT NULL,
      source_revision TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('visible','hidden','snoozed')),
      snoozed_until TEXT,
      revision INTEGER NOT NULL CHECK(revision>0),
      updated_at TEXT NOT NULL,
      UNIQUE(project_id,kind,source_id),
      CHECK((state='snoozed' AND snoozed_until IS NOT NULL) OR (state!='snoozed' AND snoozed_until IS NULL))
    );
    CREATE TRIGGER attention_decision_deleted AFTER DELETE ON session_decisions BEGIN
      DELETE FROM attention_preferences WHERE kind='decision' AND source_id=OLD.id;
    END;
    CREATE TRIGGER attention_knowledge_deleted AFTER DELETE ON knowledge BEGIN
      DELETE FROM attention_preferences WHERE kind='knowledge' AND source_id=OLD.id;
    END;
    CREATE TRIGGER attention_page_deleted AFTER DELETE ON knowledge_pages BEGIN
      DELETE FROM attention_preferences WHERE kind='knowledge_page' AND source_id=OLD.id;
    END;
    CREATE TRIGGER attention_synthesis_deleted AFTER DELETE ON report_synthesis_requests BEGIN
      DELETE FROM attention_preferences WHERE kind='synthesis' AND source_id=OLD.id;
    END;
    CREATE TRIGGER attention_backfill_deleted AFTER DELETE ON metadata_backfill_requests BEGIN
      DELETE FROM attention_preferences WHERE kind='backfill' AND source_id=OLD.id;
    END;
    CREATE TRIGGER attention_cleanup_deleted AFTER DELETE ON outstanding_cleanup_requests BEGIN
      DELETE FROM attention_preferences WHERE kind='cleanup' AND source_id=OLD.id;
    END;`,
  },
  {
    version: 31,
    name: "database-change-revisions",
    sql: `${changeRevisionsTableSql}\n${projectDataRevisionTriggersSql(MIGRATION_31_PROJECT_DATA_TABLES)}\n${agentReadRevisionTriggersSql}`,
  },
  {
    version: 32,
    name: "agent-read-audit-timing",
    // Older rows keep NULL: their duration and failure code are unknown, not zero or ok.
    sql: `ALTER TABLE agent_read_audit ADD COLUMN duration_ms INTEGER;
    ALTER TABLE agent_read_audit ADD COLUMN error_code TEXT;`,
  },
  {
    version: 33,
    name: "candidate-overlaps-and-session-lookups",
    sql: `ALTER TABLE knowledge_candidates ADD COLUMN overlaps_json TEXT;
    CREATE INDEX idx_sessions_commit_sha ON sessions(commit_sha);
    CREATE INDEX idx_sessions_live_project ON sessions(project_id) WHERE voided_at IS NULL;`,
  },
  {
    version: 34,
    name: "knowledge-page-session-coverage",
    // Not a reference: a deleted Session still marks the same position.
    sql: `ALTER TABLE knowledge_pages ADD COLUMN covered_through_completed_at TEXT;
    ALTER TABLE knowledge_pages ADD COLUMN covered_through_session_id TEXT;`,
  },
  {
    version: 35,
    name: "agent-read-audit-response-chars",
    // NULL means unknown, not 0.
    sql: `ALTER TABLE agent_read_audit ADD COLUMN response_chars INTEGER;`,
  },
  {
    version: 36,
    name: "agent-review-requests",
    // No backfill: a reviewed decision or decided candidate whose reviewed_by is NULL (every row reviewed before this
    // migration, and rows imported from schema 31-35 exports) reads as reviewed by the user, with no reason.
    // The snapshot items deliberately have no foreign key to session_decisions (replaceSessionDecisions deletes and
    // reinserts rows under the same id, which would cascade-delete the snapshot) or to knowledge_candidates; a missing
    // row reads as stale.
    sql: `
      CREATE TABLE agent_review_requests (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
        requested_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        failure_reason TEXT,
        item_count INTEGER NOT NULL CHECK (item_count >= 0),
        omitted_count INTEGER NOT NULL DEFAULT 0 CHECK (omitted_count >= 0),
        UNIQUE (id, project_id)
      );
      CREATE UNIQUE INDEX idx_agent_review_requests_open_project ON agent_review_requests(project_id)
        WHERE status IN ('pending', 'processing', 'failed');
      CREATE INDEX idx_agent_review_requests_date ON agent_review_requests(project_id, requested_at, id);
      CREATE TABLE agent_review_submissions (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        results_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (request_id, idempotency_key),
        FOREIGN KEY (request_id, project_id) REFERENCES agent_review_requests(id, project_id) ON DELETE CASCADE
      );
      CREATE TABLE agent_review_request_items (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        item_kind TEXT NOT NULL CHECK (item_kind IN ('decision', 'candidate')),
        item_id TEXT NOT NULL,
        source_session_id TEXT,
        position INTEGER NOT NULL CHECK (position >= 0),
        fingerprint TEXT NOT NULL,
        submission_id TEXT,
        verdict TEXT CHECK (verdict IN ('confirm', 'reject', 'promote', 'accept')),
        outcome TEXT CHECK (outcome IN ('applied', 'skipped_stale', 'skipped_reviewed')),
        reason TEXT,
        knowledge_id TEXT REFERENCES knowledge(id) ON DELETE SET NULL,
        decided_at TEXT,
        overturned_at TEXT,
        UNIQUE (request_id, item_kind, item_id),
        UNIQUE (request_id, position),
        FOREIGN KEY (request_id, project_id) REFERENCES agent_review_requests(id, project_id) ON DELETE CASCADE
      );
      CREATE INDEX idx_agent_review_items_item ON agent_review_request_items(project_id, item_kind, item_id);
      CREATE INDEX idx_agent_review_items_source_session ON agent_review_request_items(source_session_id)
        WHERE source_session_id IS NOT NULL;
      ALTER TABLE session_decisions ADD COLUMN reviewed_by TEXT CHECK (reviewed_by IN ('user', 'agent'));
      ALTER TABLE session_decisions ADD COLUMN review_reason TEXT;
      ALTER TABLE session_decisions ADD COLUMN review_request_id TEXT REFERENCES agent_review_requests(id) ON DELETE SET NULL;
      ALTER TABLE knowledge_candidates ADD COLUMN reviewed_by TEXT CHECK (reviewed_by IN ('user', 'agent'));
      ALTER TABLE knowledge_candidates ADD COLUMN review_reason TEXT;
      ALTER TABLE knowledge_candidates ADD COLUMN review_request_id TEXT REFERENCES agent_review_requests(id) ON DELETE SET NULL;
      CREATE INDEX idx_session_decisions_agent_reviewed ON session_decisions(project_id, reviewed_by, reviewed_at)
        WHERE origin = 'agent_autonomous';
      CREATE INDEX idx_knowledge_candidates_reviewed_by ON knowledge_candidates(project_id, reviewed_by, decided_at);
      ${projectDataRevisionTriggersSql(["agent_review_requests", "agent_review_submissions", "agent_review_request_items"])}
    `,
  },
  {
    version: 37,
    name: "knowledge-page-deletion-audit",
    sql: `
      CREATE TABLE knowledge_page_deletion_audit (
        id TEXT PRIMARY KEY,
        deleted_at TEXT NOT NULL,
        page_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        deleted_counts_json TEXT NOT NULL
      );
      CREATE INDEX idx_knowledge_page_deletion_audit_page ON knowledge_page_deletion_audit(page_id);
    `,
  },
  {
    version: 38,
    name: "agent-review-knowledge-items",
    // SQLite cannot widen a CHECK in place, so the table is rebuilt by copy, not RENAME: RENAME re-checks every
    // trigger in the schema. Indexes and data-revision triggers are created again. Like the other kinds, a knowledge
    // item has no foreign key, so a deleted Knowledge reads as stale.
    sql: `
      CREATE TEMP TABLE agent_review_request_items_v37 AS SELECT * FROM agent_review_request_items ORDER BY rowid;
      DROP TABLE agent_review_request_items;
      CREATE TABLE agent_review_request_items (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        item_kind TEXT NOT NULL CHECK (item_kind IN ('decision', 'candidate', 'knowledge')),
        item_id TEXT NOT NULL,
        source_session_id TEXT,
        position INTEGER NOT NULL CHECK (position >= 0),
        fingerprint TEXT NOT NULL,
        submission_id TEXT,
        verdict TEXT CHECK (verdict IN ('confirm', 'reject', 'promote', 'accept', 'archive', 'supersede')),
        outcome TEXT CHECK (outcome IN ('applied', 'skipped_stale', 'skipped_reviewed')),
        reason TEXT,
        knowledge_id TEXT REFERENCES knowledge(id) ON DELETE SET NULL,
        decided_at TEXT,
        overturned_at TEXT,
        UNIQUE (request_id, item_kind, item_id),
        UNIQUE (request_id, position),
        FOREIGN KEY (request_id, project_id) REFERENCES agent_review_requests(id, project_id) ON DELETE CASCADE
      );
      INSERT INTO agent_review_request_items
        (id, request_id, project_id, item_kind, item_id, source_session_id, position, fingerprint, submission_id,
         verdict, outcome, reason, knowledge_id, decided_at, overturned_at)
        SELECT id, request_id, project_id, item_kind, item_id, source_session_id, position, fingerprint, submission_id,
               verdict, outcome, reason, knowledge_id, decided_at, overturned_at
        FROM temp.agent_review_request_items_v37 ORDER BY rowid;
      DROP TABLE temp.agent_review_request_items_v37;
      CREATE INDEX idx_agent_review_items_item ON agent_review_request_items(project_id, item_kind, item_id);
      CREATE INDEX idx_agent_review_items_source_session ON agent_review_request_items(source_session_id)
        WHERE source_session_id IS NOT NULL;
      ${projectDataRevisionTriggersSql(["agent_review_request_items"])}
    `,
  },
  {
    version: 39,
    name: "agent-read-audit-connection-id",
    // NULL never matches a connection.
    sql: `ALTER TABLE agent_read_audit ADD COLUMN connection_id TEXT;`,
  },
  {
    version: 40,
    name: "agent-review-completion-pages",
    sql: `ALTER TABLE agent_review_requests ADD COLUMN completion_pages_json TEXT;`,
  },
  {
    version: 41,
    name: "knowledge-conventions",
    sql: `
      ALTER TABLE knowledge ADD COLUMN convention_confirmed_at TEXT;
      ALTER TABLE knowledge ADD COLUMN convention_withdrawal_json TEXT;
    `,
  },
  {
    version: 42,
    name: "session-content-updated-at",
    // NULL means "use updated_at". Only rows whose last touch matches a link, a linked Session's own update, evidence or a diagram event get a value,
    // their newest content record. The backfill is not a data change, so the revision and index queues are restored.
    sql: `
      ALTER TABLE sessions ADD COLUMN content_updated_at TEXT;
      CREATE TEMP TABLE migration_42_revision AS SELECT data_revision FROM change_revisions WHERE singleton = 1;
      CREATE TEMP TABLE migration_42_search AS SELECT doc_type, doc_id FROM search_dirty;
      CREATE TEMP TABLE migration_42_related AS SELECT session_id, project_id FROM related_work_dirty;
      UPDATE sessions SET content_updated_at = MAX(
        created_at,
        COALESCE(completed_at, ''),
        COALESCE((SELECT MAX(created_at) FROM session_summary_updates u WHERE u.session_id = sessions.id), ''),
        COALESCE((SELECT MAX(created_at) FROM session_work_summary_updates u WHERE u.session_id = sessions.id), ''),
        COALESCE((SELECT MAX(created_at) FROM session_verification_updates u WHERE u.session_id = sessions.id), ''),
        COALESCE((SELECT MAX(occurred_at) FROM void_audit a
                  WHERE a.session_id = sessions.id AND a.target_type = 'session'), ''),
        COALESCE((SELECT MAX(occurred_at) FROM work_events e
                  WHERE e.session_id = sessions.id AND json_valid(e.details_json)
                    AND json_extract(e.details_json, '$.field') IN ('title', 'completedAt', 'startedAt')), '')
      )
      WHERE EXISTS (SELECT 1 FROM session_links l
                    WHERE (l.session_id = sessions.id OR l.related_session_id = sessions.id)
                      AND l.created_at = sessions.updated_at)
        OR EXISTS (SELECT 1 FROM session_links l
                   JOIN sessions o ON o.id = CASE WHEN l.session_id = sessions.id THEN l.related_session_id ELSE l.session_id END
                   WHERE (l.session_id = sessions.id OR l.related_session_id = sessions.id)
                     AND (o.updated_at = sessions.updated_at OR o.completed_at = sessions.updated_at))
        OR EXISTS (SELECT 1 FROM evidence v WHERE v.session_id = sessions.id AND v.captured_at = sessions.updated_at)
        OR EXISTS (SELECT 1 FROM void_audit a
                   WHERE a.session_id = sessions.id AND a.target_type = 'evidence' AND a.occurred_at = sessions.updated_at)
        OR EXISTS (SELECT 1 FROM session_diagrams d WHERE d.session_id = sessions.id AND d.voided_at = sessions.updated_at);
      UPDATE change_revisions SET data_revision = (SELECT data_revision FROM temp.migration_42_revision) WHERE singleton = 1;
      DELETE FROM search_dirty;
      INSERT INTO search_dirty SELECT doc_type, doc_id FROM temp.migration_42_search;
      DELETE FROM related_work_dirty;
      INSERT INTO related_work_dirty SELECT session_id, project_id FROM temp.migration_42_related;
      DROP TABLE temp.migration_42_revision;
      DROP TABLE temp.migration_42_search;
      DROP TABLE temp.migration_42_related;
    `,
  },
  {
    version: 43,
    name: "outstanding-cleanup-direct-apply",
    // Verdicts now change the item at submission, so proposals still pending were never applied: they are closed as rejected (decided_at stays empty, so an acceptance made on another machine still wins on import) and their items stay pending.
    sql: `
      ALTER TABLE outstanding_cleanup_proposals ADD COLUMN kind TEXT NOT NULL DEFAULT 'resolution'
        CHECK (kind IN ('resolution', 'acknowledged'));
      UPDATE outstanding_cleanup_proposals
        SET review_status = 'rejected'
        WHERE review_status = 'pending';
      UPDATE outstanding_cleanup_requests
        SET status = 'completed', completed_at = COALESCE(completed_at, requested_at)
        WHERE status = 'awaiting_review';
      DROP TRIGGER trg_outstanding_cleanup_event_scope;
      CREATE TRIGGER trg_outstanding_cleanup_event_scope
        BEFORE INSERT ON outstanding_item_events
        WHEN NEW.cleanup_request_id IS NOT NULL OR NEW.cleanup_proposal_id IS NOT NULL BEGIN
          SELECT CASE WHEN NEW.source NOT IN ('web', 'agent')
            OR NEW.cleanup_request_id IS NULL OR NEW.cleanup_proposal_id IS NULL
            OR NEW.from_status IS NOT 'pending'
            OR NOT EXISTS (
              SELECT 1 FROM outstanding_cleanup_proposals cp
              JOIN outstanding_cleanup_request_items ci ON ci.id = cp.request_item_id
              WHERE cp.id = NEW.cleanup_proposal_id AND cp.request_id = NEW.cleanup_request_id
                AND cp.project_id = NEW.project_id AND ci.item_id = NEW.item_id
                AND cp.review_status = 'accepted' AND cp.target_status = NEW.to_status
            ) THEN RAISE(ABORT, 'invalid cleanup audit scope') END;
        END;
    `,
  },
  {
    version: 44,
    name: "void-state-changed-at",
    // NULL means "active with unprovable history": only rows that were never voided and carry no audit can have it. The backfill is not a data change, so the revision and index queues are restored.
    sql: `
      ALTER TABLE evidence ADD COLUMN state_changed_at TEXT;
      ALTER TABLE session_diagrams ADD COLUMN state_changed_at TEXT;
      CREATE TEMP TABLE migration_44_revision AS SELECT data_revision FROM change_revisions WHERE singleton = 1;
      CREATE TEMP TABLE migration_44_search AS SELECT doc_type, doc_id FROM search_dirty;
      CREATE TEMP TABLE migration_44_related AS SELECT session_id, project_id FROM related_work_dirty;
      UPDATE evidence SET state_changed_at = COALESCE(
        (SELECT MAX(occurred_at) FROM void_audit WHERE target_type = 'evidence' AND target_id = evidence.id),
        captured_at
      );
      UPDATE session_diagrams SET state_changed_at = voided_at;
      UPDATE change_revisions SET data_revision = (SELECT data_revision FROM temp.migration_44_revision) WHERE singleton = 1;
      DELETE FROM search_dirty;
      INSERT INTO search_dirty SELECT doc_type, doc_id FROM temp.migration_44_search;
      DELETE FROM related_work_dirty;
      INSERT INTO related_work_dirty SELECT session_id, project_id FROM temp.migration_44_related;
      DROP TABLE temp.migration_44_revision;
      DROP TABLE temp.migration_44_search;
      DROP TABLE temp.migration_44_related;
    `,
  },
  {
    version: 45,
    name: "search-symbol-language-tokens",
    // Indexed text used to lose C++, C# and F#, and a document whose only such text is a title has no index rows to find. Every document is re-tokenized.
    sql: `
      INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'session', id FROM sessions;
      INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'knowledge', id FROM knowledge;
    `,
  },
  {
    version: 46,
    name: "session-receipt-revision",
    // Local-only and never exported. 0 means "already seen": existing Sessions and pages stay equal, so an upgrade offers nothing for review.
    sql: `
      ALTER TABLE sessions ADD COLUMN receipt_revision INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE knowledge_pages ADD COLUMN reviewed_through_revision INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_sessions_project_receipt ON sessions(project_id, receipt_revision) WHERE receipt_revision > 0;
    `,
  },
  {
    // Provisional number: renumbered after a merge of main that adds a migration. Indexes only: no data change, no trigger.
    version: 47,
    name: "bounded-query-indexes",
    sql: `
      -- Sessions of one project in display order (completed_at) and in walk order (created_at), each with a unique tail.
      CREATE INDEX idx_sessions_project_completed_id ON sessions(project_id, completed_at DESC, id DESC);
      CREATE INDEX idx_sessions_project_created_id ON sessions(project_id, created_at DESC, id DESC);
      -- A project's live (not voided) Sessions in display order, which is also the only index the exact page total reads.
      CREATE INDEX idx_sessions_project_voided_completed ON sessions(project_id, voided_at, completed_at DESC, id DESC);
      -- Walk order across projects.
      CREATE INDEX idx_sessions_created_id ON sessions(created_at DESC, id DESC);
      -- Feedback of one Knowledge in keyset order (occurred_at, id); the ID tail replaces the rowid tie-break.
      DROP INDEX IF EXISTS idx_knowledge_feedback_knowledge;
      CREATE INDEX idx_knowledge_feedback_knowledge_occurred_id ON knowledge_feedback(knowledge_id, occurred_at DESC, id DESC);
      -- The order of a Knowledge record's audit rows within one millisecond: each row is one before/after step. Exported
      -- (format 2); existing rows are numbered once per Knowledge in (occurred_at, rowid) order. Not unique: an import
      -- merges histories, and a row from a format-1 file gets 0 and falls back to its walk_seq (migration 55).
      -- The numbering changes an exported value, so the data revision moves with it (once per row, by the trigger).
      -- OR ROLLBACK: no constraint here can fail, and without the statement-level undo an abort would need, SQLite keeps
      -- no statement journal (a copy of the table, in the temporary folder, outside max_page_count; B32 round 5, MF-C).
      ALTER TABLE knowledge_audit ADD COLUMN sequence INTEGER NOT NULL DEFAULT 0;
      UPDATE OR ROLLBACK knowledge_audit SET sequence = numbered.n
      FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY knowledge_id ORDER BY occurred_at, rowid) AS n FROM knowledge_audit) AS numbered
      WHERE numbered.id = knowledge_audit.id;
      -- A decided candidate always has a decision time, which its list orders by; every write sets one, so this only
      -- covers a row that never had one.
      UPDATE knowledge_candidates SET decided_at = created_at WHERE status <> 'proposed' AND decided_at IS NULL;
      DROP INDEX IF EXISTS idx_knowledge_audit_knowledge_occurred;
      CREATE INDEX idx_knowledge_audit_knowledge_occurred ON knowledge_audit(knowledge_id, occurred_at DESC, sequence DESC, id DESC);
      -- Candidate lists of one project in keyset order: one status by creation (pending) or by decision (decided), and the
      -- Agent-reviewed list by decision. The status index keeps its name; its prefix also serves the exact list total.
      DROP INDEX IF EXISTS idx_knowledge_candidates_project_status;
      CREATE INDEX idx_knowledge_candidates_project_status ON knowledge_candidates(project_id, status, created_at DESC, id DESC);
      CREATE INDEX idx_knowledge_candidates_project_status_decided ON knowledge_candidates(project_id, status, decided_at DESC, id DESC);
      DROP INDEX IF EXISTS idx_knowledge_candidates_reviewed_by;
      CREATE INDEX idx_knowledge_candidates_reviewed_by ON knowledge_candidates(project_id, reviewed_by, decided_at DESC, id DESC);
      -- Agent verdicts of one project and item kind, latest first: the reviewed Knowledge list walks it.
      CREATE INDEX idx_agent_review_items_project_kind_decided ON agent_review_request_items(project_id, item_kind, decided_at DESC, id DESC);
      -- The timeline stream of one project: created and superseding Knowledge by creation, feedback by time.
      CREATE INDEX idx_knowledge_project_created_id ON knowledge(project_id, created_at DESC, id DESC);
      CREATE INDEX idx_knowledge_project_superseding ON knowledge(project_id, created_at DESC, id DESC)
        WHERE supersedes_id IS NOT NULL;
      CREATE INDEX idx_knowledge_feedback_project_occurred_id ON knowledge_feedback(project_id, occurred_at DESC, id DESC);
    `,
  },
  {
    version: 48,
    name: "kept-record-states",
    // A reviewed decision, a withdrawn confirmation and a removed link stay as rows with a state, so an import from
    // another computer cannot bring them back. ADD COLUMN only: no table rebuild.
    //
    // Repair: before this version a withdrawal deleted the manual confirmation's feedback row. Such a confirmation is
    // still recognisable: its audit row (same ID as the feedback row) set lastConfirmedAt to its own time with no
    // confirming Session, and no feedback row has that ID. It is put back as reversed, at the time of the audit row that
    // took that confirmation back, so the next import from the other computer lands on a reversed row. A Knowledge item
    // that still shows the confirmation as its last one was not withdrawn (its feedback row was never imported), so it is
    // left alone. An older confirmation whose row was never imported looks like a withdrawn one and is put back as
    // reversed, which counts for nothing.
    sql: `
      ALTER TABLE session_decisions ADD COLUMN retired_at TEXT;
      ALTER TABLE knowledge_feedback ADD COLUMN reversed_at TEXT;
      ALTER TABLE session_links ADD COLUMN removed_at TEXT;
      ALTER TABLE session_links ADD COLUMN changed_at TEXT;
      INSERT OR IGNORE INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at, reversed_at)
      SELECT a.id, a.knowledge_id, a.project_id, NULL, 'manual_confirm', a.occurred_at,
             COALESCE(
               (SELECT MIN(w.occurred_at) FROM knowledge_audit w
                WHERE w.knowledge_id = a.knowledge_id AND w.action = 'updated' AND w.occurred_at >= a.occurred_at
                  AND w.id <> a.id AND json_valid(w.before_json) AND json_valid(w.after_json)
                  AND json_extract(w.before_json, '$.lastConfirmedAt') = a.occurred_at
                  AND COALESCE(json_extract(w.after_json, '$.lastConfirmedAt'), '') <> a.occurred_at),
               a.occurred_at)
      FROM knowledge_audit a
      JOIN knowledge k ON k.id = a.knowledge_id AND k.project_id = a.project_id
      WHERE a.action = 'updated' AND json_valid(a.after_json) AND json_valid(a.changed_fields_json)
        AND EXISTS (SELECT 1 FROM json_each(a.changed_fields_json) WHERE value = 'lastConfirmedAt')
        AND json_extract(a.after_json, '$.lastConfirmedAt') = a.occurred_at
        AND json_extract(a.after_json, '$.lastConfirmedSessionId') IS NULL
        AND (a.before_json IS NULL OR NOT json_valid(a.before_json)
             OR COALESCE(json_extract(a.before_json, '$.lastConfirmedAt'), '') <> a.occurred_at)
        AND k.last_confirmed_at IS NOT a.occurred_at
        AND NOT EXISTS (SELECT 1 FROM knowledge_feedback f WHERE f.id = a.id);
    `,
  },
  {
    version: 49,
    name: "candidate-context-indexes",
    sql: `
      -- One project's Knowledge of one status, latest change first: the existing-Knowledge titles of a candidate request
      -- and the Knowledge list page read the newest rows and stop at the LIMIT instead of sorting the whole status.
      CREATE INDEX idx_knowledge_project_status_updated_id ON knowledge(project_id, status, updated_at DESC, id DESC);
      -- Outstanding item IDs of one project and status in ID order: the select-all walk reads its page from the index.
      CREATE INDEX idx_outstanding_items_project_status_id ON outstanding_items(project_id, status, id);
      -- Requests left in processing: the stale-request check on every candidate read looks only at these.
      CREATE INDEX idx_knowledge_candidate_requests_processing ON knowledge_candidate_requests(started_at)
        WHERE status = 'processing';
    `,
  },
  {
    version: 50,
    name: "report-request-time-zone",
    // The IANA zone whose calendar days a report synthesis request's range names, set when it is created and exported
    // with it. A request from before this version was created in the server's zone, so the upgrade stores that zone.
    // It is an exported value, so the data revision moves with it (once per row, by the trigger). A row a format-1
    // file brings has no zone and is read in the server's zone.
    sql: `ALTER TABLE report_synthesis_requests ADD COLUMN time_zone TEXT;`,
    after: (db) => {
      db.prepare("UPDATE report_synthesis_requests SET time_zone = ? WHERE time_zone IS NULL").run(
        canonicalTimeZone(localTimeZone()),
      );
    },
  },
  {
    version: 51,
    name: "agent-client-indexes",
    // The Agent filter options (Sessions and the Agent read audit) are read by a loose index scan: one seek per distinct
    // client and per project it has rows in. voided_at answers the live-Session check from the same index.
    sql: `CREATE INDEX idx_sessions_agent_client_project ON sessions(agent_client, project_id, voided_at);
      CREATE INDEX idx_agent_read_audit_client_project ON agent_read_audit(agent_client, project_id);`,
  },
  {
    version: 52,
    name: "list-order-indexes",
    // Lists read in index order instead of sorted. A Session's links, a page at a time in the order they were made: one
    // stream per direction of the live links, merged lazily (a removed link keeps its row, so the indexes cover only the
    // live ones). The tracked projects, in the timeline's order and in ID order (the partitions of an all-projects merge).
    // A Session's raw snapshots in capture order.
    sql: `CREATE INDEX idx_session_links_from_created ON session_links(session_id, created_at, id) WHERE removed_at IS NULL;
      CREATE INDEX idx_session_links_to_created ON session_links(related_session_id, created_at, id)
        WHERE removed_at IS NULL;
      CREATE INDEX idx_projects_status_updated ON projects(status, updated_at DESC, name);
      CREATE INDEX idx_projects_status_id ON projects(status, id);
      CREATE INDEX idx_snapshots_session_captured ON raw_snapshots(session_id, captured_at);`,
  },
  {
    version: 53,
    name: "agent-decision-sequence",
    // The order of one item's Agent decisions is (decided_at, decision_sequence, id): time first, because an import
    // merges two computers' decisions; the sequence orders one computer's decisions inside one millisecond; the ID is
    // the last, arbitrary but stable tie. Exported (format 2), so a format-1 row gets 0 and falls back to its ID.
    // Existing decided rows are numbered once per item in (decided_at, rowid) order: a project has one open request at
    // a time and an item is in a request once, so on this computer row order is decision order. The numbering changes
    // an exported value, so the data revision moves.
    // The effective decision of an item (its greatest applied, not overturned row) is the first entry of its prefix in
    // the partial index: one seek.
    // `knowledge.change_seq` is the record's write stamp (a stamp column of `stampedTableSql`), the reversal's
    // expected-state token. Existing rows start at 0; the counter only grows and is at least 1 after any write, so every
    // later write gives the row a value it never had. No row or counter moves.
    sql: (db) => `ALTER TABLE agent_review_request_items ADD COLUMN decision_sequence INTEGER NOT NULL DEFAULT 0;
      UPDATE agent_review_request_items SET decision_sequence = numbered.n
      FROM (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id, item_kind, item_id ORDER BY decided_at, rowid) AS n
        FROM agent_review_request_items WHERE decided_at IS NOT NULL
      ) AS numbered
      WHERE numbered.id = agent_review_request_items.id;
      CREATE INDEX idx_agent_review_items_effective
        ON agent_review_request_items(project_id, item_kind, item_id, decided_at DESC, decision_sequence DESC, id DESC)
        WHERE outcome = 'applied' AND overturned_at IS NULL;
      ${stampedTableSql(db, { table: "knowledge", stamps: ["change_seq"], previous: [] })}`,
  },
  {
    version: 54,
    name: "session-link-walk-seq",
    // A Session's links are walked in `walk_seq` order (arrival order on this computer; recorded creation order for
    // links from before this migration), through two partial indexes of the live links that replace migration 52's
    // (side, created_at, id) ones: an import that rewrites `created_at` no longer moves a link across a cursor. The
    // relation is in the key, so a read of one relation (a Session's parents, its related Sessions) is a range of its
    // own and the links page merges the four (side, relation) ranges.
    sql: (
      db,
    ) => `${stampedTableSql(db, { table: "session_links", stamps: ["walk_seq"], previous: [], order: "created_at, rowid" })}
      DROP INDEX idx_session_links_from_created;
      DROP INDEX idx_session_links_to_created;
      CREATE INDEX idx_session_links_from_walk ON session_links(session_id, relation, walk_seq) WHERE removed_at IS NULL;
      CREATE INDEX idx_session_links_to_walk ON session_links(related_session_id, relation, walk_seq)
        WHERE removed_at IS NULL;`,
  },
  {
    version: 55,
    name: "keyset-walk-seq",
    // Every keyset list ends its key in `walk_seq` (plan A2.2): the walk lists order by it alone, the display lists by
    // their time and then it. Rows from before this migration keep the order they had (each table is numbered in ID
    // order, and every old key ended in the ID); rows added later are in arrival order on this computer. Each index
    // that ended in `id` now ends in `walk_seq`; the walk indexes become the unique
    // `walk_seq` index of their table. Same number of indexes, under the same names where other readers use them.
    // The numbering moves the data revision once per row; nothing is marked for the search or related-work index.
    sql: (db) => `${keysetWalkSeqSql(db)}
      DROP INDEX idx_sessions_project_completed_id;
      CREATE INDEX idx_sessions_project_completed_walk ON sessions(project_id, completed_at DESC, walk_seq DESC);
      DROP INDEX idx_sessions_project_created_id;
      CREATE INDEX idx_sessions_project_walk ON sessions(project_id, walk_seq DESC);
      DROP INDEX idx_sessions_project_voided_completed;
      CREATE INDEX idx_sessions_project_voided_completed ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC);
      DROP INDEX idx_sessions_created_id;
      DROP INDEX IF EXISTS idx_sessions_completed;
      CREATE INDEX idx_sessions_completed ON sessions(completed_at DESC, walk_seq DESC);
      DROP INDEX idx_knowledge_feedback_knowledge_occurred_id;
      CREATE INDEX idx_knowledge_feedback_knowledge_occurred_walk ON knowledge_feedback(knowledge_id, occurred_at DESC, walk_seq DESC);
      DROP INDEX idx_knowledge_audit_knowledge_occurred;
      CREATE INDEX idx_knowledge_audit_knowledge_occurred ON knowledge_audit(knowledge_id, occurred_at DESC, sequence DESC, walk_seq DESC);
      DROP INDEX idx_knowledge_candidates_project_status;
      CREATE INDEX idx_knowledge_candidates_project_status ON knowledge_candidates(project_id, status, created_at DESC, walk_seq DESC);
      DROP INDEX idx_knowledge_candidates_project_status_decided;
      CREATE INDEX idx_knowledge_candidates_project_status_decided ON knowledge_candidates(project_id, status, decided_at DESC, walk_seq DESC);
      DROP INDEX idx_knowledge_candidates_reviewed_by;
      CREATE INDEX idx_knowledge_candidates_reviewed_by ON knowledge_candidates(project_id, reviewed_by, decided_at DESC, walk_seq DESC);
      DROP INDEX idx_agent_review_items_project_kind_decided;
      CREATE INDEX idx_agent_review_items_project_kind_decided ON agent_review_request_items(project_id, item_kind, decided_at DESC, walk_seq DESC);
      DROP INDEX idx_knowledge_project_created_id;
      CREATE INDEX idx_knowledge_project_created_walk ON knowledge(project_id, created_at DESC, walk_seq DESC);
      DROP INDEX idx_knowledge_project_superseding;
      CREATE INDEX idx_knowledge_project_superseding ON knowledge(project_id, created_at DESC, walk_seq DESC)
        WHERE supersedes_id IS NOT NULL;
      DROP INDEX idx_knowledge_feedback_project_occurred_id;
      CREATE INDEX idx_knowledge_feedback_project_occurred_walk ON knowledge_feedback(project_id, occurred_at DESC, walk_seq DESC);
      DROP INDEX idx_knowledge_project_status_updated_id;
      CREATE INDEX idx_knowledge_project_status_updated_walk ON knowledge(project_id, status, updated_at DESC, walk_seq DESC);
      DROP INDEX idx_outstanding_items_project_status_id;
      CREATE INDEX idx_outstanding_items_project_status_walk ON outstanding_items(project_id, status, walk_seq);`,
  },
  {
    version: 56,
    name: "report-summary-versions",
    // A report synthesis request stores the calendar its days are read in (`calendar_json`, the instants of
    // `reportCalendarInstants`) and its key; the key joins the request's group, so the same dates computed in two
    // calendars are two groups. Requests from before this version have no calendar: their zone is not recorded, and an
    // open one is failed with a fixed reason (`legacyReportRequest`, also used for a file without a calendar). A summary
    // copies its request's key. `is_current` becomes records of which version replaced which
    // (`report_summary_replacements`, `legacyReportReplacements` per group); the current version is read from the
    // records and the group index. Records have no foreign key and no trigger besides the data revision: they outlive
    // the versions they name, and a delete rewrites nothing. The current-only list walks versions in the list's order
    // on the project or the global (created_at, id) index and stops when its page is full.
    before: (db) => {
      db.exec("ALTER TABLE report_synthesis_requests ADD COLUMN calendar_json TEXT;");
      const update = db.prepare(
        `UPDATE report_synthesis_requests SET time_zone = NULL, calendar_json = NULL, status = ?, failure_reason = ?
         WHERE id = ?`,
      );
      const rows = db
        .prepare("SELECT id, status, failure_reason FROM report_synthesis_requests ORDER BY id")
        .all() as Array<{ id: string; status: string; failure_reason: string | null }>;
      for (const row of rows) {
        const converted = legacyReportRequest(row);
        update.run(converted.status, converted.failure_reason, row.id);
      }
    },
    sql: `ALTER TABLE report_synthesis_requests ADD COLUMN calendar_key TEXT
        CHECK ((calendar_key IS NULL) = (calendar_json IS NULL)
          AND (calendar_key IS NOT NULL OR status NOT IN ('pending', 'processing')));
      ALTER TABLE report_summaries ADD COLUMN calendar_key TEXT;
      CREATE TABLE report_summary_replacements (
        id TEXT NOT NULL PRIMARY KEY,
        replaced_id TEXT NOT NULL,
        replaced_by_id TEXT NOT NULL,
        project_id TEXT,
        period TEXT NOT NULL CHECK (period IN ('day', 'week', 'month', 'quarter', 'year', 'custom')),
        range_from TEXT NOT NULL,
        range_to TEXT NOT NULL,
        calendar_key TEXT,
        CHECK (typeof(replaced_id) = 'text' AND typeof(replaced_by_id) = 'text'
          AND id = json_array(replaced_id, replaced_by_id))
      );
      CREATE INDEX idx_report_summary_replacements_group
        ON report_summary_replacements(project_id, period, range_from, range_to, calendar_key);
      CREATE INDEX idx_report_summaries_project_created ON report_summaries(project_id, created_at DESC, id DESC);
      CREATE INDEX idx_report_summaries_created ON report_summaries(created_at DESC, id DESC);
      ${projectDataRevisionTriggersSql(["report_summary_replacements"])}`,
    after: (db) => {
      const versions = db
        .prepare(
          `SELECT id, created_at, is_current, project_id, period, range_from, range_to, calendar_key
           FROM report_summaries ORDER BY project_id, period, range_from, range_to, calendar_key`,
        )
        .all() as Array<ReportGroup & { id: string; created_at: string; is_current: number }>;
      const insert = db.prepare(
        `INSERT INTO report_summary_replacements
           (id, replaced_id, replaced_by_id, project_id, period, range_from, range_to, calendar_key)
         VALUES (json_array(?, ?), ?, ?, ?, ?, ?, ?, ?)`,
      );
      const groups = new Map<string, typeof versions>();
      for (const version of versions) {
        const key = JSON.stringify(REPORT_GROUP_COLUMNS.map((column) => version[column]));
        const members = groups.get(key);
        if (members) members.push(version);
        else groups.set(key, [version]);
      }
      for (const group of groups.values()) {
        for (const record of legacyReportReplacements(group)) {
          insert.run(
            record.replaced_id,
            record.replaced_by_id,
            record.replaced_id,
            record.replaced_by_id,
            ...reportGroupParameters(group[0]!),
          );
        }
      }
      db.exec(`DROP INDEX idx_report_summaries_current_scope;
        ALTER TABLE report_summaries DROP COLUMN is_current;
        CREATE INDEX idx_report_summaries_group
          ON report_summaries(project_id, period, range_from, range_to, calendar_key, created_at DESC, id DESC);`);
    },
  },
  {
    version: 57,
    name: "stored-instants",
    // Every stored time (`TIME_COLUMNS`) holds NULL or a stored instant, `YYYY-MM-DDTHH:mm:ss.SSSZ` in UTC years
    // 0000-9999 (a Knowledge page's coverage time may also hold the empty text 1.7 wrote; `''` in a Knowledge record's
    // convention time meant "none" and becomes NULL). A Knowledge page section's `sourcedThrough` (`TIME_JSON_FIELDS`)
    // follows the same rule inside its JSON. The preflight (`StoredTimePreflight`, before the backup)
    // has stopped the upgrade if any value denotes no such instant and has no reading, so this changes only spelling,
    // never an instant. Triggers generated from the list refuse any other value from now on. While values change, the
    // tables' other triggers are off (`beforeStoredTimes`), so the data revision and stamps stay as they were; the index
    // copies of a respelled time follow it in the same transaction. The
    // stored hashes over time text are carried (`SchemaMigrationContext.timeHashes`). Every value is written by a
    // one-row statement, so nothing the size of a table goes to the temporary folder (B32 round 5, MF-C).
    // The report on this row counts the values rewritten per column (`rewritten`).
    before: beforeStoredTimes,
    sql: (db) => `ALTER TABLE schema_migrations ADD COLUMN report TEXT;\n${instantTriggersSql(db)}`,
    after: afterStoredTimes,
  },
  {
    version: 58,
    name: "page-version-list-index",
    // A Knowledge page's version list, newest first, read from the index alone: the columns it returns are stored in
    // the table row behind `sections_json`, so a read through the row walks every version's section text to reach
    // them. `idx_knowledge_page_versions_page_version` stays: it holds the (page_id, version) uniqueness.
    sql: `CREATE INDEX idx_knowledge_page_versions_list
      ON knowledge_page_versions(page_id, version DESC, walk_seq DESC, id, title, author, created_at);`,
  },
  {
    version: 59,
    name: "graph-walk",
    // The graph is walked by key (graph cursor version 3): a Session's active Knowledge newest first and its live
    // Evidence oldest first, then the Knowledge without a live Session (none cited, or a voided one), each read from a
    // partial index that holds only the rows the graph lists, so every index entry visited is a row on the page.
    // Evidence becomes a stamped table: its `walk_seq` is the unique tail of its key, where the rowid an in-place VACUUM
    // may renumber is not. Existing rows are numbered in rowid order, the order the Session detail already breaks a tie
    // in `captured_at` by. `idx_knowledge_session_updated` and `idx_evidence_session_captured` stay: the Session detail,
    // the path search and the Knowledge counts per Session read every status through them.
    sql: (db) => `${stampedTableSql(db, { table: "evidence", stamps: ["walk_seq"], previous: [], order: "rowid" })}
      CREATE INDEX idx_knowledge_session_active ON knowledge(session_id, updated_at DESC, walk_seq DESC)
        WHERE status = 'active';
      CREATE INDEX idx_evidence_session_live ON evidence(session_id, captured_at, walk_seq) WHERE voided_at IS NULL;
      CREATE INDEX idx_knowledge_project_unattached ON knowledge(project_id, updated_at DESC, walk_seq DESC)
        WHERE status = 'active' AND session_id IS NULL;
      CREATE INDEX idx_sessions_project_voided_walk ON sessions(project_id, walk_seq DESC) WHERE voided_at IS NOT NULL;`,
  },
  {
    version: 60,
    name: "related-work-project-inputs",
    // A project's related-work postings are derived from its Sessions' paths normalized by the project's root path and
    // name (`normalizePath` strips the root and a leading `<name>/`), so only a change of either value can change them.
    // The trigger from version 28 fired on every UPDATE that set root_path, name or status, and `updateProject` sets name
    // and status on every call, so saving a repository URL or the same status marked every Session of the project for
    // rebuilding: one transaction the size of the project (#672 N2). Status is not an input: postings are rebuilt and
    // read only for tracked projects, and a paused project's postings stay valid until it is tracked again.
    sql: `DROP TRIGGER trg_related_work_project_update;
      CREATE TRIGGER trg_related_work_project_update AFTER UPDATE OF root_path,name ON projects
      WHEN OLD.name IS NOT NEW.name OR OLD.root_path IS NOT NEW.root_path BEGIN
        INSERT OR IGNORE INTO related_work_dirty SELECT id,project_id FROM sessions WHERE project_id=NEW.id;
      END;`,
  },
  {
    version: 61,
    name: "knowledge-own-session",
    // A Knowledge item cites a Session of its own project or none, through `session_id` and
    // `last_confirmed_session_id`. Writes since 1.7 never write another, but imports of 1.4-1.6 did not check it,
    // `knowledge.session_id` is a single-column key and `last_confirmed_session_id` has none, so such citations may
    // exist, as may one of a Session that does not exist (written with foreign keys off). They are removed: `session_id`
    // becomes NULL; `last_confirmed_session_id` becomes NULL with `last_confirmed_at`, so the row does not read as
    // manually confirmed at that time. The item, its project and everything else stay. This UPDATE writes what
    // `FOREIGN_SESSION_CITATIONS_SQL` returns, the query an import runs on a file's rows, and the triggers use its
    // predicate (`citesForeignSessionSql`), so the rule is written once. The triggers refuse a new one from any
    // path, so every reader may rely on it: the graph walk lists an item under its Session or its project node and needs
    // no step for items whose Session is in another project. The report is the number of Knowledge items whose
    // citation was removed.
    sql: `CREATE TRIGGER trg_knowledge_session_project_insert BEFORE INSERT ON knowledge
        WHEN (${citesForeignSessionSql("NEW", "session_id")})
          OR (${citesForeignSessionSql("NEW", "last_confirmed_session_id")})
      BEGIN SELECT RAISE(ABORT, 'knowledge cites a Session of another project'); END;
      CREATE TRIGGER trg_knowledge_session_project_update
        BEFORE UPDATE OF session_id, last_confirmed_session_id, project_id ON knowledge
        WHEN (${citesForeignSessionSql("NEW", "session_id")})
          OR (${citesForeignSessionSql("NEW", "last_confirmed_session_id")})
      BEGIN SELECT RAISE(ABORT, 'knowledge cites a Session of another project'); END;`,
    after: (db) => {
      const changes = db
        .prepare(
          `UPDATE knowledge
           SET session_id = cleared.session_id, last_confirmed_session_id = cleared.last_confirmed_session_id,
               last_confirmed_at = cleared.last_confirmed_at
           FROM (${FOREIGN_SESSION_CITATIONS_SQL}) AS cleared
           WHERE knowledge.id = cleared.id`,
        )
        .run().changes;
      return { knowledgeSessionCleared: Number(changes) };
    },
  },
  {
    version: 62,
    name: "session-feedback-successor-overturned-and-path-type-indexes",
    // Four lookups no index answered, so a read of them was a scan the planner statistics placed, or a table read per
    // row: the Knowledge a list of Sessions applied (its feedback by Session, newest first), whether an item has an
    // active successor (the items that replace it), the review items a person overturned (a project's few reversals,
    // which the item index could only find by reading every item's row), and the paths of some document types with a
    // basename (the basename index read every type's paths and each one's row for its type). Each is now one seek.
    sql: `DROP INDEX IF EXISTS idx_search_paths_basename;
      CREATE INDEX idx_search_paths_basename ON search_paths(basename, doc_type);
      CREATE INDEX idx_knowledge_feedback_session_occurred ON knowledge_feedback(session_id, occurred_at DESC)
        WHERE session_id IS NOT NULL;
      CREATE INDEX idx_knowledge_supersedes ON knowledge(supersedes_id) WHERE supersedes_id IS NOT NULL;
      CREATE INDEX idx_agent_review_items_overturned ON agent_review_request_items(project_id, item_kind, item_id)
        WHERE overturned_at IS NOT NULL;`,
  },
  {
    version: 63,
    name: "sessions-prefix-indexes-and-actor-events-index",
    // Two sessions indexes are a left prefix of another index and are dropped: every seek they offer, the longer index
    // offers with the same order, so no read loses a plan. `idx_sessions_project_completed` (project_id, completed_at
    // DESC) is the prefix of `idx_sessions_project_completed_walk`; `idx_sessions_live_project` (project_id) WHERE
    // voided_at IS NULL is the prefix of `idx_sessions_project_voided_completed` with its `voided_at IS NULL` as the
    // second key column. Each still cost a B-tree insert on every Session write. The base schema no longer makes the
    // first, so a second open does not bring it back.
    // A finalize looked up the outstanding-item transitions its own Session made (a replay's "already applied", the
    // items it superseded) with no index on `actor_session_id`: a scan of `outstanding_item_events` inside the write
    // transaction, its work growing with every transition ever recorded. Only the Agent's moves out of `pending` are
    // looked up, so the index holds only those.
    sql: `DROP INDEX IF EXISTS idx_sessions_project_completed;
      DROP INDEX IF EXISTS idx_sessions_live_project;
      CREATE INDEX idx_outstanding_item_events_actor ON outstanding_item_events(actor_session_id, to_status, created_at, id)
        WHERE source = 'agent' AND from_status = 'pending';`,
  },
  {
    version: 64,
    name: "cleanup-request-walk",
    // The Agent reads the cleanup requests by keyset (#699 card 2b): newest request first, `(requested_at, walk_seq)`
    // descending. A key must be unique, never rewritten and in the SQL order. `requested_at` repeats and the ID is free
    // text no cursor holds; the rowid an in-place VACUUM may renumber is not a key (migration 59). So the table becomes
    // stamped, as Evidence did: `walk_seq` is assigned at insert, never changed, never exported, and an import's rows
    // get theirs as they arrive. Existing rows are numbered in `(requested_at, id)` order, the order every list of the
    // table broke ties in: two rows' numbers compare as their own values do, whatever other rows the file holds, and
    // every list keeps the order of the rows it already showed. The list index is rebuilt in the read's order, under
    // its name, so the Web's pages and the Agent's cursor read one index: a seek per project, in key order.
    sql: (db) => `${stampedTableSql(db, {
      table: "outstanding_cleanup_requests",
      stamps: ["walk_seq"],
      previous: [],
      order: "requested_at, id",
    })}
      DROP INDEX idx_outstanding_cleanup_requests_date;
      CREATE INDEX idx_outstanding_cleanup_requests_date
        ON outstanding_cleanup_requests(project_id, requested_at DESC, walk_seq DESC);`,
  },
  {
    version: 65,
    name: "request-list-walk",
    // The Agent reads the report synthesis and metadata backfill requests by keyset (#699 card 4), newest request
    // first, `(requested_at, walk_seq)` descending, as migration 64 did for the cleanup requests and for the same
    // reason: `requested_at` repeats and the ID is free text no cursor holds, and the rowid an in-place VACUUM may
    // renumber is no key. So both tables become stamped: `walk_seq` is assigned at insert, never changed, never
    // exported, and an import's rows get theirs as they arrive. Existing rows are numbered in `(requested_at, id)`
    // order, the order both lists broke ties in, so two rows' numbers compare as their own values do. Each list reads
    // one index in its order, `(project_id, status, requested_at DESC, walk_seq DESC)`: a seek per (project, status)
    // the filter names, merged lazily. The backfill table's project index becomes it; the synthesis table gets it
    // beside its status index, which the stale-request recovery before every request read still seeks.
    sql: (db) => `${stampedTableSql(db, {
      table: "report_synthesis_requests",
      stamps: ["walk_seq"],
      previous: [],
      order: "requested_at, id",
    })}
      ${stampedTableSql(db, {
        table: "metadata_backfill_requests",
        stamps: ["walk_seq"],
        previous: [],
        order: "requested_at, id",
      })}
      CREATE INDEX idx_report_synthesis_requests_list
        ON report_synthesis_requests(project_id, status, requested_at DESC, walk_seq DESC);
      DROP INDEX idx_metadata_backfill_requests_scope;
      CREATE INDEX idx_metadata_backfill_requests_scope
        ON metadata_backfill_requests(project_id, status, requested_at DESC, walk_seq DESC);`,
  },
  {
    version: 66,
    name: "cleanup-evidence-session",
    // A cleanup proposal's evidence names a Session through `(session_id, project_id) REFERENCES sessions(id,
    // project_id) ON DELETE CASCADE`, and no index led with that key: deleting a Session scanned every evidence row
    // of every project for the cascade, and its pending-cleanup check scanned every proposal (#699 card 3c). The
    // index is the child key of that foreign key, so the cascade and the check seek the deleted Session's own rows.
    // 66, not 65: card 4's stream holds 65 (numbers are per stream, SCHEMA_MIGRATION_VERSIONS).
    sql: `CREATE INDEX idx_outstanding_cleanup_evidence_session
        ON outstanding_cleanup_proposal_evidence(session_id, project_id);`,
  },
  {
    version: 67,
    name: "session-change-seq",
    // A Session's write stamp (rule S-seq, #659 Phase 1): `sessions.change_seq` is the counter's value at the last write
    // of D(s), the Session's row and the `void_audit` rows that target it (`target_type = 'session'`). A reader that
    // holds a value it read compares it for equality with the one it sees now: any write to D(s) in between has moved
    // it to a counter value the first read could not have held. Existing rows keep 0, no backfill: the counter is at
    // least 1 after any write, so every later write gives a value no existing row has had. Numbers may skip (the
    // counter moves for every row event of every table): a reader never counts them.
    //
    // `previous` is the list before this migration and `stamps` the list after it; a later migration that changes the
    // columns of `sessions` runs the generator again with `["walk_seq", "change_seq"]` as its `previous`.
    // The generator must not be run on `void_audit`: it would replace the three `trg_stamp_void_audit_*` triggers
    // below, which also stamp the Session (L-11); the stamp-events test checks them on the latest schema.
    sql: (
      db,
    ) => `${stampedTableSql(db, { table: "sessions", stamps: ["walk_seq", "change_seq"], previous: ["walk_seq"] })}
      DROP TRIGGER trg_data_revision_void_audit_insert;
      DROP TRIGGER trg_data_revision_void_audit_update;
      DROP TRIGGER trg_data_revision_void_audit_delete;
      ${voidAuditStampTriggersSql()}`,
  },
  {
    version: 68,
    name: "session-checkout",
    // Where a Session's Git facts were observed (#706, rule I_src): `sessions.checkout` is NULL (no source: the commit
    // and the branch are what an Agent claimed, or what an older version stored), `'main'` (the project's own checkout)
    // or `'linked:<name>'` (a linked worktree of it, the name one path segment). The column CHECK holds the half of
    // I_src a database can: a Session with a source holds a complete lower-case commit id or none. Existing rows keep
    // NULL, so every older commit stays the claim it was; no value is rewritten and `change_seq` does not move
    // (`ADD COLUMN` fires no UPDATE trigger).
    //
    // `projects.follow_worktrees` is the user's grant that a linked worktree's work is recorded in the project (0 or 1).
    // It is local: an export does not carry it and an import does not write it. A grant belongs to a (project, root)
    // pair, so a changed root ends it, and the trigger below holds that for every writer, including a restore that
    // writes raw SQL into a database of any schema: the rule travels with the column.
    //
    // `sessions` gains a business column, so its guard (a stamp is written alone) is generated again from the table as
    // it is: the columns it names are `table_info` after the `before` step, which runs in the same transaction, so the
    // list is computed and no column can be named twice.
    before: (db) => {
      db.exec(`ALTER TABLE sessions ADD COLUMN checkout TEXT CHECK (
        checkout IS NULL OR (
          (checkout = 'main'
           OR (substr(checkout, 1, 7) = 'linked:' AND length(checkout) BETWEEN 8 AND 262
               AND instr(checkout, '/') = 0 AND instr(checkout, char(92)) = 0))
          AND (commit_sha IS NULL
               OR (length(commit_sha) IN (40, 64) AND commit_sha NOT GLOB '*[^0-9a-f]*'))
        ));
        ALTER TABLE projects ADD COLUMN follow_worktrees INTEGER NOT NULL DEFAULT 0
          CHECK (follow_worktrees IN (0, 1));`);
    },
    sql: (
      db,
    ) => `${stampedTableSql(db, { table: "sessions", stamps: ["walk_seq", "change_seq"], previous: ["walk_seq", "change_seq"] })}
      CREATE TRIGGER trg_projects_follow_root AFTER UPDATE OF root_path ON projects
        WHEN NEW.root_path IS NOT OLD.root_path AND NEW.follow_worktrees <> 0 BEGIN
        UPDATE projects SET follow_worktrees = 0 WHERE id = NEW.id;
      END;`,
  },
  {
    version: 69,
    name: "work-event-origin",
    // Who wrote a work event (#706 A3 r3 M-3, r4 M-B): `work_events.origin` has three values, by what this database knows
    // of the row.
    //   'server'      written by the one function that writes the server's own facts (where a start record began, its
    //                 baseline fingerprint, the HEAD it lent): trusted.
    //   NULL          written by the Agent-event entry of this database (`insertEvent`, an event an Agent sent): said,
    //                 not vouched for; a start record completed in place replaces it with the new request's events.
    //   'unverified'  every other row: written before anything told who wrote it, or imported (an export carries no
    //                 origin), or by a writer that did not go through `insertEvent`: kept as a record, never read as a fact.
    // A rule that reads or keeps such a fact reads the origin, not a key of the event's details, which any writer can fill.
    //
    // The value is the column's DEFAULT, so an existing row, an imported row and a row of a writer that forgot the column
    // are all `unverified` (the failing direction is "kept, not trusted", never "deleted" and never "trusted"), and no
    // UPDATE rewrites a row: the migration only adds a column. A start record that is still open at the upgrade finishes
    // without the base and the fingerprint it had lent (they are read only from a server fact), and keeps its start
    // source and start time as records.
    //
    // The column is local: an export does not carry it and an import does not write it (core/project-data-columns.ts).
    sql: `ALTER TABLE work_events ADD COLUMN origin TEXT DEFAULT 'unverified' CHECK (origin IS NULL OR origin IN ('server', 'unverified'));`,
  },
  {
    version: 70,
    name: "project-git-checkout-root",
    // The checkout a user lets Git be read in for a project that is a folder inside it (#706 A4): NULL (Git is read only
    // in the project's own folder) or the path of the checkout, written as `root_path` is. It is local, as
    // `follow_worktrees` is: an export does not carry it and an import does not write it. Existing rows keep NULL, so an
    // upgrade grants nothing.
    //
    // A grant belongs to what it was given for, so it ends with it, whoever writes the row: both grants belong to a
    // (project, root) pair, and the one to follow worktrees to a (project, root, checkout) triple. The first trigger
    // replaces the one of migration 68, which ended only the grant that existed then. The UPDATE inside it changes the
    // checkout too, but `follow_worktrees` is 0 by then, so the second trigger does not run.
    sql: `ALTER TABLE projects ADD COLUMN git_checkout_root TEXT
        CHECK (git_checkout_root IS NULL OR git_checkout_root <> '');
      DROP TRIGGER trg_projects_follow_root;
      CREATE TRIGGER trg_projects_grant_root AFTER UPDATE OF root_path ON projects
        WHEN NEW.root_path IS NOT OLD.root_path AND (NEW.follow_worktrees <> 0 OR NEW.git_checkout_root IS NOT NULL) BEGIN
        UPDATE projects SET follow_worktrees = 0, git_checkout_root = NULL WHERE id = NEW.id;
      END;
      CREATE TRIGGER trg_projects_grant_checkout AFTER UPDATE OF git_checkout_root ON projects
        WHEN NEW.git_checkout_root IS NOT OLD.git_checkout_root AND NEW.follow_worktrees <> 0 BEGIN
        UPDATE projects SET follow_worktrees = 0 WHERE id = NEW.id;
      END;`,
  },
  {
    version: 71,
    name: "session-request-fingerprint",
    // What a same-key finalize is compared with: a hash of the request last accepted for the record. Nothing is filled in:
    // an existing row keeps NULL and is compared as before, and a replay writes nothing, so it never gets one. The column
    // is local, as `checkout` is: an export does not carry it and an import does not write it. `sessions` gains a business
    // column, so its guard is generated again from the table, as 68 did.
    before: (db) => {
      db.exec("ALTER TABLE sessions ADD COLUMN request_fingerprint TEXT;");
    },
    sql: (db) =>
      stampedTableSql(db, {
        table: "sessions",
        stamps: ["walk_seq", "change_seq"],
        previous: ["walk_seq", "change_seq"],
      }),
  },
  {
    version: 72,
    name: "knowledge-page-review-basis",
    // A Knowledge page's position is a stored value from here on, so no read looks a Session up to find it (#659).
    // Every written page gets one: the save time of a page that had none (a Web edit stored NULL), moved to its checked
    // Session when that one is strictly later, and a label that no longer names the position is cleared. A page never
    // written (version 0) keeps NULL. The other three columns start unknown and are not filled in.
    //
    // The backfill is not a data change, so the revision is restored. The versions table is stamped, so its stamp
    // triggers are generated again with the new columns, and its instant triggers with the new time.
    before: (db) => {
      db.exec(`ALTER TABLE knowledge_page_versions ADD COLUMN read_from_completed_at TEXT;
        ALTER TABLE knowledge_page_versions ADD COLUMN read_from_session_id TEXT;
        ALTER TABLE knowledge_pages ADD COLUMN review_basis_json TEXT;`);
    },
    sql: (
      db,
    ) => `${stampedTableSql(db, { table: "knowledge_page_versions", stamps: ["walk_seq"], previous: ["walk_seq"] })}
      ${tableInstantTriggersSql(db, "knowledge_page_versions")}
      CREATE TEMP TABLE migration_72_revision AS SELECT data_revision FROM change_revisions WHERE singleton = 1;
      UPDATE knowledge_pages SET covered_through_completed_at = COALESCE(sourced_through, '')
      WHERE version > 0 AND covered_through_completed_at IS NULL;
      UPDATE knowledge_pages SET covered_through_completed_at = s.completed_at, covered_through_session_id = s.id
      FROM sessions s WHERE s.id = knowledge_pages.checked_through_session_id AND s.project_id = knowledge_pages.project_id
        AND knowledge_pages.version > 0
        AND (covered_through_completed_at < s.completed_at
             OR (covered_through_completed_at = s.completed_at
                 AND (covered_through_session_id IS NULL OR covered_through_session_id < s.id)));
      UPDATE knowledge_pages SET checked_through_session_id = NULL
      WHERE checked_through_session_id IS NOT NULL AND checked_through_session_id IS NOT covered_through_session_id;
      UPDATE change_revisions SET data_revision = (SELECT data_revision FROM temp.migration_72_revision) WHERE singleton = 1;
      DROP TABLE temp.migration_72_revision;`,
  },
  {
    version: 73,
    name: "outstanding-item-membership",
    // `retired_at` says whether a row is an item of its Session's list now: NULL while it is, the time it left
    // otherwise. The rows of each Session are set to what `membership` answers for them (the statement is its SQL form,
    // frozen here, and the tests hold the two equal), then each item of the list that has no row gets a pending one. No
    // two listed rows of a Session share a place from then on.
    before: (db) => {
      db.exec("ALTER TABLE outstanding_items ADD COLUMN retired_at TEXT;");
    },
    sql: (db) => `${tableInstantTriggersSql(db, "outstanding_items")}
      ${stampedTableSql(db, { table: "outstanding_items", stamps: ["walk_seq"], previous: ["walk_seq"] })}
      ${LIST_MEMBERSHIP_SQL}
      CREATE UNIQUE INDEX idx_outstanding_items_live_position
        ON outstanding_items(source_session_id, position) WHERE retired_at IS NULL;`,
    after: addMissingListRows,
  },
  {
    version: 74,
    name: "one-open-request-per-scope",
    // A scope (a project, or all projects) holds one open request of a table from here on. Three steps, in this order:
    //
    // 1. A request its own rows prove finished is completed, dated 1 ms before its last result so that any real
    //    completion ranks after it: a candidate or report request with a result; a review or cleanup not cancelled whose
    //    items all have a conclusion (one with no item left is cancelled). The statements are the SQL form of
    //    `provenCompletion`, frozen here, and the tests hold the two equal.
    // 2. Of the open requests of one scope the last created (`requested_at`, `id`) stays; the others end.
    // 3. The unique indexes. Reviews and cleanups have had theirs since the tables were made.
    //
    // No time is read from the clock, so two machines that upgrade the same rows at different times hold the same ones.
    sql: `
      UPDATE knowledge_candidate_requests
      SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', c.latest, '-0.001 seconds'),
          failure_reason = NULL, candidate_count = c.results
      FROM (SELECT request_id, MAX(created_at) AS latest, COUNT(*) AS results FROM knowledge_candidates
            GROUP BY request_id) AS c
      WHERE c.request_id = knowledge_candidate_requests.id AND status <> 'completed' AND c.latest IS NOT NULL;
      UPDATE report_synthesis_requests
      SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', c.latest, '-0.001 seconds'),
          failure_reason = NULL
      FROM (SELECT request_id, MAX(created_at) AS latest FROM report_summaries GROUP BY request_id) AS c
      WHERE c.request_id = report_synthesis_requests.id AND status <> 'completed' AND c.latest IS NOT NULL;
      UPDATE agent_review_requests
      SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', i.latest, '-0.001 seconds'),
          failure_reason = NULL
      FROM (SELECT request_id, MAX(decided_at) AS latest FROM agent_review_request_items
            GROUP BY request_id HAVING COUNT(*) = COUNT(outcome)) AS i
      WHERE i.request_id = agent_review_requests.id AND status IN ('pending', 'processing', 'failed')
        AND i.latest IS NOT NULL;
      UPDATE agent_review_requests
      SET status = 'cancelled', failure_reason = '要審查的項目都已隨來源 Session 刪除，沒有留下任何審查結果。'
      WHERE status IN ('pending', 'processing', 'failed')
        AND NOT EXISTS (SELECT 1 FROM agent_review_request_items i WHERE i.request_id = agent_review_requests.id);
      UPDATE outstanding_cleanup_requests
      SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', i.latest, '-0.001 seconds')
      FROM (SELECT ci.request_id, MAX(s.created_at) AS latest
            FROM outstanding_cleanup_request_items ci
            LEFT JOIN outstanding_cleanup_submissions s ON s.id = ci.examined_submission_id
            GROUP BY ci.request_id HAVING COUNT(*) = COUNT(ci.examined_submission_id)) AS i
      WHERE i.request_id = outstanding_cleanup_requests.id AND status IN ('pending', 'awaiting_review')
        AND i.latest IS NOT NULL;
      UPDATE outstanding_cleanup_requests SET status = 'cancelled'
      WHERE status IN ('pending', 'awaiting_review') AND NOT EXISTS (
        SELECT 1 FROM outstanding_cleanup_request_items i WHERE i.request_id = outstanding_cleanup_requests.id);

      UPDATE metadata_backfill_requests
      SET status = 'failed', completed_at = NULL, failure_reason = '同一範圍有多個進行中的請求，升級時只保留最新建立的一個。'
      WHERE id IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (
              PARTITION BY COALESCE(project_id, 0) ORDER BY requested_at DESC, id DESC) AS place
          FROM metadata_backfill_requests WHERE status IN ('pending', 'processing'))
        WHERE place > 1);
      -- Cancelled, not failed: a failed candidate request is still open, since a read starts it again.
      UPDATE knowledge_candidate_requests
      SET status = 'cancelled', completed_at = NULL, failure_reason = '同一範圍有多個進行中的請求，升級時只保留最新建立的一個。'
      WHERE id IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY requested_at DESC, id DESC) AS place
          FROM knowledge_candidate_requests WHERE status IN ('pending', 'processing', 'failed'))
        WHERE place > 1);

      CREATE UNIQUE INDEX idx_metadata_backfill_requests_open ON metadata_backfill_requests(COALESCE(project_id, 0))
        WHERE status IN ('pending', 'processing');
      CREATE UNIQUE INDEX idx_knowledge_candidate_requests_open ON knowledge_candidate_requests(project_id)
        WHERE status IN ('pending', 'processing', 'failed');
    `,
  },
  {
    version: 75,
    name: "superseded-knowledge-archived",
    // Rows only: no schema object changes. An overturn before 1.8 emptied the item's verdict time, so the overturned row
    // ranked as never touched and another computer's Agent verdict won it back: an empty time of an item with an
    // overturn takes the latest one. `fillOverturnedTime` is the same rule for the rows of an imported file.
    sql: `
      UPDATE session_decisions SET reviewed_at = o.at
      FROM (SELECT item_id, MAX(overturned_at) AS at FROM agent_review_request_items
            WHERE item_kind = 'decision' AND overturned_at IS NOT NULL GROUP BY item_id) AS o
      WHERE session_decisions.id = o.item_id AND reviewed_at IS NULL;
      UPDATE knowledge_candidates SET decided_at = o.at
      FROM (SELECT item_id, MAX(overturned_at) AS at FROM agent_review_request_items
            WHERE item_kind = 'candidate' AND overturned_at IS NOT NULL GROUP BY item_id) AS o
      WHERE knowledge_candidates.id = o.item_id AND decided_at IS NULL;`,
    after: archiveBehindSuperseding,
  },
  {
    version: 76,
    name: "record-changes",
    // Which entity changed, written in the transaction that changed it, so a later projection can recompute only those
    // rows. One row per entity (`record_changes`), written by the table's counting triggers, which become `trg_queue_*`.
    // No row is filled in for what exists: a projection builds from the facts first. The other three tables are a
    // projection's bookkeeping; nothing writes them yet. None of the four is project data, so none is exported, stamped
    // or counted, and the base schema does not make them. Nothing reclaims queue rows yet.
    sql: (db) => `CREATE TABLE record_changes (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('upsert', 'delete', 'input')),
        PRIMARY KEY (entity_type, entity_id)
      ) WITHOUT ROWID;
      CREATE UNIQUE INDEX idx_record_changes_revision ON record_changes(revision, entity_type, entity_id);
      CREATE INDEX idx_record_changes_reclaim ON record_changes(revision) WHERE op <> 'upsert';
      CREATE TABLE projection_state (
        name TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        last_revision INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE projection_skips (
        name TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        reason TEXT NOT NULL CHECK (
          reason IN ('invalid_json', 'json_null', 'oversized', 'invalid_instant', 'invalid_path', 'derive_failed')),
        project_id TEXT,
        PRIMARY KEY (name, entity_type, entity_id, reason)
      ) WITHOUT ROWID;
      CREATE TABLE projection_walks (
        name TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        position TEXT,
        PRIMARY KEY (name, entity_type, entity_id)
      ) WITHOUT ROWID;
      ${changeTriggersSql(db, MIGRATION_76_CHANGES)}`,
  },
  {
    version: 77,
    name: "session-paths",
    // The tables of the phase 2 projections (#659); until that phase is released, its later tables join this migration.
    // All are derived (`DERIVED_TABLES`): no row is filled in here, the projections build from the facts. None has a
    // DELETE trigger or is referenced, so a reset empties them. A virtual column stores nothing.
    // `sessions.content_seq` is local: existing rows keep 0, and `report_synthesis_requests.read_revision`, the counter
    // when the Agent started to read, stays NULL (not known) for existing requests. `projects.walk_seq` is the short name
    // a derived row keeps of its project: from the one counter, so no other project has or gets it.
    before: (db) => {
      db.exec("ALTER TABLE report_synthesis_requests ADD COLUMN read_revision INTEGER;");
      db.exec(MIGRATION_77_SEARCH_TRIGGERS_SQL);
    },
    sql: (db) => `${stampedTableSql(db, {
      table: "sessions",
      stamps: ["walk_seq", "change_seq", "content_seq"],
      previous: ["walk_seq", "change_seq"],
      changes: MIGRATION_76_CHANGES.sessions,
      content: SESSION_COLUMN_CLASSES,
    })}
      CREATE INDEX idx_sessions_walk_place ON sessions(walk_seq, voided_at, project_id, completed_at, id);
      ${stampedTableSql(db, { table: "report_synthesis_requests", stamps: ["walk_seq"], previous: ["walk_seq"] })}
      ${stampedTableSql(db, {
        table: "projects",
        stamps: ["walk_seq"],
        previous: [],
        order: "id",
        changes: MIGRATION_76_CHANGES.projects,
      })}
      CREATE TABLE session_path_sets (
        session_id TEXT NOT NULL,
        walk_seq INTEGER NOT NULL,
        paths_hash BLOB NOT NULL,
        PRIMARY KEY (session_id)
      ) WITHOUT ROWID;
      CREATE TABLE session_paths (
        id INTEGER PRIMARY KEY,
        project INTEGER NOT NULL,
        path_exact TEXT NOT NULL,
        folded_key TEXT,
        key_hash INTEGER NOT NULL,
        completed_at INTEGER NOT NULL,
        key_head INTEGER NOT NULL CHECK (key_head IN (0, 1)),
        changed INTEGER NOT NULL CHECK (changed IN (0, 1)),
        broad INTEGER NOT NULL CHECK (broad IN (0, 1)),
        confirmed INTEGER NOT NULL CHECK (confirmed IN (0, 1)),
        status INTEGER NOT NULL CHECK (status BETWEEN 0 AND 4),
        session_walk_seq INTEGER AS (id >> 16) VIRTUAL,
        path_key TEXT AS (COALESCE(folded_key, path_exact)) VIRTUAL,
        counted INTEGER AS (key_head AND changed AND NOT broad) VIRTUAL
      );
      CREATE INDEX idx_session_paths_key ON session_paths(key_hash, counted, completed_at);
      CREATE TABLE path_stats (
        project INTEGER NOT NULL,
        path_key TEXT NOT NULL,
        session_count INTEGER NOT NULL,
        failed_count INTEGER NOT NULL,
        not_run_count INTEGER NOT NULL,
        last_changed_at INTEGER NOT NULL,
        PRIMARY KEY (project, path_key)
      ) WITHOUT ROWID;
      CREATE INDEX idx_path_stats_rank
        ON path_stats(project, session_count, failed_count, last_changed_at, path_key DESC);
      ${MIGRATION_77_SEARCH_SQL}`,
  },
  {
    version: 78,
    name: "graph-files",
    // Derived like the rest of migration 77: no row is filled in here, version 2 of the path projection builds them.
    sql: `ALTER TABLE session_paths ADD COLUMN stored_as TEXT;
      CREATE INDEX idx_session_paths_spelling ON session_paths(key_hash, id & 31)
        WHERE folded_key IS NOT NULL OR stored_as IS NOT NULL;
      CREATE TABLE graph_file_totals (
        project INTEGER PRIMARY KEY,
        files INTEGER NOT NULL,
        edges INTEGER NOT NULL
      );`,
  },
  {
    version: 79,
    name: "session-text",
    // The projection of the Sessions list's text search (projector/session-text.ts), empty until it is built. The
    // vocabulary table stores nothing: it reads the terms of `session_text_fts`. Related work reads `session_paths`, so
    // the postings it kept for itself go, with the triggers that marked them. `owed_segments` is what a permanent
    // deletion has left to merge out of a projection's full-text table.
    sql: `CREATE TABLE session_texts (
        session_id TEXT NOT NULL,
        place INTEGER NOT NULL,
        text_hash BLOB NOT NULL,
        PRIMARY KEY (session_id)
      ) WITHOUT ROWID;
      CREATE VIRTUAL TABLE session_text_fts USING fts5(
        text, content='', contentless_delete=1, tokenize='trigram case_sensitive 1');
      CREATE VIRTUAL TABLE session_text_terms USING fts5vocab(session_text_fts, instance);
      ALTER TABLE projection_state ADD COLUMN owed_segments TEXT;
      DROP TRIGGER trg_related_work_insert;
      DROP TRIGGER trg_related_work_update;
      DROP TRIGGER trg_related_work_project_update;
      DROP TABLE related_work_dirty;
      DROP TABLE related_work_paths;`,
  },
  {
    version: 80,
    name: "knowledge-applies",
    // The keys that find a Knowledge by a path its `appliesTo` may cover (#612). The table is derived
    // (`DERIVED_TABLES`): no row is filled in here, the path projection builds it from the facts.
    sql: `CREATE TABLE knowledge_applies (
        knowledge_id TEXT NOT NULL,
        project INTEGER NOT NULL,
        status TEXT NOT NULL,
        key_hash INTEGER NOT NULL,
        PRIMARY KEY (knowledge_id, key_hash)
      ) WITHOUT ROWID;
      CREATE INDEX idx_knowledge_applies_key ON knowledge_applies(key_hash, status, project);`,
  },
  {
    version: 81,
    name: "attention-seen-records",
    // First each page section is landed by the released rules (`knowledge-page-source-landing.ts`), which read the stored
    // content times; only then is every content time cleared: 1.7.x did not move it for every edit, and migration 42
    // filled some from a completion time. From here on the column has a value <=> this schema or a later one wrote the
    // content, and the upgraded rows are ordered among themselves by `updated_at`, as 1.7.x did (`compareVersions`).
    // Both are written with the triggers off: they move no data revision, stamp or queue.
    // Last, the partial index of the pages with an update request, with the request time: the waiting list reads them
    // without reading a page's sections.
    sql: `ALTER TABLE knowledge_pages ADD COLUMN source_marks_json TEXT;
      ALTER TABLE knowledge_feedback ADD COLUMN seen_json TEXT CHECK (seen_json IS NULL OR json_valid(seen_json));`,
    after: (db) => {
      withoutTableTriggers(db, "knowledge_pages", () => landSourceMarks(db));
      withoutTableTriggers(db, "sessions", () =>
        db.exec("UPDATE sessions SET content_updated_at = NULL WHERE content_updated_at IS NOT NULL"),
      );
      deriveKnowledgeAnswers(db);
      db.exec(
        `CREATE INDEX idx_knowledge_pages_update_requested ON knowledge_pages(project_id, id, update_requested_at)
        WHERE update_requested_at IS NOT NULL`,
      );
    },
  },
  {
    version: 82,
    name: "session-time-indexes",
    // Indexes only: the completion index also holds the verification state, and the live Sessions of a day or longer
    // have an index of their own, by length class (under 2, 4, 8, 16 and 32 days, and the rest). The text is
    // written out here: a later change of a definition is a later migration, and this step stays what was released.
    sql: `DROP INDEX IF EXISTS idx_sessions_project_voided_completed;
      CREATE INDEX idx_sessions_project_voided_completed ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC,
        (CASE WHEN json_valid(verification_json) AND octet_length(printf('%s', verification_json)) =
        octet_length(verification_json) THEN CASE WHEN json_type(verification_json) IN ('object') THEN CASE
        (IFNULL(json_extract(verification_json, '$.status') IN ('passed', 'failed', 'in_progress',
        'not_run'), 0)) AND (COALESCE(json_type(verification_json, '$.summary'), 'null') IN ('null',
        'text')) AND (CASE COALESCE(json_type(verification_json, '$.gaps'), 'null') WHEN 'null' THEN 1 WHEN
        'array' THEN CASE WHEN json_array_length(verification_json, '$.gaps') = 0 THEN 1 WHEN
        json_array_length(verification_json, '$.gaps') <= 8 THEN IFNULL(json_type(verification_json,
        '$.gaps[0]'), 'text') IN ('text') AND IFNULL(json_type(verification_json, '$.gaps[1]'), 'text') IN
        ('text') AND IFNULL(json_type(verification_json, '$.gaps[2]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[3]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[4]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[5]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[6]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[7]'), 'text') IN ('text') END ELSE 0 END) WHEN 1 THEN
        iif(json_extract(verification_json, '$.status') = 'passed' AND json_array_length(verification_json,
        '$.gaps') > 0, 'partial', json_extract(verification_json, '$.status')) WHEN 0 THEN 'unreadable' END
        WHEN json_type(verification_json) = 'null' THEN 'not_supplied' ELSE 'unreadable' END WHEN
        COALESCE(verification_json, '') = '' THEN 'not_supplied' ELSE 'unreadable' END));
      CREATE INDEX idx_sessions_long_completed ON sessions(project_id,
        CASE WHEN unixepoch(completed_at) - unixepoch(started_at) < 172800 THEN 0
        WHEN unixepoch(completed_at) - unixepoch(started_at) < 345600 THEN 1
        WHEN unixepoch(completed_at) - unixepoch(started_at) < 691200 THEN 2
        WHEN unixepoch(completed_at) - unixepoch(started_at) < 1382400 THEN 3
        WHEN unixepoch(completed_at) - unixepoch(started_at) < 2764800 THEN 4
        ELSE 5 END,
        completed_at DESC, walk_seq DESC, started_at)
        WHERE voided_at IS NULL AND started_at < completed_at AND COALESCE(unixepoch(completed_at) - unixepoch(started_at), 86400) >= 86400;`,
  },
  {
    version: 83,
    name: "session-list-keys",
    // Every equality of the Sessions list leads an index that ends in the list's order (`sessionsInOrder`). An Agent's
    // Sessions: the index of the filter's options and counts, with live or voided as a value (`voided_at IS NULL`, an
    // equality for both) and the order after it. The voided Sessions of a project: their own index, which holds no live
    // row. No list walks every project's Sessions by completion time any more, so that index goes.
    sql: `DROP INDEX IF EXISTS idx_sessions_agent_client_project;
      CREATE INDEX idx_sessions_agent_client_project
        ON sessions(agent_client, project_id, (voided_at IS NULL), completed_at DESC, walk_seq DESC);
      CREATE INDEX idx_sessions_project_voided_only ON sessions(project_id, completed_at DESC, walk_seq DESC)
        WHERE voided_at IS NOT NULL;
      DROP INDEX IF EXISTS idx_sessions_completed;`,
  },
  {
    version: 84,
    name: "knowledge-waiting",
    // Why a Knowledge waits for a person, and the newest change of a file it applies to (#659). Derived
    // (`DERIVED_TABLES`): the path projection builds it from the facts. `reason` and `at` are generated, so they cannot
    // differ from the columns they follow from; the reasons are exclusive and the least number is the first. A rule
    // replaced twice over (`forked`, which wins over both) is read from the replacements and never stored here. The row's
    // key is the Knowledge's `walk_seq`, a project and a Session are theirs; the id of the Knowledge is kept because the
    // facts no longer give it once it is deleted. `context` is a hash of the project's name and root, only to tell that
    // the row was derived under another; NULL: it is to be found again (`contextNow`).
    sql: (db) => `CREATE TABLE knowledge_waiting (
        walk_seq INTEGER PRIMARY KEY,
        knowledge_id TEXT NOT NULL UNIQUE,
        project INTEGER NOT NULL,
        active INTEGER NOT NULL CHECK (active IN (0, 1)),
        own_walk_seq INTEGER,
        context BLOB,
        patterns_json TEXT NOT NULL,
        baseline_at INTEGER NOT NULL,
        doubted_at INTEGER,
        latest_at INTEGER,
        latest_walk_seq INTEGER,
        previous_at INTEGER,
        previous_walk_seq INTEGER,
        reason INTEGER GENERATED ALWAYS AS (
          CASE WHEN active = 0 THEN NULL WHEN doubted_at IS NOT NULL THEN 1 WHEN latest_at > baseline_at THEN 2 END
        ) VIRTUAL,
        at INTEGER GENERATED ALWAYS AS (
          CASE WHEN active = 0 THEN NULL WHEN doubted_at IS NOT NULL THEN doubted_at
            WHEN latest_at > baseline_at THEN latest_at END
        ) VIRTUAL
      );
      CREATE INDEX idx_knowledge_waiting_reason ON knowledge_waiting(project, reason, at)
        WHERE reason IS NOT NULL;
      CREATE INDEX idx_knowledge_waiting_latest_session ON knowledge_waiting(latest_walk_seq, previous_at)
        WHERE latest_walk_seq IS NOT NULL;
      CREATE INDEX idx_knowledge_waiting_previous_session ON knowledge_waiting(previous_walk_seq)
        WHERE previous_walk_seq IS NOT NULL;
      CREATE INDEX idx_knowledge_waiting_context ON knowledge_waiting(project, context);
      CREATE INDEX idx_path_stats_newest ON path_stats(project, last_changed_at);
      ${stampedTableSql(db, {
        table: "knowledge_feedback",
        stamps: ["walk_seq"],
        previous: ["walk_seq"],
        changes: MIGRATION_84_CHANGES.knowledge_feedback,
      })}`,
  },
  {
    version: 85,
    name: "knowledge-page-state",
    // The state of each Knowledge page (`projector/knowledge-page-state.ts`), derived: no row is filled in here. The
    // page gets a `walk_seq`, the integer tail of its lists' keys.
    sql: (db) => `
      ${stampedTableSql(db, {
        table: "knowledge_pages",
        stamps: ["walk_seq"],
        previous: [],
        order: "created_at, id",
        changes: MIGRATION_85_CHANGES.knowledge_pages,
      })}
      CREATE INDEX idx_sessions_readable ON sessions(project_id, completed_at, id, receipt_revision,
        (CASE WHEN json_valid(verification_json) AND octet_length(printf('%s', verification_json)) =
        octet_length(verification_json) THEN CASE WHEN json_type(verification_json) IN ('object') THEN CASE
        (IFNULL(json_extract(verification_json, '$.status') IN ('passed', 'failed', 'in_progress',
        'not_run'), 0)) AND (COALESCE(json_type(verification_json, '$.summary'), 'null') IN ('null',
        'text')) AND (CASE COALESCE(json_type(verification_json, '$.gaps'), 'null') WHEN 'null' THEN 1 WHEN
        'array' THEN CASE WHEN json_array_length(verification_json, '$.gaps') = 0 THEN 1 WHEN
        json_array_length(verification_json, '$.gaps') <= 8 THEN IFNULL(json_type(verification_json,
        '$.gaps[0]'), 'text') IN ('text') AND IFNULL(json_type(verification_json, '$.gaps[1]'), 'text') IN
        ('text') AND IFNULL(json_type(verification_json, '$.gaps[2]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[3]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[4]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[5]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[6]'), 'text') IN ('text') AND
        IFNULL(json_type(verification_json, '$.gaps[7]'), 'text') IN ('text') END ELSE 0 END) WHEN 1 THEN
        iif(json_extract(verification_json, '$.status') = 'passed' AND json_array_length(verification_json,
        '$.gaps') > 0, 'partial', json_extract(verification_json, '$.status')) WHEN 0 THEN 'unreadable' END
        WHEN json_type(verification_json) = 'null' THEN 'not_supplied' ELSE 'unreadable' END WHEN
        COALESCE(verification_json, '') = '' THEN 'not_supplied' ELSE 'unreadable' END))
        WHERE voided_at IS NULL;
      -- The triggers of sessions ask by it whether a page has a position at or after a Session (REACHED_BY_A_PAGE).
      CREATE INDEX idx_knowledge_pages_position
        ON knowledge_pages(project_id, covered_through_completed_at, covered_through_session_id);
      CREATE INDEX idx_knowledge_pages_project_walk ON knowledge_pages(project_id, walk_seq, id);
      CREATE TABLE knowledge_page_state (
        walk_seq INTEGER PRIMARY KEY,
        page_id TEXT NOT NULL UNIQUE,
        project INTEGER NOT NULL,
        seen INTEGER,
        late INTEGER NOT NULL,
        apart INTEGER NOT NULL,
        stale INTEGER NOT NULL CHECK (stale IN (0, 1)),
        requested_at INTEGER,
        saved_at INTEGER NOT NULL,
        reason INTEGER CHECK (reason IN (0, 3, 4)),
        at INTEGER AS (COALESCE(requested_at, saved_at)) VIRTUAL
      );
      CREATE INDEX idx_knowledge_page_state_seen ON knowledge_page_state(project, seen);
      CREATE INDEX idx_knowledge_page_state_project_saved ON knowledge_page_state(project, saved_at);
      CREATE INDEX idx_knowledge_page_state_saved ON knowledge_page_state(saved_at);
      CREATE INDEX idx_knowledge_page_state_project_waiting ON knowledge_page_state(project, reason, at)
        WHERE reason IS NOT NULL;
      CREATE INDEX idx_knowledge_page_state_waiting ON knowledge_page_state(reason, at)
        WHERE reason IS NOT NULL;
      CREATE TABLE knowledge_page_sources (
        page_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        PRIMARY KEY (page_id, session_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_knowledge_page_sources_session ON knowledge_page_sources(session_id, page_id);
      CREATE TABLE knowledge_page_projects (
        project INTEGER PRIMARY KEY,
        project_id TEXT NOT NULL UNIQUE,
        readable INTEGER NOT NULL
      );
      CREATE TABLE knowledge_page_counts (
        project INTEGER PRIMARY KEY,
        pages INTEGER NOT NULL,
        waiting INTEGER NOT NULL
      );
      ${changeTriggersSql(db, {
        projects: MIGRATION_85_CHANGES.projects,
        sessions: MIGRATION_85_CHANGES.sessions,
        session_links: MIGRATION_85_CHANGES.session_links,
        knowledge_page_versions: MIGRATION_85_CHANGES.knowledge_page_versions,
      })}`,
  },
  {
    version: 86,
    name: "attention-streams",
    // What lets the waiting list be read in key order a page at a time. A choice of a person is stamped, so the list of
    // what was put away has an order of its own; the report requests are kept in the order of their groups.
    sql: (db) => `
      ${stampedTableSql(db, { table: "attention_preferences", stamps: ["walk_seq"], previous: [], order: "updated_at, rowid" })}
      DROP INDEX IF EXISTS idx_report_synthesis_requests_scope;
      CREATE INDEX idx_report_synthesis_requests_scope
        ON report_synthesis_requests(project_id, period, range_from, range_to, calendar_key, requested_at, id);
      ${OPEN_SESSIONS_SQL}`,
  },
  {
    version: 87,
    name: "foreign-key-child-indexes",
    // Deleting a row looks for its children by each foreign key: without an index the whole child table is read per
    // deleted row. `tests/storage/foreign-key-indexes.test.ts` derives which keys need one and names the ones left out.
    sql: `CREATE INDEX idx_agent_review_items_knowledge ON agent_review_request_items(knowledge_id)
        WHERE knowledge_id IS NOT NULL;
      CREATE INDEX idx_knowledge_candidates_request ON knowledge_candidates(request_id);
      CREATE INDEX idx_knowledge_candidates_session ON knowledge_candidates(session_id) WHERE session_id IS NOT NULL;
      CREATE INDEX idx_knowledge_candidates_knowledge ON knowledge_candidates(knowledge_id)
        WHERE knowledge_id IS NOT NULL;
      CREATE INDEX idx_knowledge_candidates_review ON knowledge_candidates(review_request_id)
        WHERE review_request_id IS NOT NULL;
      CREATE INDEX idx_knowledge_pages_checked_through ON knowledge_pages(checked_through_session_id)
        WHERE checked_through_session_id IS NOT NULL;
      CREATE INDEX idx_knowledge_page_versions_project ON knowledge_page_versions(project_id);
      CREATE INDEX idx_outstanding_cleanup_items_session ON outstanding_cleanup_request_items(source_session_id);
      CREATE INDEX idx_outstanding_cleanup_items_item ON outstanding_cleanup_request_items(item_id);
      CREATE INDEX idx_outstanding_cleanup_items_examined ON outstanding_cleanup_request_items(examined_submission_id)
        WHERE examined_submission_id IS NOT NULL;
      CREATE INDEX idx_outstanding_cleanup_proposals_submission ON outstanding_cleanup_proposals(submission_id);
      CREATE INDEX idx_outstanding_item_events_cleanup_request ON outstanding_item_events(cleanup_request_id)
        WHERE cleanup_request_id IS NOT NULL;
      CREATE INDEX idx_outstanding_item_events_cleanup_proposal ON outstanding_item_events(cleanup_proposal_id)
        WHERE cleanup_proposal_id IS NOT NULL;
      CREATE INDEX idx_raw_snapshots_project ON raw_snapshots(project_id);
      CREATE INDEX idx_session_decisions_knowledge ON session_decisions(knowledge_id) WHERE knowledge_id IS NOT NULL;
      CREATE INDEX idx_session_decisions_review ON session_decisions(review_request_id)
        WHERE review_request_id IS NOT NULL;
      CREATE INDEX idx_session_diagrams_project ON session_diagrams(project_id);`,
  },
  {
    version: 88,
    name: "file-rewrite-debt",
    // The data revision of the last permanent deletion that the file still holds the content of (`file-rewrite.ts`).
    sql: "ALTER TABLE change_revisions ADD COLUMN rewrite_owed_revision INTEGER",
  },
  {
    version: 89,
    name: "one-link-per-pair",
    before: settleStoredLinks,
    sql: `CREATE UNIQUE INDEX idx_session_links_pair
      ON session_links(min(session_id, related_session_id), max(session_id, related_session_id))`,
  },
  {
    version: 90,
    name: "request-status-elsewhere",
    sql: "",
    after: allowElsewhereStatus,
  },
  {
    version: DELETION_RECORD_VERSION,
    name: "deletion-record",
    sql: DELETION_RECORD_SQL,
  },
  {
    version: 92,
    name: "answer-row-indexes",
    // Reads that passed every row of a project, or of the table, for a few: the Sessions changed after they were
    // finished, the confirmed conventions, and the void history of a Session.
    sql: `CREATE INDEX idx_sessions_updated_later ON sessions(project_id, updated_at, completed_at)
        WHERE voided_at IS NULL AND updated_at > completed_at
          AND updated_at > strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+60 seconds');
      CREATE INDEX idx_knowledge_conventions ON knowledge(project_id, convention_confirmed_at, id)
        WHERE status = 'active' AND convention_confirmed_at IS NOT NULL AND convention_confirmed_at <> '';
      CREATE INDEX idx_void_audit_target ON void_audit(target_id, occurred_at) WHERE target_type = 'session';`,
  },
  {
    version: 93,
    name: "first-idempotency-key",
    // The key a Session was made under on the computer it came from; its own key is then its address (`record-key.ts`).
    before: (db) =>
      db.exec(`ALTER TABLE sessions ADD COLUMN first_idempotency_key TEXT
        CHECK (first_idempotency_key IS NULL OR idempotency_key = 'record:' || id)`),
    sql: (db) => `${stampedTableSql(db, {
      table: "sessions",
      stamps: ["walk_seq", "change_seq", "content_seq"],
      previous: ["walk_seq", "change_seq", "content_seq"],
      changes: MIGRATION_85_CHANGES.sessions,
      content: SESSION_COLUMN_CLASSES,
    })}
      CREATE INDEX idx_sessions_first_key ON sessions(project_id, first_idempotency_key)
        WHERE first_idempotency_key IS NOT NULL;
      CREATE INDEX idx_deletion_record_key ON deletion_record(key_hash) WHERE key_hash IS NOT NULL;`,
    after: addressImportedSessions,
  },
  {
    version: 94,
    name: "knowledge-page-update-requests",
    // Each update request is a row with an ID of its own, so an answer names the requests it saw and two databases merge
    // by ID (#609). The one time a page held becomes a row whose ID follows from the page and the time: two machines that
    // upgrade apart, or import an older file, make the same row. Those rows are written before the new table has
    // triggers: the page's derived state reads the same time as before, so nothing is queued.
    // The triggers that name the dropped column go first and are made again from the table without it.
    sql: `CREATE TABLE knowledge_page_update_requests (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL REFERENCES knowledge_pages(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        requested_at TEXT NOT NULL,
        answered_by TEXT CHECK (answered_by <> '')
      );
      INSERT INTO knowledge_page_update_requests (id, page_id, project_id, requested_at)
        SELECT 'page:' || id || ':' || update_requested_at, id, project_id, update_requested_at
        FROM knowledge_pages WHERE update_requested_at IS NOT NULL;
      CREATE INDEX idx_knowledge_page_update_requests_page
        ON knowledge_page_update_requests(page_id, answered_by, requested_at, id);
      CREATE INDEX idx_knowledge_page_update_requests_project
        ON knowledge_page_update_requests(project_id, answered_by, page_id, requested_at);
      DROP INDEX IF EXISTS idx_knowledge_pages_update_requested;
      DROP TRIGGER IF EXISTS trg_instant_knowledge_pages_insert;
      DROP TRIGGER IF EXISTS trg_instant_knowledge_pages_update;
      DROP TRIGGER IF EXISTS trg_stamp_knowledge_pages_alone;
      ALTER TABLE knowledge_pages DROP COLUMN update_requested_at;`,
    after: (db) => {
      db.exec(
        stampedTableSql(db, {
          table: "knowledge_pages",
          stamps: ["walk_seq"],
          previous: ["walk_seq"],
          changes: MIGRATION_94_CHANGES.knowledge_pages,
        }),
      );
      db.exec(
        stampedTableSql(db, {
          table: "knowledge_page_update_requests",
          stamps: [],
          previous: [],
          changes: MIGRATION_94_CHANGES.knowledge_page_update_requests,
        }),
      );
      db.exec(tableInstantTriggersSql(db, "knowledge_pages"));
      db.exec(tableInstantTriggersSql(db, "knowledge_page_update_requests"));
    },
  },
  {
    version: 95,
    name: "knowledge-own-status",
    // Whether an item is shown as archived only while a newer version is active (`knowledge-own-status.ts`). What
    // archived the items here is not recorded, so each stays archived.
    before: (db) =>
      db.exec(`ALTER TABLE knowledge ADD COLUMN status_overridden INTEGER NOT NULL DEFAULT 0
        CHECK (status_overridden = 0 OR (status_overridden = 1 AND status = 'archived'))`),
    sql: (db) =>
      stampedTableSql(db, {
        table: "knowledge",
        stamps: ["walk_seq", "change_seq"],
        previous: ["walk_seq", "change_seq"],
        changes: MIGRATION_85_CHANGES.knowledge,
      }),
  },
  {
    version: 96,
    name: "row-versions",
    // Which of two computers changed a row before is not recorded: every row starts with a count made from what it says.
    before: (db) => {
      db.exec("ALTER TABLE change_revisions ADD COLUMN author TEXT NOT NULL DEFAULT ''");
      writeVersionAuthor(db, newVersionAuthor());
    },
    sql: (db) => VERSIONED_TABLES.map((table) => versionedTableSql(db, table)).join("\n"),
    after: (db) => {
      for (const table of VERSIONED_TABLES) withoutTableTriggers(db, table, () => writeFirstVersions(db, table));
    },
  },
  {
    version: 97,
    name: "decision-left",
    // What the save of a decision said is left of it (`decision-left.ts`). Nobody was asked before, so no row has any.
    before: (db) =>
      db.exec(
        "ALTER TABLE session_decisions ADD COLUMN left_json TEXT CHECK (left_json IS NULL OR json_valid(left_json))",
      ),
    sql: (db) => versionedTableSql(db, "session_decisions"),
  },
  {
    version: 98,
    name: "unreadable-versions",
    // The triggers of migration 96 stopped every write of a row whose version is no JSON (`renewedAuthorSql`).
    sql: (db) => VERSIONED_TABLES.map((table) => versionedTableSql(db, table)).join("\n"),
  },
  {
    version: 99,
    name: "cleanup-evidence-count",
    // How many Sessions a cleanup verdict was submitted with (`query/cleanup-evidence.ts`): a deletion takes the row of
    // one, and what is left cannot say that. One deleted before this is not recorded anywhere, so the rows are counted.
    sql: `ALTER TABLE outstanding_cleanup_proposals ADD COLUMN evidence_count INTEGER NOT NULL DEFAULT 0
      CHECK (evidence_count >= 0)`,
    after: (db) =>
      withoutTableTriggers(db, "outstanding_cleanup_proposals", () =>
        db.exec(`UPDATE outstanding_cleanup_proposals SET evidence_count = (
          SELECT COUNT(*) FROM outstanding_cleanup_proposal_evidence e WHERE e.proposal_id = outstanding_cleanup_proposals.id)`),
      ),
  },
];

/** A versioned table's triggers over the columns it has now, with `vv` beside the stamps. */
function versionedTableSql(db: DatabaseSync, table: VersionedTable): string {
  const present = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(({ name }) => name);
  const previous = (Object.keys(STAMP_COLUMNS) as StampColumn[]).filter((stamp) => present.includes(stamp));
  const changes: readonly ChangeEntry[] = MIGRATION_94_CHANGES[table];
  return stampedTableSql(db, {
    table,
    stamps: [...previous.filter((stamp) => stamp !== "vv"), "vv"],
    previous,
    ...(changes.length > 0 ? { changes } : {}),
    ...(table === "sessions" ? { content: SESSION_COLUMN_CLASSES } : {}),
  });
}

/**
 * A database that imported Sessions does not say which: a row without the print of its call is one of them, or was made
 * here before calls were printed. Both take their address and keep their key beside it, so a call under that key asks
 * once rather than writes into another computer's work. No Session came from elsewhere where no import added one; an
 * import whose counts nobody can read may have.
 */
function addressImportedSessions(db: DatabaseSync): void {
  const imported = db
    .prepare(
      `SELECT 1 FROM project_data_import_audits
       WHERE CASE WHEN json_valid(additions_json) THEN json_type(additions_json) <> 'object'
                    OR json_extract(additions_json, '$.sessions') > 0 ELSE 1 END LIMIT 1`,
    )
    .get();
  if (!imported) return;
  // Nothing derived reads a key, and the stamps of a row say when its content changed.
  withoutTableTriggers(db, "sessions", () =>
    db.exec(`UPDATE sessions SET first_idempotency_key = idempotency_key, idempotency_key = 'record:' || id
      WHERE request_fingerprint IS NULL`),
  );
}

/** Leaves each pair of Sessions the one row `settleLinks` gives it, written under the row's own ID. */
function settleStoredLinks(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT id, session_id, related_session_id, relation, source, created_at, removed_at, changed_at
       FROM session_links ORDER BY id`,
    )
    .all() as LinkRow[];
  const kept = new Map(settleLinks(rows).map((row) => [row.id, row]));
  const remove = db.prepare("DELETE FROM session_links WHERE id = ?");
  for (const { id } of rows) if (!kept.has(id)) remove.run(id);
  // Nothing derived reads a link's decision time, so dating a row is no change to follow.
  withoutTableTriggers(db, "session_links", () => {
    const date = db.prepare("UPDATE session_links SET changed_at = ? WHERE id = ?");
    for (const { id, changed_at } of rows) {
      const row = kept.get(id);
      if (row && row.changed_at !== changed_at) date.run(row.changed_at, id);
    }
  });
}

/**
 * Knowledge stops storing its answers (`knowledge-feedback.ts`): what the columns and reports say becomes reports, one
 * per natural key, the columns are emptied, and a record left in doubt loses its convention mark. The guard of a stamp
 * names every column, so the report table's triggers are generated again with the new one.
 */
function deriveKnowledgeAnswers(db: DatabaseSync): void {
  db.exec(
    stampedTableSql(db, {
      table: "knowledge_feedback",
      stamps: ["walk_seq"],
      previous: ["walk_seq"],
    }),
  );
  convertStoredReports(db);
  db.exec(
    `CREATE UNIQUE INDEX idx_knowledge_feedback_person ON knowledge_feedback(knowledge_id, occurred_at)
       WHERE session_id IS NULL;
     CREATE INDEX idx_knowledge_feedback_against ON knowledge_feedback(knowledge_id, session_id)
       WHERE kind = 'contradicted' AND reversed_at IS NULL`,
  );
  withoutTableTriggers(db, "knowledge", () =>
    db.exec(
      `UPDATE knowledge SET last_confirmed_at = NULL, last_confirmed_session_id = NULL, review_json = NULL
       WHERE last_confirmed_at IS NOT NULL OR last_confirmed_session_id IS NOT NULL OR review_json IS NOT NULL`,
    ),
  );
  const marked = db.prepare("SELECT id FROM knowledge WHERE convention_confirmed_at <> ''").all() as Array<{
    id: string;
  }>;
  const withdrawal = JSON.stringify({ at: nowIso(), by: "system", reason: "needs_review" });
  const withdraw = db.prepare(
    "UPDATE knowledge SET convention_confirmed_at = NULL, convention_withdrawal_json = ? WHERE id = ?",
  );
  for (const id of conventionsInDoubt(
    db,
    marked.map((row) => row.id),
  ))
    withdraw.run(withdrawal, id);
}

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

/**
 * @internal test-only: the versions in order. Numbers are assigned per work stream, so a branch may skip some (60 can
 * follow 57); a test that needs "the version before" reads it here, not as LATEST_SCHEMA_VERSION - 1.
 */
export const SCHEMA_MIGRATION_VERSIONS: readonly number[] = MIGRATIONS.map((migration) => migration.version);

/** @internal test-only: a migration's SQL as it would run on `db` (a generated migration reads the database). */
export function schemaMigrationSql(version: number, db: DatabaseSync): string | undefined {
  const sql = MIGRATIONS.find((migration) => migration.version === version)?.sql;
  return typeof sql === "function" ? sql(db) : sql;
}

export function getAppliedSchemaVersions(db: DatabaseSync): number[] {
  const tableExists = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!tableExists) {
    return [];
  }
  return (db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>).map(
    (row) => row.version,
  );
}

export function getNextPendingSchemaMigrationVersion(db: DatabaseSync): number | undefined {
  const applied = new Set(getAppliedSchemaVersions(db));
  return MIGRATIONS.find((migration) => !applied.has(migration.version))?.version;
}

export function applySchemaMigrations(db: DatabaseSync, context: SchemaMigrationContext): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const applied = new Set(getAppliedSchemaVersions(db));
  const record = db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)");
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) {
      continue;
    }
    const apply = () => {
      migration.before?.(db, context);
      db.exec(typeof migration.sql === "function" ? migration.sql(db) : migration.sql);
      return migration.after?.(db, context);
    };
    const report = migration.version < DERIVED_ANSWERS_VERSION ? readingStoredAnswers(apply) : apply();
    record.run(migration.version, migration.name, nowIso());
    if (report) {
      db.prepare("UPDATE schema_migrations SET report = ? WHERE version = ?").run(
        JSON.stringify(report),
        migration.version,
      );
    }
  }
}

/** Whether the instant triggers are exactly the set generated from the stored-time list, by name and text. */
function storedTimeTriggersCurrent(db: DatabaseSync): boolean {
  generatedStoredTimeTriggers ??= new Map(
    storedTimeTriggers(TIME_COLUMN_LIST, MIGRATION_57_TIME_JSON_FIELDS).map((trigger) => [trigger.name, trigger.sql]),
  );
  const stored = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND substr(name, 1, 12) = 'trg_instant_'")
    .all() as Array<{ name: string; sql: string }>;
  return (
    stored.length === generatedStoredTimeTriggers.size &&
    stored.every((trigger) => generatedStoredTimeTriggers!.get(trigger.name) === trigger.sql)
  );
}

/**
 * Whether the stored times must be checked before anything is written: migration 57 is still to run, or the instant
 * triggers are not the generated set, so values may have been written that they would have refused.
 */
export function storedTimesPending(db: DatabaseSync): boolean {
  return !getAppliedSchemaVersions(db).includes(STORED_TIMES_MIGRATION_VERSION) || !storedTimeTriggersCurrent(db);
}

/**
 * After the migrations: a table rebuilt by a migration, or a trigger dropped by hand, has lost its instant triggers.
 * They are made again as migration 57 makes them, and a value written while they were missing is respelled, or stops
 * the upgrade like migration 57 (the preflight has listed such a value before anything was written).
 */
export function restoreStoredTimeTriggers(db: DatabaseSync, context: SchemaMigrationContext): void {
  if (!getAppliedSchemaVersions(db).includes(STORED_TIMES_MIGRATION_VERSION) || !storedTimesPending(db)) return;
  beforeStoredTimes(db, context);
  db.exec(instantTriggersSql(db));
  // The values were respelled with the change triggers off, so nothing queued them.
  if (Object.keys(afterStoredTimes(db).rewritten as object).length > 0) clearDerived(db);
}

/**
 * The preflight of the stored times, on the database as found, before the pre-migration backup: the values that neither
 * denote an instant inside UTC years 0000–9999 nor (with readings) have one. It reads only, so a stopped upgrade has
 * written nothing.
 */
export function readStoredTimePreflight(db: DatabaseSync): StoredTimePreflight {
  return StoredTimePreflight.read(db, MIGRATION_57_TIME_COLUMNS, MIGRATION_57_TIME_JSON_FIELDS);
}
