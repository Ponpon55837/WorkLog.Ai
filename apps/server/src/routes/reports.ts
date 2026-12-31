import {
  cancelReportSynthesisRequestInputSchema,
  createReportSynthesisRequestInputSchema,
  webReportExportQuerySchema,
  reportListQuerySchema,
  reportQuerySchema,
  reportSynthesisContextQuerySchema,
  reportSummaryQuerySchema,
  reportSynthesisRequestQuerySchema,
  reportSynthesisStateQuerySchema,
  retryReportSynthesisRequestInputSchema,
  saveReportSummaryInputSchema,
} from "@work-intelligence/schema";
import { numberParam, readJsonBody, sendJson, textParam } from "../http.js";
import { validatedRoute, type Route } from "./router.js";

function reportQuery(url: URL): Record<string, unknown> {
  return {
    period: url.searchParams.get("period") ?? undefined,
    date: url.searchParams.get("date") ?? undefined,
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    timeZone: textParam(url, "timeZone"),
    projectId: textParam(url, "projectId"),
    evidenceKind: url.searchParams.get("evidenceKind") ?? undefined,
    evidenceQuery: textParam(url, "evidenceQuery"),
  };
}

function synthesisQuery(url: URL): Record<string, unknown> {
  return {
    period: url.searchParams.get("period") ?? undefined,
    date: url.searchParams.get("date") ?? undefined,
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    projectId: textParam(url, "projectId"),
    scopeType: url.searchParams.get("scopeType") ?? undefined,
    requestId: textParam(url, "requestId"),
    limit: numberParam(url, "limit"),
  };
}

export const reportRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/dashboard",
    handler: ({ store, response }) => sendJson(response, 200, store.getDashboardSummary()),
  },
  {
    method: "GET",
    pattern: "/api/reports",
    handler: validatedRoute(
      reportQuerySchema,
      "Invalid report query.",
      ({ url }) => {
        const counts = url.searchParams.get("knowledgeCounts") ?? undefined;
        return { ...reportQuery(url), knowledgeCounts: counts === "true" ? true : counts };
      },
      ({ store, language }, data) => store.getReportPage({ ...data, language }),
    ),
  },
  {
    method: "GET",
    pattern: "/api/reports/lists/:list",
    handler: validatedRoute(
      reportListQuerySchema,
      "Invalid report list query.",
      ({ url, params }) => ({ ...reportQuery(url), list: params.list, cursor: textParam(url, "cursor") }),
      ({ store }, { list, ...options }) => store.getReportList(list, options),
    ),
  },
  {
    method: "GET",
    pattern: "/api/reports/export",
    handler: validatedRoute(
      webReportExportQuerySchema,
      "Invalid report export query.",
      ({ url }) => ({ ...reportQuery(url), format: url.searchParams.get("format") ?? undefined }),
      ({ store, language }, data) => store.exportReport({ ...data, language }),
    ),
  },
  {
    method: "POST",
    pattern: "/api/reports/synthesis-requests",
    handler: validatedRoute(
      createReportSynthesisRequestInputSchema,
      "Invalid report synthesis request payload.",
      ({ request }) => readJsonBody(request),
      ({ store }, data) => store.createReportSynthesisRequest(data),
      201,
    ),
  },
  {
    method: "GET",
    pattern: "/api/reports/synthesis-requests",
    handler: validatedRoute(
      reportSynthesisRequestQuerySchema,
      "Invalid report synthesis request query.",
      ({ url }) => ({ ...synthesisQuery(url), status: url.searchParams.get("status") ?? undefined }),
      ({ store }, data) => store.listReportSynthesisRequests(data),
    ),
  },
  {
    method: "GET",
    pattern: "/api/reports/synthesis-state",
    handler: validatedRoute(
      reportSynthesisStateQuerySchema,
      "Invalid report synthesis state query.",
      ({ url }) => ({
        period: url.searchParams.get("period") ?? undefined,
        date: url.searchParams.get("date") ?? undefined,
        from: url.searchParams.get("from") ?? undefined,
        to: url.searchParams.get("to") ?? undefined,
        timeZone: textParam(url, "timeZone"),
        projectId: textParam(url, "projectId"),
      }),
      ({ store }, data) => store.getReportSynthesisState(data),
    ),
  },
  {
    method: "POST",
    pattern: "/api/reports/synthesis-requests/:requestId/retry",
    handler: validatedRoute(
      retryReportSynthesisRequestInputSchema,
      "Invalid report synthesis retry request.",
      async ({ request, params }) => {
        // The body names the viewer's zone, used when the request has no stored calendar; anything else fails validation.
        const body = await readJsonBody(request);
        return typeof body === "object" && body !== null && !Array.isArray(body)
          ? { ...body, requestId: params.requestId }
          : { body, requestId: params.requestId };
      },
      ({ store }, data) =>
        store.retryReportSynthesisRequest(data.requestId, data.timeZone ? { timeZone: data.timeZone } : {}),
    ),
  },
  {
    method: "POST",
    pattern: "/api/reports/synthesis-requests/:requestId/cancel",
    handler: validatedRoute(
      cancelReportSynthesisRequestInputSchema,
      "Invalid report synthesis cancellation request.",
      ({ params }) => ({ requestId: params.requestId }),
      ({ store }, data) => store.cancelReportSynthesisRequest(data.requestId),
    ),
  },
  {
    method: "GET",
    pattern: "/api/reports/synthesis-requests/:requestId/context",
    handler: validatedRoute(
      reportSynthesisContextQuerySchema,
      "Invalid report synthesis context query.",
      ({ url, params }) => ({
        requestId: params.requestId,
        cursor: textParam(url, "cursor"),
        limit: numberParam(url, "limit"),
        maxHandoffCharacters: numberParam(url, "maxHandoffCharacters"),
      }),
      ({ store }, data) => store.getReportSynthesisContext(data),
    ),
  },
  {
    method: "GET",
    pattern: "/api/reports/synthesis-requests/:requestId",
    handler: ({ store, response, params }) =>
      sendJson(response, 200, store.getReportSynthesisRequest(params.requestId!)),
  },
  {
    method: "GET",
    pattern: "/api/reports/summaries",
    handler: validatedRoute(
      reportSummaryQuerySchema,
      "Invalid report summary query.",
      ({ url }) => ({ ...synthesisQuery(url), cursor: textParam(url, "cursor") }),
      ({ store, url }, data) =>
        store.listReportSummaries({ ...data, currentOnly: url.searchParams.get("currentOnly") !== "false" }),
    ),
  },
  {
    method: "POST",
    pattern: "/api/reports/summaries",
    handler: validatedRoute(
      saveReportSummaryInputSchema,
      "Invalid report summary payload.",
      ({ request }) => readJsonBody(request),
      ({ store }, data) => store.saveReportSummary(data),
    ),
  },
  {
    method: "DELETE",
    pattern: "/api/reports/summaries/:summaryId",
    handler: ({ store, response, params }) => sendJson(response, 200, store.deleteReportSummary(params.summaryId!)),
  },
];
