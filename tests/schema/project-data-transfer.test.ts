import { describe, expect, it } from "vitest";
import {
  TIME_COLUMNS,
  PROJECT_DATA_TABLES,
  reportCalendarInstants,
  serializeReportCalendar,
  type ProjectDataTable,
} from "../../packages/core/src/index.js";
import {
  projectDataExportRequestSchema,
  projectDataExportSchema,
  projectDataExportScopeSchema,
  projectDataExportTableColumns,
  jsonTextExceedsDepth,
  MAX_STORED_JSON_DEPTH,
  projectDataImportInputSchema,
  projectPathRemapSchema,
} from "../../packages/schema/src/index.js";

type ProjectDataTables = Record<ProjectDataTable, Array<Record<string, string | number | null>>>;

const requiredColumns: Record<ProjectDataTable, readonly string[]> = {
  attention_preferences: ["project_id", "kind", "source_id", "source_revision", "state", "revision", "updated_at"],
  projects: ["name", "root_path", "status", "created_at", "updated_at"],
  sessions: [
    "project_id",
    "idempotency_key",
    "title",
    "summary",
    "work_summary_json",
    "status",
    "execution_status",
    "completed_at",
    "created_at",
    "changed_files_json",
    "changed_files_provenance_json",
    "changed_file_changes_json",
  ],
  work_events: ["session_id", "type", "summary", "occurred_at"],
  raw_snapshots: ["session_id", "project_id", "kind", "content", "captured_at"],
  evidence: ["session_id", "project_id", "kind", "reference", "captured_at"],
  void_audit: ["target_type", "target_id", "session_id", "project_id", "action", "occurred_at"],
  session_verification_updates: ["session_id", "source", "resulting_json", "created_at"],
  session_links: ["session_id", "related_session_id", "relation", "source", "created_at"],
  knowledge: [
    "project_id",
    "idempotency_key",
    "kind",
    "title",
    "body",
    "tags_json",
    "references_json",
    "status",
    "created_at",
    "updated_at",
    "applies_to_json",
  ],
  session_decisions: ["session_id", "project_id", "position", "text", "origin", "review_status"],
  knowledge_audit: ["knowledge_id", "project_id", "action", "after_json", "changed_fields_json", "occurred_at"],
  knowledge_candidate_requests: ["project_id", "status", "requested_at", "source_session_ids_json", "candidate_count"],
  knowledge_candidates: [
    "request_id",
    "project_id",
    "kind",
    "title",
    "body",
    "tags_json",
    "references_json",
    "applies_to_json",
    "rationale",
    "status",
    "created_at",
  ],
  report_synthesis_requests: [
    "idempotency_key",
    "scope_type",
    "period",
    "range_from",
    "range_to",
    "status",
    "requested_at",
    "source_session_ids_json",
  ],
  report_presentations: ["summary_id", "revision", "state_json", "actor", "created_at"],
  report_summaries: [
    "request_id",
    "period",
    "range_from",
    "range_to",
    "title",
    "executive_summary",
    "themes_json",
    "highlights_json",
    "verification_json",
    "comparison_json",
    "risks_json",
    "decisions_json",
    "next_steps_json",
    "source_session_ids_json",
    "generated_by_agent",
    "prompt_version",
    "created_at",
  ],
  report_summary_replacements: ["replaced_id", "replaced_by_id", "period", "range_from", "range_to"],
  metadata_backfill_requests: ["idempotency_key", "scope_type", "status", "requested_at", "source_session_ids_json"],
  session_summary_updates: [
    "session_id",
    "idempotency_key",
    "mode",
    "summary",
    "previous_summary",
    "resulting_summary",
    "created_at",
  ],
  session_work_summary_updates: [
    "session_id",
    "idempotency_key",
    "mode",
    "work_summary_json",
    "previous_work_summary_json",
    "resulting_work_summary_json",
    "created_at",
  ],
  outstanding_items: ["source_session_id", "project_id", "position", "text", "status", "created_at", "updated_at"],
  outstanding_item_events: ["item_id", "project_id", "to_status", "source", "created_at"],
  outstanding_cleanup_requests: ["project_id", "idempotency_key", "status", "requested_at", "item_count"],
  outstanding_cleanup_submissions: ["request_id", "project_id", "idempotency_key", "payload_hash", "created_at"],
  outstanding_cleanup_request_items: [
    "request_id",
    "project_id",
    "item_id",
    "source_session_id",
    "position",
    "text",
    "item_updated_at",
    "source_updated_at",
    "source_fingerprint",
    "source_completed_at",
  ],
  outstanding_cleanup_proposals: [
    "request_id",
    "project_id",
    "request_item_id",
    "submission_id",
    "target_status",
    "reason",
    "review_status",
    "created_at",
  ],
  outstanding_cleanup_proposal_evidence: [
    "proposal_id",
    "project_id",
    "session_id",
    "session_updated_at",
    "session_fingerprint",
    "session_completed_at",
  ],
  knowledge_feedback: ["knowledge_id", "project_id", "kind", "occurred_at"],
  session_diagrams: ["session_id", "project_id", "idempotency_key", "title", "kind", "source", "created_at"],
  knowledge_pages: ["project_id", "slug", "title", "question", "sections_json", "created_at", "updated_at"],
  knowledge_page_versions: ["page_id", "project_id", "title", "question", "sections_json", "author", "created_at"],
  agent_review_requests: ["project_id", "idempotency_key", "status", "requested_at", "item_count", "omitted_count"],
  agent_review_submissions: [
    "request_id",
    "project_id",
    "idempotency_key",
    "payload_hash",
    "results_json",
    "created_at",
  ],
  agent_review_request_items: ["request_id", "project_id", "item_kind", "item_id", "position", "fingerprint"],
};

