import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "../../../apps/web/src/api/client.js";

/** The Web sends the browser zone with calendar dates. */
const viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

type RecordedRequest = { url: URL; method: string; body: unknown };

function recordRequests() {
  const calls: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: new URL(String(input)),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return new Response(JSON.stringify({ outcome: "ok" }), {
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("domain API factories", () => {
  it("sends the Agent filter and reads the distinct Agent list", async () => {
    const calls = recordRequests();
    const api = createApiClient("http://api.test");

    await api.listSessions({ agent: "fiction-client" });
    await api.listSessionAgents().catch(() => undefined);
    expect(`${calls[0]?.url.pathname}${calls[0]?.url.search}`).toBe("/api/sessions?agent=fiction-client");
    expect(calls[1]?.url.pathname).toBe("/api/sessions/agents");
  });

  it("sends the verification and Knowledge upkeep filters only when chosen", async () => {
    const calls = recordRequests();
    const api = createApiClient("http://api.test");

    await api.listSessions({ verification: "partial" });
    await api.searchKnowledge({ possiblyStale: true, unreported: true });
    await api.searchKnowledge({ possiblyStale: false });
    expect(calls.map(({ url }) => `${url.pathname}${url.search}`)).toEqual([
      "/api/sessions?verification=partial",
      "/api/knowledge?possiblyStale=true&unreported=true",
      "/api/knowledge",
    ]);
  });

  it("routes Agent review requests and overturns by item kind", async () => {
    const calls = recordRequests();
    const api = createApiClient("http://api.test");

    await api.createAgentReviewRequest({ projectId: "p1", idempotencyKey: "k1" });
    await api.listAgentReviewRequests({ projectId: "p1", page: 1, pageSize: 1 });
    await api.cancelAgentReviewRequest("r 1");
    await api.overturnAgentReview({
      projectRoot: "/work/orchard",
      itemKind: "decision",
      itemId: "d1",
      expectedRequestId: "r1",
    });
    await api.overturnAgentReview({
      projectRoot: "/work/orchard",
      itemKind: "candidate",
      itemId: "c1",
      expectedRequestId: "r1",
    });
    await api.listKnowledgeCandidates("/work/orchard", undefined, "agent");
    await api.overturnAgentReview({
      projectRoot: "/work/orchard",
      itemKind: "knowledge",
      itemId: "k 1",
      expectedRequestId: "r2",
      expectedKnowledgeRevision: "17",
    });
    await api.listAgentReviewedKnowledge("/work/orchard");
    await api.listAgentReviewedKnowledge();

    expect(calls.map((call) => `${call.method} ${call.url.pathname}${call.url.search}`)).toEqual([
      "POST /api/agent-review-requests",
      "GET /api/agent-review-requests?projectId=p1&page=1&pageSize=1",
      "POST /api/agent-review-requests/r%201/cancel",
      "POST /api/session-decisions/d1/overturn",
      "POST /api/knowledge/candidates/c1/overturn",
      "GET /api/knowledge/candidates?projectRoot=%2Fwork%2Forchard&reviewedBy=agent",
      "POST /api/knowledge/k%201/overturn",
      "GET /api/agent-review-knowledge?projectRoot=%2Fwork%2Forchard",
      "GET /api/agent-review-knowledge",
    ]);
    expect(calls[3]?.body).toEqual({ projectRoot: "/work/orchard", expectedRequestId: "r1" });
    expect(calls[6]?.body).toEqual({
      projectRoot: "/work/orchard",
      expectedRequestId: "r2",
      expectedKnowledgeRevision: "17",
    });
  });

  it("reads the Agent read audit with filters and per-record paths", async () => {
    const calls = recordRequests();
    const api = createApiClient("http://api.test");

    await api.listAgentReads();
    await api.listAgentReads({ projectId: "project-1", agent: "fiction-client", page: 2, pageSize: 50 });
    await api.getSessionAgentReads("session/1");
    await api.getKnowledgeAgentReads("knowledge/1");
    await api.getAgentReadStats();
    await api.getAgentReadStats({ projectId: "project 1", agentClient: "fiction-client" });
    expect(calls.map((call) => `${call.url.pathname}${call.url.search}`)).toEqual([
      "/api/agent-reads",
      "/api/agent-reads?projectId=project-1&agent=fiction-client&page=2&pageSize=50",
      "/api/sessions/session%2F1/agent-reads",
      "/api/knowledge/knowledge%2F1/agent-reads",
      "/api/agent-reads/stats",
      "/api/agent-reads/stats?projectId=project+1&agent=fiction-client",
    ]);
  });

  it("routes each domain method through the shared transport with encoded paths and query options", async () => {
    const calls = recordRequests();
    const api = createApiClient("http://api.test");

    await api.listBackups();
    await api.createBackup();
    await api.deleteBackup("backup 1.sqlite");
    await api.exportDatabase();

    await api.exportProjectData({ projectIds: ["project-1"] });
    await api.exportProjectData({ projectIds: ["project-1"] });
    await api.previewProjectDataImport({} as never);
    await api.importProjectData({} as never);
    await api.getDashboard();
    await api.listProjects();
    await api.listProjectDeletionAudits();
    await api.createProject({ name: "A", rootPath: "/a" });
    await api.updateProject("project/1", { status: "tracked" });
    await api.deleteProject("project/1", "A");

    await api.listSessions({ q: "two words", voided: "only", page: 2, pageSize: "all" });
    await api.getSessionDetail("session/1");
    await api.updateSessionVerification("session/1", { status: "passed" });
    await api.linkSession("session/1", "session/2", "related");
    await api.unlinkSession("session/1", "session/2");
    await api.setSessionVoid({ sessionId: "session/1", voided: true, reason: "duplicate" } as never);
    await api.setEvidenceVoid({ evidenceId: "evidence/1", voided: true, reason: "duplicate" } as never);
    await api.deleteSession("session/1");
    await api.updateSessionTitle({ sessionId: "session/1", title: "Renamed" });
    await api.updateSessionSummary({
      sessionId: "session/1",
      idempotencyKey: "summary",
      mode: "replace",
      summary: "x",
    });
    await api.updateSessionWorkSummary({
      sessionId: "session/1",
      idempotencyKey: "sections",
      mode: "patch",
      workSummary: {},
    });

    await api.getReport({ period: "week", evidenceQuery: "fix" });
    await api.getReportList("evidence", { period: "week", evidenceQuery: "fix", cursor: "next" });
    await api.listReportSynthesisRequests({ period: "week", scopeType: "all", limit: 10 });
    await api.listReportSummaries({ period: "week", currentOnly: false });
    await api.getReportSynthesisState({ period: "day", date: "2026-01-02", projectId: "project/1" });
    await api.createReportSynthesisRequest({ period: "week", idempotencyKey: "create" });
    await api.retryReportSynthesisRequest("request/1");
    await api.cancelReportSynthesisRequest("request/1");
    await api.deleteReportSummary("summary/1");
    await api.exportReport({ period: "month", format: "json" });

    await api.listKnowledgeCandidates("/projects/a");
    await api.requestKnowledgeCandidates("/projects/a");
    await api.decideKnowledgeCandidate({ candidateId: "candidate/1", decision: "reject" } as never);
    await api.searchKnowledge({ query: "search", pageSize: "all" });
    await api.getKnowledgeHistory("knowledge/1", { projectRoot: "/projects/a" });
    await api.updateKnowledge("knowledge/1", { title: "Updated" } as never);
    await api.listSessionDecisions({ projectRoot: "/projects/a", status: "all", limit: 17 });
    await api.reviewSessionDecision({
      decisionId: "decision/1",
      projectRoot: "/projects/a",
      reviewStatus: "confirmed",
    });
    await api.listKnowledgePages("/projects/a");
    await api.searchKnowledgePages("harbour ropes");
    await api.requestKnowledgePageUpdate({ projectRoot: "/projects/a", slug: "pitfalls" });
    await api.updateKnowledgePage({
      pageId: "page/1",
      sections: [{ heading: "H", content: "資料不足", sourceSessionIds: [] }],
    });
    await api.listKnowledgePageVersions("page/1");
    await api.listKnowledgePageVersions("page/1", { cursor: "next" });
    await api.getKnowledgePageVersion("page/1", "version/2");
    await api.countKnowledgePageVersions("page/1");
    await api.deleteKnowledgePage("page/1", 3);

    await api.listMetadataBackfillRequests();
    await api.createMetadataBackfillRequest("project/1");
    await api.cancelMetadataBackfillRequest("request/1");
    await api.previewMetadataBackfill(12);
    await api.getGraph({ projectId: "project/1", maxNodes: 180, cursor: "next" });
    await api.getHotspots({ projectId: "project/1", groupBy: "directory", from: "2026-01-01", limit: 5 });
    await api.setDiagramVoid({ diagramId: "diagram/1", voided: true, reason: "Wrong" });
    await api.getTimeline({ projectId: "project/1", from: "2026-01-01", to: "2026-01-31" });
    await api.getGraphPath({ projectId: "project/1", from: "session:a", to: "file:p:b", includeDerived: true });
    await api.previewHandoffs("/projects/a", ".handoffs");
    await api.importHandoffs({ projectRoot: "/projects/a", handoffDirectory: ".handoffs", sourcePaths: ["one.md"] });
    await api.getHealth();
    await api.getSystemStatus();
    await api.pickFolder();

    expect(calls).toHaveLength(66);
    expect(calls.find((call) => call.url.pathname === "/api/knowledge-pages/search")?.url.searchParams.get("q")).toBe(
      "harbour ropes",
    );
    const state = calls.find((call) => call.url.pathname === "/api/reports/synthesis-state");
    expect(state?.url.searchParams.get("timeZone")).toBeTruthy();
    expect(state?.url.searchParams.get("projectId")).toBe("project/1");
    expect(
      calls.find((call) => call.url.pathname === "/api/sessions/session%2F1" && call.method === "DELETE"),
    ).toMatchObject({ body: { confirm: true } });
    expect(
      calls.find((call) => call.url.pathname === "/api/knowledge-pages/page%2F1" && call.method === "DELETE"),
    ).toMatchObject({ body: { confirm: true, expectedVersionCount: 3 } });
    expect(calls.find((call) => call.url.pathname === "/api/sessions/session%2F1/title")).toMatchObject({
      method: "PATCH",
      body: { title: "Renamed" },
    });
    expect(calls.find((call) => call.url.pathname === "/api/backups/backup%201.sqlite")).toMatchObject({
      method: "DELETE",
      body: {},
    });
    expect(calls.find((call) => call.url.pathname === "/api/sessions")).toMatchObject({
      url: expect.objectContaining({ searchParams: expect.any(URLSearchParams) }),
    });
    const sessionList = calls.find((call) => call.url.pathname === "/api/sessions");
    expect(sessionList?.url.searchParams.get("pageSize")).toBe("0");
    expect(sessionList?.url.searchParams.get("voided")).toBe("only");
    expect(calls.find((call) => call.url.pathname === "/api/reports")).toBeDefined();
    expect(calls.find((call) => call.url.pathname === "/api/knowledge/knowledge%2F1")).toMatchObject({
      method: "PATCH",
      body: { knowledgeId: "knowledge/1", title: "Updated" },
    });
    const decisionList = calls.find((call) => call.url.pathname === "/api/session-decisions");
    expect(decisionList?.url.searchParams.get("projectRoot")).toBe("/projects/a");
    expect(decisionList?.url.searchParams.get("status")).toBe("all");
    expect(decisionList?.url.searchParams.get("limit")).toBe("17");
    expect(calls.find((call) => call.url.pathname === "/api/session-decisions/decision%2F1/review")).toMatchObject({
      method: "PATCH",
      body: { projectRoot: "/projects/a", reviewStatus: "confirmed" },
    });
    expect(
      calls.find((call) => call.url.pathname === "/api/knowledge-pages")?.url.searchParams.get("projectRoot"),
    ).toBe("/projects/a");
    expect(calls.find((call) => call.url.pathname === "/api/knowledge-pages/update-requests")).toMatchObject({
      method: "POST",
      body: { projectRoot: "/projects/a", slug: "pitfalls" },
    });
    expect(calls.find((call) => call.url.pathname === "/api/knowledge-pages/page%2F1")).toMatchObject({
      method: "PATCH",
      body: { sections: [{ heading: "H" }] },
    });
    expect(calls.find((call) => call.url.pathname === "/api/knowledge-pages/page%2F1/versions")).toBeDefined();
    expect(
      calls.find(
        (call) =>
          call.url.pathname === "/api/knowledge-pages/page%2F1/versions" &&
          call.url.searchParams.get("cursor") === "next",
      ),
    ).toBeDefined();
    expect(
      calls.find((call) => call.url.pathname === "/api/knowledge-pages/page%2F1/versions/version%2F2"),
    ).toBeDefined();
    expect(
      calls.find(
        (call) => call.url.pathname === "/api/knowledge-pages/page%2F1/version-count" && call.method === "GET",
      ),
    ).toBeDefined();
    expect(
      Object.fromEntries(calls.find((call) => call.url.pathname === "/api/graph/path")?.url.searchParams ?? []),
    ).toEqual({ projectId: "project/1", from: "session:a", to: "file:p:b", includeDerived: "true" });
    expect(
      Object.fromEntries(calls.find((call) => call.url.pathname === "/api/insights/timeline")?.url.searchParams ?? []),
    ).toEqual({ projectId: "project/1", from: "2026-01-01", to: "2026-01-31", timeZone: viewerZone });
    expect(calls.find((call) => call.url.pathname === "/api/diagrams/diagram%2F1/void")).toMatchObject({
      method: "PATCH",
      body: { voided: true, reason: "Wrong" },
    });
    const hotspots = calls.find((call) => call.url.pathname === "/api/insights/hotspots");
    expect(Object.fromEntries(hotspots?.url.searchParams ?? [])).toEqual({
      projectId: "project/1",
      groupBy: "directory",
      from: "2026-01-01",
      limit: "5",
      timeZone: viewerZone,
    });
    expect(calls.find((call) => call.url.pathname === "/api/imports/handoffs")).toMatchObject({ method: "POST" });
  });

  it("escapes the Session id in the thread pages and in a synthesis request lookup", async () => {
    const calls = recordRequests();
    const api = createApiClient("http://api.test");

    await api.getThreads({ projectId: "p1", q: "harbour" });
    await api.getThread("session/1");
    await api.getThreadOwed("session/1", "next");
    await api.getThreadSegment("session/1", { after: "a", before: "b" });
    await api.getReportSynthesisRequest("request/1");

    expect(calls.map(({ url }) => `${url.pathname}${url.search}`)).toEqual([
      "/api/threads?projectId=p1&q=harbour",
      "/api/threads/session%2F1",
      "/api/threads/session%2F1/owed?cursor=next",
      "/api/threads/session%2F1/segment?after=a&before=b",
      "/api/reports/synthesis-requests/request%2F1",
    ]);
  });
});
