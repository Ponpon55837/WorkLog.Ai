import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { PROJECT_DATA_LOCAL_ONLY_COLUMNS, PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { REDACTED_TEXT_FIELDS } from "../../packages/storage/src/database-redaction.js";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import { KEEPS_ROWS_NAMING_REMOVED_DATA } from "./project-data-lists.js";

/**
 * Built from project data and rebuildable from it, so a restore does not have to keep them. The search and file-posting
 * tables are derived too, but stay on the other list until a restore empties and rebuilds them.
 */
const DERIVED: Record<string, string> = {
  record_changes: "which entities changed, for projections that are rebuilt from the facts",
  projection_state: "a projection's progress; without it the projection builds again",
  projection_skips: "what a projection could not read; found again when it builds",
  projection_walks: "where a projection's unfinished walk stands",
  session_paths: "the paths each Session changed, read from its own row",
  session_path_sets: "a hash of each Session's paths, to tell that they changed",
  path_stats: "counts per path, kept from session_paths",
  graph_file_totals: "how many files a project's live Sessions list and how often, kept from session_paths",
  session_texts: "which Sessions the list's text search holds, read from the Session rows",
  session_text_fts: "full-text index of the Sessions' own text",
  knowledge_applies: "keys of the paths a Knowledge applies to, kept from knowledge",
  knowledge_page_state: "what each Knowledge page waits for, from the pages, Sessions and links",
  knowledge_page_sources: "the Sessions each page cites, read from its sections",
  knowledge_page_projects: "the number of readable Sessions of each project",
  knowledge_page_counts: "the pages of each project and those that wait, counted",
  knowledge_waiting: "why a Knowledge waits for a person, kept from knowledge, its reports and session_paths",
  search_documents: "search index: each document's chunk hashes, built from the source rows",
  search_raw_chunks: "search index: derived raw-content hashes, built from the source rows",
  search_path_refs: "search index: which documents have a path, built from the source rows",
  search_paths: "search index paths, built from the source rows",
  search_fts: "full-text index of the chunks",
};

/** Not project data, and left as a restore brings them. */
const KEPT_AFTER_RESTORE: Record<string, string> = {
  schema_migrations: "schema version bookkeeping",
  project_data_import_audits: "content-free audit of imports on this machine",
  project_deletion_audit: "content-free audit that must outlive the deleted project",
  session_deletion_audit: "content-free audit (ids, time, counts) that must outlive the deleted Session",
  knowledge_page_deletion_audit:
    "content-free audit (ids, time, counts) that outlives the deleted page so an import does not add it back",
  deletion_record: "ids of rows deleted for good here, so an import does not add them back",
  deletion_scope: "single row: the id of the project being deleted, empty outside that transaction",
  cleared_refs: "ids an emptied reference named, for exports and for the target's return; goes with its row",
  project_location_audit: "content-free location-change audit that must not retain either path",
  database_maintenance_runs: "per-database maintenance history",
  agent_read_audit: "content-free passive log of Agent reads (ids and counts only), pruned by age and count",
  agent_read_audit_records: "id-only index of the Sessions and Knowledge each audited read returned",
  open_sessions: "which live Sessions have an open decision or item, kept by triggers in the write that changes it",
  change_revisions: "single-row internal database and notification revision bookkeeping, not project data",
};

const NOT_PROJECT_DATA: Record<string, string> = { ...DERIVED, ...KEPT_AFTER_RESTORE };

const NO_FREE_TEXT: Record<string, string> = {
  projects: "name, root path, and https repository URL (credentials rejected) are chosen by the user in the Web UI",
  session_links: "ids, relation, and source only",
  attention_preferences: "source ids, fingerprints, display intent, revision and times only; no searchable content",
  knowledge_feedback: "ids, kind, and time only",
  knowledge_page_update_requests: "ids, time, and the id of the answer only",
  outstanding_item_events: "item/session ids, status transitions, source, and time only",
  outstanding_cleanup_requests: "ids, idempotency key, status, and times only",
  outstanding_cleanup_submissions: "ids, idempotency key, payload hash, and time only",
  outstanding_cleanup_proposal_evidence: "ids, version fingerprints, and times only",
  report_summary_replacements: "two version ids and the report group (project, period, dates, calendar key) only",
};

function userTables(db: DatabaseSync): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>
  )
    .map((row) => row.name)
    .filter((name) => !/^(search_fts|session_text_fts)_|^session_text_terms$/.test(name));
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

  it("puts each table that is not project data on exactly one side: derived, or kept after a restore", () => {
    expect(Object.keys(DERIVED).filter((table) => table in KEPT_AFTER_RESTORE)).toEqual([]);
    expect(Object.keys(NOT_PROJECT_DATA).filter((table) => !userTables(db).includes(table))).toEqual([]);
    expect(Object.keys(DERIVED).sort()).toEqual([
      "graph_file_totals",
      "knowledge_applies",
      "knowledge_page_counts",
      "knowledge_page_projects",
      "knowledge_page_sources",
      "knowledge_page_state",
      "knowledge_waiting",
      "path_stats",
      "projection_skips",
      "projection_state",
      "projection_walks",
      "record_changes",
      "search_documents",
      "search_fts",
      "search_path_refs",
      "search_paths",
      "search_raw_chunks",
      "session_path_sets",
      "session_paths",
      "session_text_fts",
      "session_texts",
    ]);
    // What a restore, redaction or upgrade forgets is exactly the derived side.
    expect([...DERIVED_TABLES].sort()).toEqual(Object.keys(DERIVED).sort());
    expect(Object.values(NOT_PROJECT_DATA).filter((reason) => !reason)).toEqual([]);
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
    // Its one text a caller supplies, the client's name, is masked like any other; nothing else of it is text.
    expect(REDACTED_TEXT_FIELDS.agent_read_audit).toEqual(["agent_client"]);
    expect(PROJECT_DATA_TABLES).not.toContain("agent_read_audit");
  });

  it("keeps raw handoff hashes on the rebuildable search index", () => {
    expect(columns(db, "search_raw_chunks")).toContain("content_hash");
    expect(NOT_PROJECT_DATA.search_raw_chunks).toContain("derived raw-content hashes");
  });

  it("moves the counter by exactly one trigger for each operation on every project data table only", () => {
    const counting = (
      db.prepare("SELECT tbl_name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{
        tbl_name: string;
        sql: string;
      }>
    ).filter((trigger) => /UPDATE\s+change_revisions\s+SET\s+data_revision/i.test(trigger.sql));
    const wrong = PROJECT_DATA_TABLES.flatMap((table) =>
      (["INSERT", "UPDATE", "DELETE"] as const).flatMap((operation) => {
        const found = counting.filter(
          (trigger) => trigger.tbl_name === table && new RegExp(`\\bAFTER\\s+${operation}\\b`, "i").test(trigger.sql),
        );
        return found.length === 1 ? [] : [`${table}:${operation}:${found.length}`];
      }),
    );

    expect(wrong).toEqual([]);
    const exported = new Set<string>(PROJECT_DATA_TABLES);
    expect(counting.filter((trigger) => !exported.has(trigger.tbl_name)).map((trigger) => trigger.tbl_name)).toEqual(
      [],
    );
  });
});