const enumDefaults: Partial<Record<ProjectDataTable, Record<string, string>>> = {
  attention_preferences: { kind: "decision", state: "visible" },
  projects: { status: "tracked" },
  sessions: { status: "finalized", execution_status: "completed" },
  work_events: { type: "execution" },
  raw_snapshots: { kind: "handoff" },
  void_audit: { target_type: "evidence", action: "restored" },
  session_verification_updates: { source: "web" },
  session_links: { relation: "continues", source: "agent" },
  knowledge: { kind: "pattern", status: "active" },
  session_decisions: { origin: "agent_autonomous", review_status: "pending" },
  knowledge_audit: { action: "updated" },
  knowledge_candidate_requests: { status: "completed" },
  knowledge_candidates: { kind: "gotcha", status: "proposed" },
  report_synthesis_requests: { scope_type: "project", period: "month", status: "completed" },
  report_summaries: { period: "month" },
  report_presentations: { actor: "web" },
  report_summary_replacements: { period: "month" },
  metadata_backfill_requests: { scope_type: "project", status: "completed" },
  session_summary_updates: { mode: "replace" },
  session_work_summary_updates: { mode: "replace" },
  outstanding_items: { status: "pending" },
  outstanding_cleanup_requests: { status: "pending" },
  outstanding_cleanup_proposals: { target_status: "completed", review_status: "pending", kind: "resolution" },
  outstanding_item_events: { to_status: "pending", source: "migration" },
  knowledge_page_versions: { author: "agent" },
  knowledge_feedback: { kind: "manual_confirm" },
  session_diagrams: { kind: "mermaid" },
  agent_review_requests: { status: "completed" },
  agent_review_request_items: { item_kind: "decision" },
};

const emptyTables = (): ProjectDataTables =>
  Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, []])) as unknown as ProjectDataTables;

