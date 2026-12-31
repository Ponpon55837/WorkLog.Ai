import {
  attachEvidenceInputSchema,
  relatedWorkQuerySchema,
  deleteSessionInputSchema,
  finalizeSessionInputSchema,
  linkSessionsInputSchema,
  sessionsCursorQuerySchema,
  sessionsQuerySchema,
  setDiagramVoidInputSchema,
  setEvidenceVoidInputSchema,
  sessionVoidImpactInputSchema,
  setSessionVoidInputSchema,
  updateSessionMetadataInputSchema,
  saveSessionEditsInputSchema,
  updateSessionSummaryInputSchema,
  updateSessionTitleInputSchema,
  updateSessionVerificationInputSchema,
  updateSessionWorkSummaryInputSchema,
  flattenInputError,
} from "@work-intelligence/schema";
import { SessionDeletionError } from "@work-intelligence/storage";
import { numberParam, readJsonBody, readJsonObject, sendError, sendJson, textParam } from "../http.js";
import { parseRequestInput, sessionWriteRoute, validatedRoute, type Route, type RouteContext } from "./router.js";

// The required JSON confirmation keeps deletion out of reach of plain links and forms.
async function deleteSession({ services, request, response, params }: RouteContext): Promise<void> {
  const parsed = parseRequestInput(deleteSessionInputSchema, await readJsonBody(request));
  if (!parsed.success) {
    sendError(response, 400, "Invalid session deletion confirmation.", flattenInputError(parsed.error));
    return;
  }
  try {
    sendJson(response, 200, await services.backgroundStore.deleteSession(params.sessionId!));
  } catch (error) {
    if (!(error instanceof SessionDeletionError)) {
      throw error;
    }
    switch (error.code) {
      case "session_not_found":
        sendError(response, 404, "Session not found.", undefined, error.code);
        return;
      case "session_not_voided":
        sendError(response, 409, "Only a voided Session can be permanently deleted.", undefined, error.code);
        return;
      case "session_cited_by_pending_cleanup":
        sendError(
          response,
          409,
          "A pending outstanding-item cleanup proposal cites this Session; review it first.",
          undefined,
          error.code,
        );
        return;
      case "session_backup_failed":
        sendError(
          response,
          503,
          "The required pre-deletion backup could not be created; the Session was not deleted.",
          undefined,
          error.code,
        );
        return;
      case "session_delete_failed":
        sendError(
          response,
          500,
          "Session deletion failed; the pre-deletion backup is preserved.",
          undefined,
          error.code,
        );
        return;
    }
  }
}

const linkSessions = validatedRoute(
  linkSessionsInputSchema,
  "Invalid session link payload.",
  async ({ request, params }: RouteContext) => ({
    ...(request.method === "POST" ? await readJsonObject(request) : {}),
    ...(request.method === "DELETE" ? { relatedSessionId: params.relatedSessionId, linked: false } : { linked: true }),
    sessionId: params.sessionId,
  }),
  ({ store }, data) => store.linkSessions(data, "web"),
);

const sessionFilterParams = (url: URL) => ({
  q: textParam(url, "q"),
  projectId: textParam(url, "projectId"),
  agent: textParam(url, "agent"),
  voided: url.searchParams.get("voided") || undefined,
  verification: url.searchParams.get("verification") || undefined,
  openItems: url.searchParams.get("openItems") || undefined,
  from: url.searchParams.get("from") || undefined,
  to: url.searchParams.get("to") || undefined,
  timeZone: textParam(url, "timeZone"),
});

/** The REST list adds, for the Sessions of its page, how much Knowledge each is the source of (the MCP list does not). */
function withCreatedKnowledge<Result extends { outcome: string; items?: ReadonlyArray<{ id: string }> }>(
  store: RouteContext["store"],
  result: Result,
): Result {
  if (result.outcome !== "sessions" || !result.items) return result;
  return { ...result, createdKnowledge: store.countKnowledgeBySession(result.items.map((item) => item.id)) };
}

const sessionsByPage = validatedRoute(
  sessionsQuerySchema,
  "Invalid session filters.",
  ({ url }) => ({
    ...sessionFilterParams(url),
    page: numberParam(url, "page"),
    pageSize: numberParam(url, "pageSize"),
  }),
  ({ store }, data) =>
    withCreatedKnowledge(
      store,
      store.listSessionsPage({
        query: data.q,
        projectId: data.projectId,
        agentClient: data.agent,
        voided: data.voided,
        verification: data.verification,
        openItems: data.openItems,
        from: data.from,
        to: data.to,
        timeZone: data.timeZone,
        page: data.page,
        pageSize: data.pageSize,
        // Tracked projects only, matching Session detail, search and reports.
        trackedOnly: true,
      }),
    ),
);

