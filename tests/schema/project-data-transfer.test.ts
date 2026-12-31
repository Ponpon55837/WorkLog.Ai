import { describe, expect, it, vi } from "vitest";
import {
  TIME_COLUMNS,
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_TABLES_NOT_CARRIED,
  type ProjectDataCarriedTable,
  MAX_EXPORT_PROJECTS,
} from "../../packages/core/src/index.js";
import {
  checkProjectDataBundleSummary,
  createProjectDataRowChecker,
  projectDataExportRequestSchema,
  projectDataExportSchema,
  projectDataExportTableColumns,
  jsonTextExceedsDepth,
  MAX_STORED_JSON_DEPTH,
  projectDataImportInputSchema,
  projectDataImportOptionsSchema,
  ProjectDataTimeFindings,
  projectDataValueTooLong,
  projectPathRemapSchema,
} from "../../packages/schema/src/index.js";
import { doublingGrowth } from "../helpers/timing.js";

type ProjectDataTables = Record<ProjectDataCarriedTable, Array<Record<string, string | number | null>>>;

const requiredColumns: Record<ProjectDataCarriedTable, readonly string[]> = {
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
  knowledge_page_update_requests: ["page_id", "project_id", "requested_at"],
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

const enumDefaults: Partial<Record<ProjectDataCarriedTable, Record<string, string>>> = {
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
  Object.fromEntries(PROJECT_DATA_CARRIED_TABLES.map((table) => [table, []])) as unknown as ProjectDataTables;

function validRow(table: ProjectDataCarriedTable, id: string): Record<string, string | number | null> {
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
    if (column.endsWith("_json")) {
      row[column] = column === "applies_to_json" ? "[]" : "{}";
    }
  }
  Object.assign(row, enumDefaults[table]);
  if (table === "session_diagrams") row.format_version = 1;
  if ("vv" in row) row.vv = '{"AbCdEfGhIjk":1}';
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
  if (table === "outstanding_cleanup_proposals") row.evidence_count = 1;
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
  if (table === "sessions") {
    row.changed_files_confirmed = 0;
    row.redaction_count = 0;
  }
  return row;
}

function validBundle() {
  const tables = emptyTables();
  for (const table of PROJECT_DATA_CARRIED_TABLES) {
    tables[table].push(validRow(table, table === "projects" ? "project-1" : `${table}-1`));
  }
  return {
    format: "work-intelligence-export",
    formatVersion: 1,
    schemaVersion: 1,
    exportedAt: "2026-09-24T10:00:00.000Z",
    scope: { projectIds: ["project-1"] },
    tables,
  };
}

function rowAt(bundle: ReturnType<typeof validBundle>, table: ProjectDataCarriedTable) {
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

  it("takes any row of a kind it leaves out, and a file without that kind", () => {
    const bundle = validBundle();
    const tables: Record<string, unknown[]> = bundle.tables;
    for (const table of PROJECT_DATA_TABLES_NOT_CARRIED) tables[table] = [{ id: "same" }, { id: "same" }, { other: 5 }];
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    const parsed = projectDataExportSchema.parse(validBundle());
    for (const table of PROJECT_DATA_TABLES_NOT_CARRIED) expect(parsed.tables[table]).toEqual([]);
    tables[PROJECT_DATA_TABLES_NOT_CARRIED[0]] = ["not a row"];
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(false);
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

  it("takes a list of projects as a request, and refuses an empty one", () => {
    const request = (body: unknown) => projectDataExportRequestSchema.safeParse(body).success;
    expect(request({ projectIds: ["project-1"] })).toBe(true);
    expect(request({ projectIds: [" project-1 ", "project-2"] })).toBe(true);
    expect(request({ projectIds: Array.from({ length: MAX_EXPORT_PROJECTS }, (_, index) => `p-${index}`) })).toBe(true);

    for (const refused of [
      {},
      { projectIds: [] },
      { projectIds: [" "] },
      { projectIds: ["x".repeat(201)] },
      { projectIds: Array.from({ length: MAX_EXPORT_PROJECTS + 1 }, (_, index) => `p-${index}`) },
      { projectIds: ["project-1"], scope: "all" },
      { scope: "all" },
      { scope: "project", projectId: "project-1" },
    ])
      expect(request(refused)).toBe(false);
  });

  it("reads the header of 1.7.x and the list of projects, and holds each to the projects in the file", () => {
    const read = (scope: unknown, change?: (bundle: ReturnType<typeof validBundle>) => void) => {
      const bundle = validBundle();
      change?.(bundle);
      const parsed = projectDataExportSchema.safeParse({ ...bundle, scope });
      return parsed.success ? "read" : parsed.error.issues.map((issue) => issue.message).join(" ");
    };
    const addProject = (bundle: ReturnType<typeof validBundle>) =>
      void bundle.tables.projects.push(validRow("projects", "project-2"));
    const noProject = (bundle: ReturnType<typeof validBundle>) => void (bundle.tables.projects = []);

    expect(read({ projectIds: ["project-1"] })).toBe("read");
    expect(read({ projectIds: ["project-2", "project-1"] }, addProject)).toBe("read");
    expect(read({ type: "project", projectId: "project-1" })).toBe("read");
    expect(read({ type: "all" })).toBe("read");
    expect(read({ type: "all" }, addProject)).toBe("read");

    expect(read({ projectIds: ["project-1", "gone-1", "gone-2"] })).toBe("檔頭列出的專案不在檔案內：gone-1、gone-2。");
    expect(read({ projectIds: ["project-1"] }, addProject)).toBe("檔案內的專案沒有列在檔頭：project-2。");
    expect(read({ type: "project", projectId: "project-1" }, noProject)).toBe("檔頭列出的專案不在檔案內：project-1。");
    expect(read({ type: "project", projectId: "project-1" }, addProject)).toBe("檔案內的專案沒有列在檔頭：project-2。");
    for (const scope of [
      { projectIds: [] },
      { type: "all", projectId: "project-1" },
      { type: "project", projectId: " " },
    ])
      expect(read(scope)).not.toBe("read");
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
    rowAt(malformed, "session_summary_updates").mode = "unknown";
    rowAt(malformed, "session_work_summary_updates").mode = "unknown";
    rowAt(malformed, "knowledge_candidate_requests").candidate_count = -1;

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

    const bundle = validBundle();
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
});

describe("the answers sent with an import", () => {
  const rule = { projectId: "project-a", table: "sessions", take: "newer" };
  const pick = { table: "sessions", id: "session-a", side: "file" };
  const issues = (choices: { rules?: unknown[]; picks?: unknown[] }) =>
    (
      projectDataImportOptionsSchema.safeParse({
        choices: { digest: "a".repeat(64), rules: [], picks: [], ...choices },
      }).error?.issues ?? []
    ).map(({ path, message }) => ({ path, message }));

  it.each([
    { name: "none", rules: [], picks: [] },
    { name: "one of each", rules: [rule], picks: [pick] },
    { name: "one project, two kinds", rules: [rule, { ...rule, table: "knowledge" }] },
    { name: "one kind, two projects", rules: [rule, { ...rule, projectId: "project-b" }] },
    { name: "one id in two kinds", picks: [pick, { ...pick, table: "knowledge" }] },
  ])("takes $name", ({ rules, picks }) => {
    expect(issues({ ...(rules && { rules }), ...(picks && { picks }) })).toEqual([]);
  });

  it("refuses a second answer for one row or one kind of a project, and names its place, even when both say the same", () => {
    const twice = (field: "rules" | "picks", index: number) => ({
      path: ["choices", field, index],
      message: `Each entry of ${field} can be given only once.`,
    });
    expect(issues({ rules: [rule, { ...rule, take: "local" }] })).toEqual([twice("rules", 1)]);
    expect(issues({ picks: [pick, { ...pick, id: "session-b" }, pick] })).toEqual([twice("picks", 2)]);
  });
});

describe("a refused file is explained in both languages", () => {
  const explain = (table: ProjectDataCarriedTable, column: string, value: string | number | null) => {
    const row = { ...rowAt(validBundle(), table), [column]: value };
    const said: Array<[string, string | undefined]> = [];
    createProjectDataRowChecker(table, new ProjectDataTimeFindings())(row, 0, (issue) =>
      said.push([issue.message, issue.english]),
    );
    return said;
  };
  const deep = "[".repeat(MAX_STORED_JSON_DEPTH + 1);

  it.each<[ProjectDataCarriedTable, string, string | number | null, string, string]>([
    [
      "work_events",
      "details_json",
      deep,
      `tables.work_events[0].details_json 的巢狀層數不可超過 ${MAX_STORED_JSON_DEPTH} 層。`,
      `tables.work_events[0].details_json cannot be nested more than ${MAX_STORED_JSON_DEPTH} levels deep.`,
    ],
    [
      "knowledge_feedback",
      "seen_json",
      "[1]",
      "tables.knowledge_feedback[0].seen_json 必須是 Session ID 的 JSON 陣列。",
      "tables.knowledge_feedback[0].seen_json must be a JSON array of Session IDs.",
    ],
    [
      "knowledge_candidates",
      "overlaps_json",
      "{}",
      "tables.knowledge_candidates[0].overlaps_json 不是有效的重複提示。",
      "tables.knowledge_candidates[0].overlaps_json is not a valid list of possible duplicates.",
    ],
    [
      "knowledge",
      "vv",
      "x",
      "tables.knowledge[0].vv 不是有效的版本。",
      "tables.knowledge[0].vv is not a valid version.",
    ],
    [
      "session_decisions",
      "position",
      -1,
      "session_decisions.position 必須是有效的整數。",
      "session_decisions.position must be a valid whole number.",
    ],
    [
      "sessions",
      "title",
      null,
      "tables.sessions[0].title 必須是文字或允許的空值。",
      "tables.sessions[0].title must be text, or empty where that is allowed.",
    ],
    [
      "sessions",
      "work_summary_json",
      "not JSON",
      "tables.sessions[0].work_summary_json 必須包含有效的 JSON。",
      "tables.sessions[0].work_summary_json must contain valid JSON.",
    ],
    [
      "projects",
      "root_path",
      "relative/path",
      "專案根路徑必須是絕對路徑。",
      "The project root path must be an absolute path.",
    ],
  ])("%s.%s", (table, column, value, message, english) => {
    expect(explain(table, column, value)).toEqual([[message, english]]);
  });

  it("takes a list of Session ids, no list, and refuses one that cannot be read", () => {
    for (const taken of ['["session-1"]', "[]", null])
      expect(explain("knowledge_feedback", "seen_json", taken)).toEqual([]);
    for (const refused of ["not JSON", 3]) {
      expect(explain("knowledge_feedback", "seen_json", refused)[0]?.[1]).toContain(
        "must be a JSON array of Session IDs",
      );
    }
  });

  it("names a value over the size limit from a path in the file, a path in a row, and a long column", () => {
    const tail = {
      zh: " 超過每個值 2,000,000 字元的大小上限。",
      en: " exceeds the limit of 2,000,000 characters for one value.",
    };
    for (const [path, name] of [
      [["tables", "sessions", 4, "summary"], "tables.sessions[4].summary"],
      [["summary"], "summary"],
      [["tables", "sessions", 0, "c".repeat(100_000)], `tables.sessions[0].${"c".repeat(64)}…`],
    ] as const) {
      expect(projectDataValueTooLong(path)).toEqual({ message: name + tail.zh, english: name + tail.en });
    }
  });

  it("names the projects a header and its file do not share", () => {
    const words = (projectIds: string[]) => {
      const said: Array<string | undefined> = [];
      checkProjectDataBundleSummary(
        { totalRows: 1, scope: { projectIds }, projectIds: new Set(["project-1"]) },
        (issue) => said.push(issue.english),
      );
      return said;
    };
    expect(words(["project-1"])).toEqual([]);
    expect(words(["gone-1"])).toEqual([
      "The file does not hold these projects its header lists: gone-1.",
      "The file's header does not list these projects the file holds: project-1.",
    ]);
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
    expect(long).toContain(`tables.work_events[0].${"c".repeat(64)}…`);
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

  it.each([
    ["brackets inside a string", (length: number) => `["${"[".repeat(length)}"]`],
    ["many shallow arrays", (length: number) => `[${"[],".repeat(length / 3)}[]]`],
    ["many strings", (length: number) => `[${'"",'.repeat(length / 3)}""]`],
  ])("scans %s in time that grows with the text, not faster", (_, textOf) => {
    const scan = (length: number) => {
      const text = textOf(length);
      return () => expect(jsonTextExceedsDepth(text)).toBe(false);
    };
    const { smallMs, largeMs } = doublingGrowth({
      small: scan(30_000),
      large: scan(60_000),
      floorMs: 5,
      withinLimit: (small, large) => large < 3 * small,
    });
    expect(largeMs).toBeLessThan(3 * smallMs);
  });

  it("stops at the first bracket too deep, however long the text is", () => {
    const text = "[".repeat(50_000);
    const spy = vi.spyOn(String.prototype, "charCodeAt");
    const exceeds = jsonTextExceedsDepth(text);
    const reads = spy.mock.calls.length;
    spy.mockRestore();
    expect(exceeds).toBe(true);
    expect(reads).toBe(MAX_STORED_JSON_DEPTH + 1);
  });
});