function validRow(table: ProjectDataTable, id: string): Record<string, string | number | null> {
  const row = Object.fromEntries(projectDataExportTableColumns[table].map((column) => [column, null])) as Record<
    string,
    string | number | null
  >;
  row.id = id;
  for (const column of requiredColumns[table]) {
    row[column] = "value";
  }
  // A stored time is an instant.
  for (const column of Object.keys(TIME_COLUMNS[table] ?? {})) {
    if (row[column] !== null) row[column] = "2026-01-01T00:00:00.000Z";
  }
  for (const column of projectDataExportTableColumns[table]) {
    // A stored calendar is not JSON chosen by the file: it is checked against the request's period and dates.
    if (column.endsWith("_json") && column !== "calendar_json") {
      row[column] = column === "applies_to_json" ? "[]" : "{}";
    }
  }
  Object.assign(row, enumDefaults[table]);
  if (table === "attention_preferences") {
    row.revision = 1;
    row.source_revision = "a".repeat(64);
  }
  if (table === "session_diagrams") row.format_version = 1;
  if (table === "projects") {
    row.root_path = "/original/project";
  }
  if (table === "knowledge_candidate_requests") {
    row.candidate_count = 1;
  }
  if (table === "knowledge_candidates") row.overlaps_json = null;
  if (table === "knowledge_feedback") row.seen_json = null;
  if (table === "session_decisions") {
    row.position = 0;
  }
  if (table === "outstanding_items") {
    row.position = 0;
  }
  if (table === "outstanding_cleanup_requests") row.item_count = 1;
  if (table === "outstanding_cleanup_request_items") row.position = 0;
  if (table === "agent_review_requests") {
    row.item_count = 1;
    row.omitted_count = 0;
  }
  if (table === "agent_review_request_items") {
    row.position = 0;
    row.decision_sequence = 1;
  }
  if (table === "knowledge_audit") row.sequence = 1;
  if (table === "knowledge_pages" || table === "knowledge_page_versions") {
    row.version = 1;
  }
  if (table === "report_summary_replacements") row.id = JSON.stringify([row.replaced_id, row.replaced_by_id]);
  if (table === "sessions") {
    row.changed_files_confirmed = 0;
    row.redaction_count = 0;
  }
  if (table === "report_presentations") {
    row.revision = 1;
    row.state_json = JSON.stringify({ pinned: [], hidden: [], overrides: [] });
  }
  return row;
}

function validBundle(scope: "all" | "project" = "project") {
  const tables = emptyTables();
  for (const table of PROJECT_DATA_TABLES) {
    tables[table].push(validRow(table, table === "projects" ? "project-1" : `${table}-1`));
  }
  return {
    format: "work-intelligence-export",
    formatVersion: 1,
    schemaVersion: 1,
    exportedAt: "2026-09-24T10:00:00.000Z",
    scope: scope === "all" ? { type: "all" as const } : { type: "project" as const, projectId: "project-1" },
    tables,
  };
}

function rowAt(bundle: ReturnType<typeof validBundle>, table: ProjectDataTable) {
  const row = bundle.tables[table][0];
  if (!row) {
    throw new Error(`Expected a fixture row for ${table}.`);
  }
  return row;
}

