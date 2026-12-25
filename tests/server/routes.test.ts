import { describe, expect, it } from "vitest";
import { Router, apiRoutes, type Route } from "../../apps/server/src/routes/index.js";

const EXPECTED_ROUTES = [
  "GET /api/usage/projects",
  "POST /api/usage/scan",
  "POST /api/backfill/metadata",
  "GET /api/backfill/metadata-requests",
  "POST /api/backfill/metadata-requests",
  "POST /api/backfill/metadata-requests/:requestId/cancel",
  "GET /api/backfill/metadata-requests/:requestId/context",
  "GET /api/backfill/metadata/preview",
  "GET /api/backups",
  "POST /api/backups",
  "DELETE /api/backups/:fileName*",
  "DELETE /api/import/staged/:stagingId",
  "GET /api/context",
  "GET /api/attention",
  "PATCH /api/attention/preferences",
  "GET /api/reports/summaries/:summaryId/presentation",
  "GET /api/reports/summaries/:summaryId/presentation/export",
  "GET /api/reports/summaries/:summaryId/presentation/history",
  "PATCH /api/reports/summaries/:summaryId/presentation",
  "GET /api/sessions/:sessionId/related",
  "GET /api/sessions/:sessionId/adjacent",
  "GET /api/dashboard",
  "PATCH /api/diagrams/:diagramId/void",
  "GET /api/events",
  "PATCH /api/evidence/:evidenceId/void",
  "POST /api/export",
  "GET /api/graph",
  "GET /api/graph/path",
  "GET /api/health",
  "POST /api/import",
  "POST /api/import/preview",
  "POST /api/import/staged",
  "POST /api/import/staged/:stagingId",
  "POST /api/import/staged/:stagingId/preview",
  "POST /api/imports/handoffs",
  "GET /api/imports/handoffs/preview",
  "GET /api/insights/activity",
  "GET /api/insights/hotspots",
  "GET /api/insights/hotspots/sessions",
  "GET /api/insights/timeline",
  "GET /api/knowledge",
  "GET /api/outstanding-items",
  "GET /api/outstanding-items/ids",
  "POST /api/outstanding-cleanup/requests",
  "GET /api/outstanding-cleanup/requests",
  "GET /api/outstanding-cleanup/requests/:requestId/context",
  "GET /api/outstanding-cleanup/requests/:requestId/proposals",
  "POST /api/outstanding-cleanup/requests/:requestId/proposals",
  "POST /api/outstanding-cleanup/requests/:requestId/cancel",
  "POST /api/agent-review-requests",
  "GET /api/agent-review-requests",
  "GET /api/agent-review-pending",
  "POST /api/agent-review-requests/:requestId/cancel",
  "POST /api/session-decisions/:decisionId/overturn",
  "POST /api/knowledge/candidates/:candidateId/overturn",
  "GET /api/agent-review-knowledge",
  "POST /api/knowledge/:knowledgeId/overturn",
  "POST /api/knowledge",
  "GET /api/knowledge-pages",
  "PATCH /api/knowledge-pages/:pageId",
  "DELETE /api/knowledge-pages/:pageId",
  "GET /api/knowledge-pages/:pageId/version-count",
  "GET /api/knowledge-pages/:pageId/versions",
  "GET /api/knowledge-pages/:pageId/versions/:versionId",
  "POST /api/knowledge-pages/update-requests",
  "PATCH /api/knowledge/:knowledgeId",
  "PUT /api/knowledge/:knowledgeId/convention",
  "PATCH /api/outstanding-items/:itemId",
  "PATCH /api/outstanding-items/batch",
  "GET /api/knowledge/:knowledgeId/history",
  "POST /api/knowledge/candidate-requests",
  "POST /api/knowledge/candidate-requests/:requestId/cancel",
  "GET /api/knowledge/candidates",
  "POST /api/knowledge/candidates/:candidateId/decision",
  "GET /api/project-deletion-audits",
  "GET /api/projects",
  "POST /api/projects",
  "DELETE /api/projects/:projectId",
  "PATCH /api/projects/:projectId",
  "PATCH /api/projects/:projectId/git-source",
  "PATCH /api/projects/:projectId/location",
  "GET /api/reports",
  "GET /api/reports/export",
  "GET /api/reports/summaries",
  "POST /api/reports/summaries",
  "DELETE /api/reports/summaries/:summaryId",
  "GET /api/reports/synthesis-state",
  "GET /api/reports/synthesis-requests",
  "POST /api/reports/synthesis-requests",
  "GET /api/reports/synthesis-requests/:requestId",
  "POST /api/reports/synthesis-requests/:requestId/cancel",
  "GET /api/reports/synthesis-requests/:requestId/context",
  "POST /api/reports/synthesis-requests/:requestId/retry",
  "GET /api/search",
  "GET /api/session-decisions",
  "PATCH /api/session-decisions/:decisionId/review",
  "GET /api/agent-reads",
  "GET /api/agent-reads/stats",
  "GET /api/knowledge/:knowledgeId/agent-reads",
  "GET /api/sessions",
  "GET /api/sessions/:sessionId/agent-reads",
  "GET /api/sessions/agents",
  "GET /api/sessions/:sessionId",
  "DELETE /api/sessions/:sessionId",
  "POST /api/sessions/:sessionId/evidence",
  "DELETE /api/sessions/:sessionId/links",
  "GET /api/sessions/:sessionId/links",
  "GET /api/threads",
  "GET /api/threads/:sessionId",
  "GET /api/threads/:sessionId/owed",
  "GET /api/threads/:sessionId/segment",
  "POST /api/sessions/:sessionId/links",
  "DELETE /api/sessions/:sessionId/links/:relatedSessionId",
  "PUT /api/sessions/:sessionId/edits",
  "PATCH /api/sessions/:sessionId/metadata",
  "PATCH /api/sessions/:sessionId/summary",
  "PATCH /api/sessions/:sessionId/title",
  "PATCH /api/sessions/:sessionId/verification",
  "GET /api/sessions/:sessionId/void-impact",
  "PATCH /api/sessions/:sessionId/void",
  "PATCH /api/sessions/:sessionId/work-summary",
  "POST /api/desktop/language",
  "POST /api/desktop/open-agent-setup",
  "POST /api/desktop/open-port-settings",
  "POST /api/system/pick-folder",
  "GET /api/system/status",
  "POST /api/work/finalize",
];