// The list's filters, read by the list's schema; its page numbers do not apply and are ignored.
const adjacentSessions = validatedRoute(
  sessionsQuerySchema,
  "Invalid session filters.",
  ({ url }) => sessionFilterParams(url),
  ({ store, params }, data) =>
    store.getAdjacentSessions({
      sessionId: params.sessionId!,
      query: data.q,
      projectId: data.projectId,
      agentClient: data.agent,
      voided: data.voided,
      verification: data.verification,
      openItems: data.openItems,
      from: data.from,
      to: data.to,
      timeZone: data.timeZone,
      trackedOnly: true,
    }),
);

const sessionsByCursor = validatedRoute(
  sessionsCursorQuerySchema,
  "Invalid session filters.",
  ({ url }) => ({
    ...sessionFilterParams(url),
    cursor: textParam(url, "cursor"),
    limit: numberParam(url, "limit"),
    page: numberParam(url, "page"),
    pageSize: numberParam(url, "pageSize"),
  }),
  ({ store }, data) =>
    withCreatedKnowledge(
      store,
      store.listSessionsByCursor(
        {
          query: data.q,
          projectId: data.projectId,
          agentClient: data.agent,
          voided: data.voided,
          verification: data.verification,
          openItems: data.openItems,
          from: data.from,
          to: data.to,
          timeZone: data.timeZone,
          trackedOnly: true,
        },
        { cursor: data.cursor, limit: data.limit },
      ),
    ),
);