describe("project data transfer schemas", () => {
  it("validates architecture import references and versions while preserving legacy Mermaid source limits", () => {
    const bundle = validBundle();
    const row = rowAt(bundle, "session_diagrams");
    row.kind = "architecture";
    row.source = JSON.stringify({ version: 1, nodes: [{ id: "api", label: "API" }] });
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    row.source = JSON.stringify({
      version: 1,
      nodes: [{ id: "api", label: "API" }],
      edges: [{ id: "missing", from: "api", to: "unknown" }],
    });
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(false);
    row.kind = "mermaid";
    row.source = "x".repeat(20_001);
    delete row.format_version;
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    row.format_version = 2;
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(false);
  });

  it("accepts exports that predate optional session counters and page review cursors", () => {
    const legacy = validBundle();
    delete rowAt(legacy, "sessions").changed_files_confirmed;
    delete rowAt(legacy, "sessions").redaction_count;
    delete rowAt(legacy, "knowledge_pages").checked_through_session_id;
    delete rowAt(legacy, "outstanding_cleanup_proposals").kind;
    expect(projectDataExportSchema.safeParse(legacy).success).toBe(true);

    const invalidKind = validBundle();
    rowAt(invalidKind, "outstanding_cleanup_proposals").kind = "other";
    expect(projectDataExportSchema.safeParse(invalidKind).success).toBe(false);

    const invalid = validBundle();
    rowAt(invalid, "sessions").changed_files_confirmed = 2;
    expect(projectDataExportSchema.safeParse(invalid).success).toBe(false);

    const invalidRedactionCount = validBundle();
    rowAt(invalidRedactionCount, "sessions").redaction_count = -1;
    expect(projectDataExportSchema.safeParse(invalidRedactionCount).success).toBe(false);

    const missingRequired = validBundle();
    delete rowAt(missingRequired, "sessions").title;
    expect(projectDataExportSchema.safeParse(missingRequired).success).toBe(false);
  });

  it("takes a report synthesis request's zone as an IANA name, and reads a request without one as not recorded", () => {
    const zoned = validBundle();
    rowAt(zoned, "report_synthesis_requests").time_zone = "Asia/Taipei";
    expect(projectDataExportSchema.safeParse(zoned).success).toBe(true);
    const legacy = validBundle();
    delete rowAt(legacy, "report_synthesis_requests").time_zone;
    expect(projectDataExportSchema.safeParse(legacy).success).toBe(true);
    for (const value of ["+08:00", "Mars/Olympus_Mons", 8]) {
      const invalid = validBundle();
      rowAt(invalid, "report_synthesis_requests").time_zone = value;
      expect(projectDataExportSchema.safeParse(invalid).success, String(value)).toBe(false);
    }
  });

  it("accepts a request's stored calendar only for its own period and dates, and only with a zone label", () => {
    const calendared = (calendar: unknown, zone: unknown = "Asia/Taipei") => {
      const bundle = validBundle();
      Object.assign(rowAt(bundle, "report_synthesis_requests"), {
        period: "day",
        range_from: "2026-01-02",
        range_to: "2026-01-02",
        time_zone: zone,
        calendar_json: calendar,
      });
      return projectDataExportSchema.safeParse(bundle).success;
    };
    const instants = reportCalendarInstants("Asia/Taipei", "day", { from: "2026-01-02", to: "2026-01-02" })!;
    const calendar = serializeReportCalendar(instants);
    expect(calendared(calendar)).toBe(true);
    expect(calendared(calendar, null)).toBe(false);
    expect(calendared(serializeReportCalendar([...instants].reverse()))).toBe(false);
    expect(calendared(serializeReportCalendar(instants.slice(1)))).toBe(false);
    expect(calendared(calendar.slice(1))).toBe(false);
    expect(calendared(7)).toBe(false);
  });

  it("accepts a replacement record only with the JSON array of its two ends as its ID", () => {
    for (const id of ['["value", "value"]', "value>value", '["value","other"]', null]) {
      const bundle = validBundle();
      rowAt(bundle, "report_summary_replacements").id = id;
      expect(projectDataExportSchema.safeParse(bundle).success, String(id)).toBe(false);
    }
    const legacy = validBundle();
    rowAt(legacy, "report_summaries").is_current = 0;
    expect(projectDataExportSchema.safeParse(legacy).success).toBe(true);
  });

  it("accepts a stored candidate overlap advisory only in its stored form", () => {
    const withAdvisory = validBundle();
    rowAt(withAdvisory, "knowledge_candidates").overlaps_json = JSON.stringify([
      { relation: "possible_duplicate", type: "knowledge", id: "knowledge-1", status: "active", score: 0.5 },
    ]);
    expect(projectDataExportSchema.safeParse(withAdvisory).success).toBe(true);
    const schema32 = validBundle();
    delete rowAt(schema32, "knowledge_candidates").overlaps_json;
    expect(projectDataExportSchema.safeParse(schema32).success).toBe(true);
    for (const invalid of ["{}", "not json", 3]) {
      const bundle = validBundle();
      rowAt(bundle, "knowledge_candidates").overlaps_json = invalid;
      expect(projectDataExportSchema.safeParse(bundle).success).toBe(false);
    }
  });

  it("validates the all-project and single-project scopes and requests", () => {
    expect(projectDataExportScopeSchema.safeParse({ type: "all" }).success).toBe(true);
    expect(projectDataExportScopeSchema.safeParse({ type: "project", projectId: " project-1 " }).success).toBe(true);
    expect(projectDataExportScopeSchema.safeParse({ type: "project", projectId: " " }).success).toBe(false);
    expect(projectDataExportScopeSchema.safeParse({ type: "all", projectId: "project-1" }).success).toBe(false);

    expect(projectDataExportRequestSchema.safeParse({ scope: "all" }).success).toBe(true);
    expect(projectDataExportRequestSchema.safeParse({ scope: "project", projectId: "project-1" }).success).toBe(true);
    expect(projectDataExportRequestSchema.safeParse({ scope: "project" }).success).toBe(false);
    expect(projectDataExportRequestSchema.safeParse({ scope: "all", projectId: "project-1" }).success).toBe(false);
  });

  it("accepts complete portable exports and rejects missing projects in project scope", () => {
    expect(projectDataExportSchema.safeParse(validBundle()).success).toBe(true);

    const allProjects = { ...validBundle("all"), scope: { type: "all" as const } };
    expect(projectDataExportSchema.safeParse(allProjects).success).toBe(true);

    const missingProject = validBundle();
    missingProject.tables.projects = [];
    expect(projectDataExportSchema.safeParse(missingProject).success).toBe(false);
  });

  it("rejects malformed row columns, values, JSON, paths, identifiers, and enum values", () => {
    const malformed = validBundle();
    const project = rowAt(malformed, "projects");
    project.id = "";
    project.name = null;
    project.root_path = "relative/path";
    project.status = "unknown";
    project.extra_column = "unsupported";
    delete project.updated_at;

    const session = rowAt(malformed, "sessions");
    session.work_summary_json = "not JSON";
    session.title = null;
    session.changed_files_json = 42;
    session.status = "unknown";

    rowAt(malformed, "work_events").type = "unknown";
    rowAt(malformed, "raw_snapshots").kind = "unknown";
    rowAt(malformed, "void_audit").target_type = "unknown";
    rowAt(malformed, "void_audit").action = "unknown";
    rowAt(malformed, "session_verification_updates").source = "unknown";
    rowAt(malformed, "session_links").relation = "unknown";
    rowAt(malformed, "session_links").source = "unknown";
    rowAt(malformed, "knowledge").kind = "unknown";
    rowAt(malformed, "knowledge").status = "unknown";
    rowAt(malformed, "knowledge_audit").action = "unknown";
    rowAt(malformed, "knowledge_candidate_requests").status = "unknown";
    rowAt(malformed, "knowledge_candidates").kind = "unknown";
    rowAt(malformed, "knowledge_candidates").status = "unknown";
    rowAt(malformed, "report_synthesis_requests").scope_type = "unknown";
    rowAt(malformed, "report_synthesis_requests").period = "unknown";
    rowAt(malformed, "report_synthesis_requests").status = "unknown";
    rowAt(malformed, "report_summaries").period = "unknown";
    rowAt(malformed, "metadata_backfill_requests").scope_type = "unknown";
    rowAt(malformed, "metadata_backfill_requests").status = "unknown";
    rowAt(malformed, "session_summary_updates").mode = "unknown";
    rowAt(malformed, "session_work_summary_updates").mode = "unknown";
    rowAt(malformed, "knowledge_candidate_requests").candidate_count = -1;
    rowAt(malformed, "report_summaries").is_current = 2;

    expect(projectDataExportSchema.safeParse(malformed).success).toBe(false);
  });

  it("rejects non-string optional values and duplicate or non-string identifiers", () => {
    const invalidValues = validBundle();
    rowAt(invalidValues, "evidence").summary = 42;
    rowAt(invalidValues, "projects").id = 42;
    expect(projectDataExportSchema.safeParse(invalidValues).success).toBe(false);

    const duplicateIds = validBundle();
    duplicateIds.tables.projects.push({ ...rowAt(duplicateIds, "projects") });
    expect(projectDataExportSchema.safeParse(duplicateIds).success).toBe(false);
  });

  it("validates absolute path remaps and rejects equal, relative, or duplicate prefixes", () => {
    expect(projectPathRemapSchema.safeParse({ from: "C:\\old", to: "D:\\new" }).success).toBe(true);
    expect(projectPathRemapSchema.safeParse({ from: "C:\\same", to: "C:\\same" }).success).toBe(false);
    expect(projectPathRemapSchema.safeParse({ from: "relative", to: "/absolute" }).success).toBe(false);

    const bundle = validBundle("all");
    const baseInput = { bundle };
    expect(projectDataImportInputSchema.safeParse(baseInput).success).toBe(true);
    expect(
      projectDataImportInputSchema.safeParse({
        bundle,
        remap: [
          { from: "C:\\Users\\work", to: "D:\\Work" },
          { from: "c:/users/work/", to: "E:/Other" },
        ],
      }).success,
    ).toBe(false);
  });
  it("rejects malformed display intent revisions and snooze states in portable data", () => {
    const bundle = validBundle();
    const row = rowAt(bundle, "attention_preferences");
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    row.revision = 0;
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(false);
    row.revision = 1;
    row.source_revision = "unverified";
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(false);
    row.source_revision = "a".repeat(64);
    row.state = "snoozed";
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(false);
    row.snoozed_until = "2026-10-17T00:00:00.000Z";
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    row.state = "visible";
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(false);
  });
});