const handler: Route["handler"] = () => undefined;

describe("API route table", () => {
  it("registers every expected method and path exactly once", () => {
    const registered = apiRoutes.map((route) => `${route.method} ${route.pattern}`);
    expect(new Set(registered).size).toBe(registered.length);
    expect([...registered].sort()).toEqual([...EXPECTED_ROUTES].sort());
  });

  it("rejects a duplicate route when the table is built", () => {
    const route: Route = { method: "GET", pattern: "/api/example/:id", handler };
    expect(() => new Router([route, { ...route }])).toThrow("Duplicate API route: GET /api/example/:id");
  });

  it("matches literal paths before parameters, binds raw segments, and supports a trailing rest parameter", () => {
    const router = new Router([
      { method: "GET", pattern: "/api/items/:id", handler },
      { method: "GET", pattern: "/api/items/export", handler },
      { method: "PATCH", pattern: "/api/items/:id/void", handler },
      { method: "DELETE", pattern: "/api/files/:name*", handler },
    ]);
    expect(router.match("GET", "/api/items/export")?.route.pattern).toBe("/api/items/export");
    expect(router.match("GET", "/api/items/a%2Fb")?.params).toEqual({ id: "a%2Fb" });
    expect(router.match("PATCH", "/api/items/7/void")?.params).toEqual({ id: "7" });
    expect(router.match("GET", "/api/items/7/void")).toBeUndefined();
    expect(router.match("POST", "/api/items/7")).toBeUndefined();
    expect(router.match("DELETE", "/api/files/a/b.sqlite")?.params).toEqual({ name: "a/b.sqlite" });
    expect(router.match("DELETE", "/api/files")).toBeUndefined();
  });
});