export const sessionRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/sessions/:sessionId/related",
    handler: validatedRoute(
      relatedWorkQuerySchema,
      "Invalid related work query.",
      ({ params, url }) => ({ ...Object.fromEntries(url.searchParams), sessionId: params.sessionId }),
      ({ store }, data) => store.getRelatedWork(data.sessionId),
    ),
  },
  { method: "GET", pattern: "/api/sessions/:sessionId/adjacent", handler: adjacentSessions },
  {
    method: "GET",
    pattern: "/api/sessions",
    // `cursor` or `limit` selects the cursor mode (no total, `completeness.nextCursor` continues); otherwise page numbers.
    handler: (context) =>
      (context.url.searchParams.has("cursor") || context.url.searchParams.has("limit")
        ? sessionsByCursor
        : sessionsByPage)(context),
  },
  {
    method: "GET",
    pattern: "/api/sessions/agents",
    handler: ({ store, response }) => sendJson(response, 200, { agents: store.listSessionAgentClients() }),
  },
  {
    method: "GET",
    pattern: "/api/sessions/:sessionId",
    handler: ({ store, response, params }) => {
      const detail = store.getSessionDetail(params.sessionId!);
      if (!detail) {
        sendError(response, 404, "Session not found.");
        return;
      }
      sendJson(response, 200, detail);
    },
  },
  {
    method: "PATCH",
    pattern: "/api/sessions/:sessionId/metadata",
    handler: validatedRoute(
      updateSessionMetadataInputSchema,
      "Invalid session metadata payload.",
      async ({ request, params }) => ({ ...(await readJsonObject(request)), sessionId: params.sessionId }),
      ({ store }, data) => store.updateSessionMetadata(data, undefined, "web"),
    ),
  },
  { method: "DELETE", pattern: "/api/sessions/:sessionId", handler: deleteSession },
  {
    method: "PUT",
    pattern: "/api/sessions/:sessionId/edits",
    handler: sessionWriteRoute(
      saveSessionEditsInputSchema,
      "Invalid session edits payload.",
      async ({ request, params }) => ({ ...(await readJsonObject(request)), sessionId: params.sessionId }),
      ({ store }, data) => store.saveSessionEdits(data, "web"),
    ),
  },
  {
    method: "PATCH",
    pattern: "/api/sessions/:sessionId/title",
    handler: sessionWriteRoute(
      updateSessionTitleInputSchema,
      "Invalid session title payload.",
      async ({ request, params }) => ({ ...(await readJsonObject(request)), sessionId: params.sessionId }),
      ({ store }, data) => store.updateSessionTitle(data, "web"),
    ),
  },
  {
    method: "PATCH",
    pattern: "/api/sessions/:sessionId/summary",
    handler: sessionWriteRoute(
      updateSessionSummaryInputSchema,
      "Invalid session summary payload.",
      async ({ request, params }) => ({ ...(await readJsonObject(request)), sessionId: params.sessionId }),
      ({ store }, data) => store.updateSessionSummary(data, "web"),
    ),
  },
  {
    method: "PATCH",
    pattern: "/api/sessions/:sessionId/work-summary",
    handler: sessionWriteRoute(
      updateSessionWorkSummaryInputSchema,
      "Invalid session workSummary payload.",
      async ({ request, params }) => ({ ...(await readJsonObject(request)), sessionId: params.sessionId }),
      ({ store }, data) => store.updateSessionWorkSummary(data, "web"),
    ),
  },
  {
    method: "POST",
    pattern: "/api/sessions/:sessionId/evidence",
    handler: validatedRoute(
      attachEvidenceInputSchema,
      "Invalid evidence payload.",
      async ({ request, params }) => ({ ...(await readJsonObject(request)), sessionId: params.sessionId }),
      ({ store }, data) => store.attachEvidence(data),
    ),
  },
  {
    method: "GET",
    pattern: "/api/sessions/:sessionId/links",
    // A page of the links the Session detail embeds; not found like the detail, a refused cursor 200 invalid_cursor.
    handler: ({ store, response, params, url }) => {
      const result = store.listSessionLinks({
        sessionId: params.sessionId!,
        cursor: textParam(url, "cursor"),
        limit: numberParam(url, "limit"),
      });
      if (result.outcome === "not_found") sendError(response, 404, "Session not found.");
      else sendJson(response, 200, result);
    },
  },
  { method: "POST", pattern: "/api/sessions/:sessionId/links", handler: linkSessions },
  { method: "DELETE", pattern: "/api/sessions/:sessionId/links", handler: linkSessions },
  { method: "DELETE", pattern: "/api/sessions/:sessionId/links/:relatedSessionId", handler: linkSessions },
  {
    method: "PATCH",
    pattern: "/api/sessions/:sessionId/verification",
    handler: validatedRoute(
      updateSessionVerificationInputSchema,
      "Invalid session verification payload.",
      async ({ request, params }) => ({ verification: await readJsonBody(request), sessionId: params.sessionId }),
      ({ store }, data) => store.updateSessionVerification(data.sessionId, data.verification, "web"),
    ),
  },
  {
    method: "GET",
    pattern: "/api/sessions/:sessionId/void-impact",
    handler: validatedRoute(
      sessionVoidImpactInputSchema,
      "Invalid session void impact request.",
      ({ params }) => ({ sessionId: params.sessionId }),
      ({ store }, data) => store.getSessionVoidImpact(data.sessionId),
    ),
  },
  {
    method: "GET",
    pattern: "/api/sessions/:sessionId/deletion-impact",
    handler: validatedRoute(
      sessionVoidImpactInputSchema,
      "Invalid session deletion impact request.",
      ({ params }) => ({ sessionId: params.sessionId }),
      ({ store }, data) => store.getSessionDeletionImpact(data.sessionId),
    ),
  },
  {
    method: "PATCH",
    pattern: "/api/sessions/:sessionId/void",
    handler: validatedRoute(
      setSessionVoidInputSchema,
      "Invalid session void payload.",
      async ({ request, params }) => ({ ...(await readJsonObject(request)), sessionId: params.sessionId }),
      ({ store }, data) => store.setSessionVoid(data),
    ),
  },
  {
    method: "PATCH",
    pattern: "/api/evidence/:evidenceId/void",
    handler: validatedRoute(
      setEvidenceVoidInputSchema,
      "Invalid evidence void payload.",
      async ({ request, params }) => ({ ...(await readJsonObject(request)), evidenceId: params.evidenceId }),
      ({ store }, data) => store.setEvidenceVoid(data),
    ),
  },
  {
    method: "PATCH",
    pattern: "/api/diagrams/:diagramId/void",
    handler: validatedRoute(
      setDiagramVoidInputSchema,
      "Invalid diagram void payload.",
      async ({ request, params }) => ({ ...(await readJsonObject(request)), diagramId: params.diagramId }),
      ({ store }, data) => store.setDiagramVoid(data),
    ),
  },
  {
    method: "POST",
    pattern: "/api/work/finalize",
    handler: validatedRoute(
      finalizeSessionInputSchema,
      "Invalid finalize payload.",
      ({ request }) => readJsonBody(request),
      ({ store }, data) => store.finalizeSession(data),
    ),
  },
];
