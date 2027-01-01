import { rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { capture, expectBoundedPlan } from "../helpers/query-plan.js";
import {
  AGENT_READ_AUDIT_MAX_IDS,
  AGENT_READ_AUDIT_MAX_ROWS,
  WorkIntelligenceStore,
  extractAgentReadRecords,
} from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function createFixture() {
  const root = makeTemporaryDirectory("work-intelligence-read-audit-");
  tempDirs.push(root);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Audit Fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "audit-session-1",
    title: "Synthetic audit lantern session",
    summary: "Synthetic lantern summary for read audit coverage.",
    changedFiles: ["src/lantern.ts"],
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a finalized synthetic session");
  return { store, root, project, sessionId: finalized.session.id };
}

function rows(store: WorkIntelligenceStore, sql: string): Array<Record<string, unknown>> {
  return (store as unknown as { db: { prepare(sql: string): { all(): Array<Record<string, unknown>> } } }).db
    .prepare(sql)
    .all();
}

describe("agent read audit", () => {
  it("extracts ids from a context result, recall hits, and a session detail", () => {
    const { store, root, sessionId } = createFixture();
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "audit-knowledge-1",
        kind: "gotcha",
        title: "Synthetic lantern gotcha",
        body: "Synthetic lantern body text.",
        sessionId,
      },
      "agent",
    );
    const context = extractAgentReadRecords(store.getContext(root, { task: "lantern" }));
    expect(context.sessionIds).toContain(sessionId);
    expect(context.projectId).toBeDefined();

    const recall = extractAgentReadRecords(store.recall({ projectRoot: root, q: "lantern" }));
    expect(recall.sessionIds).toContain(sessionId);
    expect(recall.knowledgeIds.length).toBeGreaterThan(0);

    const detail = extractAgentReadRecords(store.getSessionDetailForAgent({ sessionId, includeRawSnapshots: false }));
    expect(detail.sessionIds).toEqual([sessionId]);
    expect(detail.projectId).toBeDefined();

    expect(extractAgentReadRecords({ outcome: "skipped", projectStatus: "paused" })).toEqual({
      projectId: undefined,
      sessionIds: [],
      knowledgeIds: [],
    });
  });

  it("stores ids and counts only, caps each list at 50, and reports omitted counts", () => {
    const { store, project } = createFixture();
    const hits = Array.from({ length: 53 }, (_, index) => ({
      type: "session",
      id: `synthetic-session-${index}`,
      projectId: project.id,
      title: "SECRET-TITLE",
      excerpt: "SECRET-EXCERPT",
    }));
    store.recordAgentRead({
      tool: "work_recall",
      agentClient: "fiction-agent",
      result: { outcome: "recall", hits },
      now: "2026-01-01T00:00:00.000Z",
    });
    const [row] = rows(store, "SELECT * FROM agent_read_audit");
    expect(Object.keys(row!).sort()).toEqual(
      [
        "agent_client",
        "connection_id",
        "created_at",
        "duration_ms",
        "error_code",
        "id",
        "knowledge_ids_json",
        "omitted_knowledge_count",
        "omitted_session_count",
        "outcome",
        "project_id",
        "response_chars",
        "returned_count",
        "session_ids_json",
        "tool",
      ].sort(),
    );
    expect(JSON.stringify(row)).not.toContain("SECRET");
    expect(JSON.parse(String(row!.session_ids_json))).toHaveLength(AGENT_READ_AUDIT_MAX_IDS);
    expect(row).toMatchObject({
      returned_count: 53,
      omitted_session_count: 3,
      outcome: "recall",
      project_id: project.id,
      agent_client: "fiction-agent",
    });
    expect(rows(store, "SELECT COUNT(*) AS n FROM agent_read_audit_records")[0]).toEqual({ n: 50 });
  });

  it("records skipped results with the tool and outcome only", () => {
    const { store, project } = createFixture();
    store.recordAgentRead({
      tool: "work_get_context",
      result: { outcome: "skipped", projectId: project.id, projectRoot: "/never/stored", reason: "never stored" },
      projectId: project.id,
    });
    const [row] = rows(store, "SELECT * FROM agent_read_audit");
    expect(row).toMatchObject({ tool: "work_get_context", outcome: "skipped", project_id: null, returned_count: 0 });
    expect(JSON.stringify(row)).not.toContain("never");
  });

  it("records duration and a failure code without ids, results, or messages", () => {
    const { store, project } = createFixture();
    store.recordAgentRead({
      tool: "work_recall",
      result: { outcome: "recall", hits: [] },
      durationMs: 12.6,
      now: "2026-02-01T00:00:00.000Z",
    });
    store.recordAgentRead({
      tool: "work_get_context",
      projectId: project.id,
      errorCode: "database_busy",
      durationMs: -4,
      now: "2026-02-02T00:00:00.000Z",
    });
    store.recordAgentRead({
      tool: "work_search",
      result: { outcome: "search", hits: [{ type: "session", id: "never-extracted", projectId: project.id }] },
      errorCode: "Secret message: /never/stored",
      durationMs: Number.NaN,
      now: "2026-02-03T00:00:00.000Z",
    });
    expect(
      rows(store, "SELECT tool, outcome, project_id, returned_count, duration_ms, error_code FROM agent_read_audit"),
    ).toEqual([
      {
        tool: "work_recall",
        outcome: "recall",
        project_id: null,
        returned_count: 0,
        duration_ms: 13,
        error_code: null,
      },
      {
        tool: "work_get_context",
        outcome: "error",
        project_id: project.id,
        returned_count: 0,
        duration_ms: 0,
        error_code: "database_busy",
      },
      {
        tool: "work_search",
        outcome: "error",
        project_id: null,
        returned_count: 0,
        duration_ms: null,
        error_code: "internal_error",
      },
    ]);
    expect(rows(store, "SELECT COUNT(*) AS n FROM agent_read_audit_records")[0]).toEqual({ n: 0 });
    expect(JSON.stringify(rows(store, "SELECT * FROM agent_read_audit"))).not.toContain("never");
    const [latest, failed, recall] = store.listAgentReads({}).items;
    expect(latest).toMatchObject({ errorCode: "internal_error" });
    expect(latest).not.toHaveProperty("durationMs");
    expect(failed).toMatchObject({ durationMs: 0, errorCode: "database_busy", projectName: "Audit Fixture" });
    expect(recall).toMatchObject({ durationMs: 13 });
    expect(recall).not.toHaveProperty("errorCode");
  });

  it("records a not_found cause code without counting it as a failed read", () => {
    const { store, root, project } = createFixture();
    const missed = store.getKnowledgePageContext({ projectRoot: root, slug: "architectur" });
    store.recordAgentRead({
      tool: "work_get_knowledge_page_context",
      result: missed,
      projectId: project.id,
      now: "2026-03-01T00:00:00.000Z",
    });
    store.recordAgentRead({
      tool: "work_get_knowledge_page_context",
      result: { outcome: "not_found", slug: "x", reasonCode: "Free text: /never/stored" },
      now: "2026-03-02T00:00:00.000Z",
    });
    expect(rows(store, "SELECT outcome, error_code FROM agent_read_audit ORDER BY created_at")).toEqual([
      { outcome: "not_found", error_code: "slug_near_match" },
      { outcome: "not_found", error_code: null },
    ]);
    expect(store.listAgentReads({}).items).toContainEqual(
      expect.objectContaining({ outcome: "not_found", errorCode: "slug_near_match" }),
    );
    expect(store.summarizeAgentReads().tools).toEqual([
      expect.objectContaining({
        tool: "work_get_knowledge_page_context",
        count: 2,
        errorCount: 0,
        errorCodes: { slug_near_match: 1 },
      }),
    ]);
  });

  it("records how a Knowledge search was answered as its outcome, never as a failure", () => {
    const { store } = createFixture();
    const answers = [
      { outcome: "knowledge", match: "strict", items: [] },
      { outcome: "knowledge", match: "relaxed", items: [] },
      { outcome: "knowledge", match: "none", items: [] },
      { outcome: "knowledge", items: [] },
      { outcome: "knowledge", match: "Free text", items: [] },
    ];
    answers.forEach((result, index) =>
      store.recordAgentRead({ tool: "work_search_knowledge", result, now: `2026-03-0${index + 1}T00:00:00.000Z` }),
    );
    expect(rows(store, "SELECT outcome, error_code FROM agent_read_audit ORDER BY created_at")).toEqual([
      { outcome: "knowledge_strict", error_code: null },
      { outcome: "knowledge_relaxed", error_code: null },
      { outcome: "knowledge_none", error_code: null },
      { outcome: "knowledge", error_code: null },
      { outcome: "knowledge", error_code: null },
    ]);
    expect(store.summarizeAgentReads().tools).toEqual([
      expect.objectContaining({ tool: "work_search_knowledge", count: 5, errorCount: 0 }),
    ]);
  });

  it("extracts records of a project-scoped response whose items omit projectId", () => {
    const scoped = {
      outcome: "knowledge",
      project: { id: "project-orchard", name: "Orchard", rootPath: "/orchard" },
      items: [{ id: "knowledge-graft", kind: "pattern", title: "Graft in spring", body: "Seal with wax." }],
      relaxedMatches: [{ id: "knowledge-prune", kind: "gotcha", title: "Prune late", body: "After harvest." }],
    };
    expect(extractAgentReadRecords(scoped)).toEqual({
      projectId: "project-orchard",
      sessionIds: [],
      knowledgeIds: ["knowledge-graft", "knowledge-prune"],
    });
    expect(extractAgentReadRecords({ ...scoped, project: undefined }).knowledgeIds).toEqual([]);
  });

  it("summarizes per-tool counts, failures, and nearest-rank percentiles, slowest p95 first", () => {
    const { store, project } = createFixture();
    const record = (tool: string, extra: { durationMs?: number; errorCode?: string; agentClient?: string } = {}) =>
      store.recordAgentRead({ tool, result: { outcome: "recall", hits: [] }, projectId: project.id, ...extra });
    expect(store.summarizeAgentReads()).toEqual({ tools: [] });
    for (let duration = 1; duration <= 20; duration += 1) record("work_recall", { durationMs: duration });
    record("work_recall", { errorCode: "database_busy", durationMs: 100 });
    record("work_get_context", { durationMs: 50, agentClient: "agent-b" });
    record("work_get_context", { durationMs: 70, agentClient: "agent-b" });
    record("work_get_context", { errorCode: "invalid_input" });
    record("work_search");
    record("work_search");

    const { tools } = store.summarizeAgentReads();
    expect(tools.map((tool) => tool.tool)).toEqual(["work_get_context", "work_recall", "work_search"]);
    expect(tools[1]).toEqual({
      tool: "work_recall",
      count: 21,
      errorCount: 1,
      timedCount: 21,
      p50Ms: 11,
      p95Ms: 20,
      maxMs: 100,
      responseChars: { count: 0, p50: null, p95: null, total: 0 },
      errorCodes: { database_busy: 1 },
    });
    expect(tools[0]).toMatchObject({ count: 3, timedCount: 2, p50Ms: 50, p95Ms: 70, maxMs: 70, errorCount: 1 });
    expect(tools[0]?.errorCodes).toEqual({ invalid_input: 1 });
    expect(tools[2]).toEqual({
      tool: "work_search",
      count: 2,
      errorCount: 0,
      timedCount: 0,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
      responseChars: { count: 0, p50: null, p95: null, total: 0 },
      errorCodes: {},
    });

    expect(store.summarizeAgentReads({ agentClient: "agent-b" }).tools).toEqual([
      expect.objectContaining({ tool: "work_get_context", count: 2, p50Ms: 50, maxMs: 70 }),
    ]);
    expect(store.summarizeAgentReads({ projectId: "other" }).tools).toEqual([]);
    store.updateProject(project.id, { status: "paused" });
    expect(store.summarizeAgentReads().tools).toEqual([]);
  });

  it("changes only the audit revision when recording timed and failed reads", () => {
    const { store } = createFixture();
    const before = store.getChangeToken();
    store.recordAgentRead({ tool: "work_recall", errorCode: "internal_error", durationMs: 5 });
    const after = store.getChangeToken();
    expect(after.dataRevision).toBe(before.dataRevision);
    expect(after.auditRevision).toBe(before.auditRevision + 1);
  });

  it("never throws when the audit table is unusable", () => {
    const { store } = createFixture();
    (store as unknown as { db: { exec(sql: string): void } }).db.exec("DROP TABLE agent_read_audit_records");
    expect(() => store.recordAgentRead({ tool: "work_recall", result: { outcome: "recall", hits: [] } })).not.toThrow();
  });

  it("drops the audit row instead of waiting when another connection holds the write lock", () => {
    const root = makeTemporaryDirectory("work-intelligence-read-audit-lock-");
    tempDirs.push(root);
    const databasePath = join(root, "audit.sqlite");
    const store = builtBeforeReads(new WorkIntelligenceStore(databasePath));
    stores.push(store);
    const holder = new DatabaseSync(databasePath);
    holder.exec("BEGIN IMMEDIATE");
    try {
      const startedAt = performance.now();
      store.recordAgentRead({ tool: "work_recall", result: { outcome: "recall", hits: [] } });
      expect(performance.now() - startedAt).toBeLessThan(1_000);
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    expect(rows(store, "SELECT id FROM agent_read_audit")).toEqual([]);
    expect(rows(store, "PRAGMA busy_timeout")).toEqual([{ timeout: 5000 }]);

    store.recordAgentRead({ tool: "work_recall", result: { outcome: "recall", hits: [] } });
    expect(rows(store, "SELECT tool FROM agent_read_audit")).toEqual([{ tool: "work_recall" }]);
  });

  it("lists recent reads of tracked projects, filters by agent, and answers forRecord newest first", () => {
    const { store, project, sessionId } = createFixture();
    const hit = { type: "session", id: sessionId, projectId: project.id };
    store.recordAgentRead({
      tool: "work_recall",
      agentClient: "agent-a",
      result: { outcome: "recall", hits: [hit] },
      now: "2026-02-01T00:00:00.000Z",
    });
    store.recordAgentRead({
      tool: "work_get_session",
      agentClient: "agent-b",
      result: {
        outcome: "session_detail",
        session: { id: sessionId, projectId: project.id, completedAt: "x", summary: "" },
      },
      now: "2026-02-02T00:00:00.000Z",
    });
    const all = store.listAgentReads({});
    expect(all.items.map((item) => item.tool)).toEqual(["work_get_session", "work_recall"]);
    expect(all.items[0]).toMatchObject({ projectName: "Audit Fixture", sessionIds: [sessionId], returnedCount: 1 });
    expect(store.listAgentReads({ agentClient: "agent-a" }).items).toHaveLength(1);
    expect(store.listAgentReads({ projectId: "other" }).items).toHaveLength(0);

    const references = store.getAgentReadsForRecord("session", sessionId);
    expect(references.total).toBe(2);
    expect(references.items.map((item) => item.agentClient)).toEqual(["agent-b", "agent-a"]);
    expect(store.getAgentReadsForRecord("knowledge", sessionId).total).toBe(0);

    store.updateProject(project.id, { status: "paused" });
    expect(store.listAgentReads({}).items).toHaveLength(0);
  });

  it("counts the reads of tracked projects and of none, one range of an index each", () => {
    const { store, project } = createFixture();
    const other = store.addProject("Audit Paused", makeTemporaryDirectory("wi-audit-paused-"));
    tempDirs.push(other.rootPath);
    const now = "2026-02-01T00:00:00.000Z";
    const add = (agentClient: string, projectId?: string) =>
      store.recordAgentRead({ tool: "work_recall", agentClient, projectId, result: { outcome: "recall" }, now });
    for (const agent of ["agent-a", "agent-a", "agent-b"]) add(agent, project.id);
    for (const agent of ["agent-a", "agent-b"]) add(agent);
    add("agent-a", "no-such-project");
    for (let index = 0; index < 20; index += 1) add("agent-a", other.id);
    const totals = () =>
      [{}, { projectId: project.id }, { projectId: other.id }].flatMap((scope) =>
        [{}, { agentClient: "agent-a" }, { agentClient: "agent-c" }].map(
          (agent) => store.listAgentReads({ ...scope, ...agent }).pageInfo.total,
        ),
      );
    expect(totals()).toEqual([5, 3, 0, 3, 2, 0, 0, 0, 0]);

    const { db } = store as unknown as { db: DatabaseSync };
    const counts = capture(db, /^SELECT COUNT\(\*\) AS count\s+FROM agent_read_audit a/, totals);
    expect(counts).toHaveLength(9);
    for (const call of counts) {
      const named = call.sql.includes("a.agent_client");
      expectBoundedPlan(db, call, {
        index: named ? /^idx_agent_read_audit_client_project$/ : /^idx_agent_read_audit_project$/,
        columns: named ? ["agent_client", "project_id"] : ["project_id"],
      });
    }
  });

  it("prunes by age and by row count", () => {
    const { store } = createFixture();
    const service = (store as unknown as { agentReadAudit: { prune(now: string): void } }).agentReadAudit;
    const now = "2026-06-30T00:00:00.000Z";
    store.recordAgentRead({
      tool: "old_read",
      result: { outcome: "recall", hits: [] },
      now: "2026-05-01T00:00:00.000Z",
    });
    store.recordAgentRead({
      tool: "new_read",
      result: { outcome: "recall", hits: [] },
      now: "2026-06-29T00:00:00.000Z",
    });
    service.prune(now);
    expect(rows(store, "SELECT tool FROM agent_read_audit")).toEqual([{ tool: "new_read" }]);

    const db = (store as unknown as { db: { exec(sql: string): void } }).db;
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${AGENT_READ_AUDIT_MAX_ROWS + 20})
      INSERT INTO agent_read_audit (id, created_at, tool, outcome)
      SELECT 'bulk-' || i, '2026-06-2' || (i % 10) || 'T00:00:00.000Z', 'bulk', 'ok' FROM n`);
    service.prune(now);
    expect(rows(store, "SELECT COUNT(*) AS n FROM agent_read_audit")[0]).toEqual({ n: AGENT_READ_AUDIT_MAX_ROWS });
  });

  it("stores responseChars only as a non-negative integer and lists it per read", () => {
    const { store } = createFixture();
    for (const responseChars of [1234, 0, -1, 1.5, Number.NaN, Infinity, null, undefined]) {
      store.recordAgentRead({ tool: "work_recall", responseChars });
    }
    expect(rows(store, "SELECT response_chars FROM agent_read_audit ORDER BY rowid")).toEqual([
      { response_chars: 1234 },
      { response_chars: 0 },
      { response_chars: null },
      { response_chars: null },
      { response_chars: null },
      { response_chars: null },
      { response_chars: null },
      { response_chars: null },
    ]);
    const items = store.listAgentReads().items;
    expect(items.filter((item) => item.responseChars !== undefined).map((item) => item.responseChars)).toEqual([
      0, 1234,
    ]);
  });

  it("summarizes response size per tool from non-null rows only, in one grouping pass", () => {
    const { store } = createFixture();
    // 1..20 characters x 100 for work_recall, plus two unknown rows that must not count as 0.
    for (let size = 1; size <= 20; size += 1) store.recordAgentRead({ tool: "work_recall", responseChars: size * 100 });
    store.recordAgentRead({ tool: "work_recall" });
    store.recordAgentRead({ tool: "work_recall", durationMs: 5 });
    store.recordAgentRead({ tool: "work_search", responseChars: 700 });
    store.recordAgentRead({ tool: "work_get_context" });

    const { tools } = store.summarizeAgentReads();
    const byTool = new Map(tools.map((tool) => [tool.tool, tool]));
    expect(byTool.get("work_recall")).toMatchObject({ count: 22 });
    expect(byTool.get("work_recall")?.responseChars).toEqual({
      count: 20,
      p50: 1000,
      p95: 1900,
      total: 21_000,
    });
    expect(byTool.get("work_search")?.responseChars).toEqual({ count: 1, p50: 700, p95: 700, total: 700 });
    expect(byTool.get("work_get_context")?.responseChars).toEqual({ count: 0, p50: null, p95: null, total: 0 });
  });

  it("prunes rows with a response size like any other row", () => {
    const { store } = createFixture();
    const service = (store as unknown as { agentReadAudit: { prune(now: string): void } }).agentReadAudit;
    store.recordAgentRead({ tool: "old_read", responseChars: 10, now: "2026-05-01T00:00:00.000Z" });
    store.recordAgentRead({ tool: "new_read", responseChars: 20, now: "2026-06-29T00:00:00.000Z" });
    service.prune("2026-06-30T00:00:00.000Z");
    expect(rows(store, "SELECT tool, response_chars FROM agent_read_audit")).toEqual([
      { tool: "new_read", response_chars: 20 },
    ]);
  });
});