describe("the depth refusal names a caller's column at most 64 units long", () => {
  it("gives the same message for a 65-unit and a 100,000-unit column name", () => {
    const messageFor = (length: number) => {
      const bundle = validBundle();
      const column = `${"c".repeat(length - "_json".length)}_json`;
      rowAt(bundle, "work_events")[column] = "[".repeat(MAX_STORED_JSON_DEPTH + 1);
      const messages = projectDataExportSchema.safeParse(bundle).error?.issues.map((issue) => issue.message) ?? [];
      expect(messages).toHaveLength(1);
      return messages[0] ?? "";
    };
    const long = messageFor(100_000);
    expect(long).toContain(`work_events.${"c".repeat(64)}…`);
    expect(long).not.toContain("c".repeat(65));
    expect(long.length).toBe(messageFor(65).length);
  });
});

describe("jsonTextExceedsDepth", () => {
  it("counts arrays and objects but ignores brackets inside strings, including escaped quotes", () => {
    expect(jsonTextExceedsDepth(`${"[".repeat(MAX_STORED_JSON_DEPTH)}1${"]".repeat(MAX_STORED_JSON_DEPTH)}`)).toBe(
      false,
    );
    expect(jsonTextExceedsDepth(`${"[".repeat(MAX_STORED_JSON_DEPTH + 1)}`)).toBe(true);
    expect(jsonTextExceedsDepth(`{"a":{"b":[{"c":[]}]}}`, 5)).toBe(false);
    expect(jsonTextExceedsDepth(`{"a":{"b":[{"c":[]}]}}`, 4)).toBe(true);
    expect(jsonTextExceedsDepth(`["x\\"${"[".repeat(500)}"]`)).toBe(false);
  });

  it("scans 5,000,000 characters in one pass", () => {
    const started = performance.now();
    expect(jsonTextExceedsDepth(`${"[".repeat(2_500_000)}${"]".repeat(2_500_000)}`)).toBe(true);
    expect(jsonTextExceedsDepth(`["${"[".repeat(2_000_000)}"]`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
