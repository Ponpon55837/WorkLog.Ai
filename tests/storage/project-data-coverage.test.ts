import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { PROJECT_DATA_LOCAL_ONLY_COLUMNS, PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { REDACTED_TEXT_FIELDS } from "../../packages/storage/src/database-redaction.js";
import { KEEPS_ROWS_NAMING_REMOVED_DATA } from "./project-data-lists.js";

const NOT_PROJECT_DATA: Record<string, string> = {
  schema_migrations: "schema version bookkeeping",
  search_chunks: "search index and derived raw-content hashes, rebuilt from the source rows",
  search_paths: "search index, rebuilt from the source rows",
  search_dirty: "search index queue",
  related_work_paths: "derived confirmed Session file postings; rebuilt, FK cascades on permanent deletion",
  related_work_dirty: "id-only file-posting rebuild queue; FK cascades on permanent deletion",
  search_fts: "full-text index, rebuilt from the source rows",
  project_data_import_audits: "content-free audit of imports on this machine",
  project_deletion_audit: "content-free audit that must outlive the deleted project",
  session_deletion_audit: "content-free audit (ids, time, counts) that must outlive the deleted Session",
  knowledge_page_deletion_audit:
    "content-free audit (ids, time, counts) that outlives the deleted page so an import does not add it back",
  project_location_audit: "content-free location-change audit that must not retain either path",
  database_maintenance_runs: "per-database maintenance history",
  agent_read_audit: "content-free passive log of Agent reads (ids and counts only), pruned by age and count",
  agent_read_audit_records: "id-only index of the Sessions and Knowledge each audited read returned",
  change_revisions: "single-row internal database and notification revision bookkeeping, not project data",
};

const NO_FREE_TEXT: Record<string, string> = {
  projects: "name, root path, and https repository URL (credentials rejected) are chosen by the user in the Web UI",
  session_links: "ids, relation, and source only",
  attention_preferences: "source ids, fingerprints, display intent, revision and times only; no searchable content",
  knowledge_feedback: "ids, kind, and time only",
  outstanding_item_events: "item/session ids, status transitions, source, and time only",
  outstanding_cleanup_requests: "ids, idempotency key, status, and times only",
  outstanding_cleanup_submissions: "ids, idempotency key, payload hash, and time only",
  outstanding_cleanup_proposal_evidence: "ids, version fingerprints, and times only",
  agent_review_requests:
    "ids, idempotency key, status, counts, and times only; the failure reason is a fixed system message",
  agent_review_submissions: "ids, idempotency key, payload hash, per-item outcome codes, and time only",
  report_summary_replacements: "two version ids and the report group (project, period, dates, calendar key) only",
};

function userTables(db: DatabaseSync): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>
  )
    .map((row) => row.name)
    .filter((name) => !name.startsWith("search_fts_"));
}

function columns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name).sort();
}

describe("project data coverage", () => {
  const db = new DatabaseSync(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");

  it("classifies every table as exportable project data or an explicit exception", () => {
    const exported = new Set<string>(PROJECT_DATA_TABLES);
    const unclassified = userTables(db).filter((table) => !exported.has(table) && !(table in NOT_PROJECT_DATA));
    // A new table must join PROJECT_DATA_TABLES (plus export, import, and deletion handling) or NOT_PROJECT_DATA.
    expect(unclassified).toEqual([]);
    expect(PROJECT_DATA_TABLES.filter((table) => !userTables(db).includes(table))).toEqual([]);
  });

  it("lists only project-data tables as keeping rows that name removed data", () => {
    expect(Object.keys(KEEPS_ROWS_NAMING_REMOVED_DATA)).toEqual(["report_summary_replacements"]);
    for (const table of Object.keys(KEEPS_ROWS_NAMING_REMOVED_DATA)) {
      expect(PROJECT_DATA_TABLES as readonly string[]).toContain(table);
    }
  });

  it("lets db:redact scan the free text of every project data table", () => {
    const scanned = new Set(Object.keys(REDACTED_TEXT_FIELDS));
    // A new table with text must join REDACTED_TEXT_FIELDS in database-redaction.ts, or NO_FREE_TEXT with a reason.
    expect(PROJECT_DATA_TABLES.filter((table) => !scanned.has(table) && !(table in NO_FREE_TEXT))).toEqual([]);
    for (const [table, fields] of Object.entries(REDACTED_TEXT_FIELDS)) {
      const existing = new Set(columns(db, table));
      expect({ table, missing: fields.filter((field) => !existing.has(field)) }).toEqual({ table, missing: [] });
    }
  });

  it("exports exactly the columns each project data table has", () => {
    for (const table of PROJECT_DATA_TABLES) {
      // A new column must be added to projectDataExportTableColumns, or it silently drops out of exports.
      const local = PROJECT_DATA_LOCAL_ONLY_COLUMNS[table] ?? [];
      expect({ table, columns: [...projectDataExportTableColumns[table]].sort() }).toEqual({
        table,
        columns: columns(db, table).filter((column) => !local.includes(column)),
      });
    }
  });

  it("keeps the read audit's response size a content-free number outside export and db:redact", () => {
    const info = db.prepare("PRAGMA table_info(agent_read_audit)").all() as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: unknown;
    }>;
    expect(info.find((column) => column.name === "response_chars")).toMatchObject({
      type: "INTEGER",
      notnull: 0,
      dflt_value: null,
    });
    expect(NOT_PROJECT_DATA.agent_read_audit).toContain("content-free");
    expect(Object.keys(REDACTED_TEXT_FIELDS)).not.toContain("agent_read_audit");
    expect(PROJECT_DATA_TABLES).not.toContain("agent_read_audit");
  });

  it("keeps raw handoff hashes on the rebuildable search index", () => {
    expect(columns(db, "search_chunks")).toContain("content_hash");
    expect(NOT_PROJECT_DATA.search_chunks).toContain("derived raw-content hashes");
  });

  it("creates insert, update, and delete revision triggers for every project data table only", () => {
    const triggerNames = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    );
    const missing = PROJECT_DATA_TABLES.flatMap((table) =>
      (["insert", "update", "delete"] as const).flatMap((operation) => {
        // An insert or update moves the counter through its revision trigger or, on a stamped table, the stamp.
        const names = [`trg_data_revision_${table}_${operation}`, `trg_stamp_${table}_${operation}`];
        return names.filter((name) => triggerNames.has(name)).length === 1 ? [] : [`${table}:${operation}`];
      }),
    );

    expect(missing).toEqual([]);
    expect([...triggerNames].filter((name) => name.startsWith("trg_data_revision_search_")).sort()).toEqual([]);
  });
});
