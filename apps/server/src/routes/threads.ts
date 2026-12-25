import { threadListQuerySchema, threadOwedQuerySchema, threadSegmentQuerySchema } from "@work-intelligence/schema";
import { flattenInputError } from "@work-intelligence/schema";
import { numberParam, sendError, sendJson, textParam } from "../http.js";
import { parseRequestInput, validatedRoute, type Route, type RouteContext } from "./router.js";

/** A page of one thread's list: not found like the thread itself, a refused cursor 200 invalid_cursor. */
function sendThreadPage({ response }: RouteContext, result: { outcome: string }): void {
  if (result.outcome === "not_found") sendError(response, 404, "Session not found.");
  else sendJson(response, 200, result);
}

function pageInput({ params, url }: RouteContext) {
  return { sessionId: params.sessionId, cursor: textParam(url, "cursor"), limit: numberParam(url, "limit") };
}

export const threadRoutes: readonly Route[] = [
  {
    method: "GET",
    pattern: "/api/threads",
    handler: validatedRoute(
      threadListQuerySchema,
      "Invalid thread query.",
      ({ url }) => ({
        q: textParam(url, "q"),
        projectId: textParam(url, "projectId"),
        cursor: textParam(url, "cursor"),
        limit: numberParam(url, "limit"),
      }),
      ({ store }, data) => store.listThreads(data),
    ),
  },
  {
    method: "GET",
    pattern: "/api/threads/:sessionId",
    handler: ({ store, response, params }) => {
      const result = store.getThread(params.sessionId!);
      if (result.outcome === "not_found") sendError(response, 404, "Session not found.");
      else sendJson(response, 200, result);
    },
  },
  {
    method: "GET",
    pattern: "/api/threads/:sessionId/owed",
    handler: (context) => {
      const parsed = parseRequestInput(threadOwedQuerySchema, pageInput(context));
      if (!parsed.success)
        sendError(context.response, 400, "Invalid thread page query.", flattenInputError(parsed.error));
      else sendThreadPage(context, context.store.listThreadOwed(parsed.data));
    },
  },
  {
    method: "GET",
    pattern: "/api/threads/:sessionId/segment",
    handler: (context) => {
      const parsed = parseRequestInput(threadSegmentQuerySchema, {
        ...pageInput(context),
        after: textParam(context.url, "after"),
        before: textParam(context.url, "before"),
      });
      if (!parsed.success)
        sendError(context.response, 400, "Invalid thread page query.", flattenInputError(parsed.error));
      else sendThreadPage(context, context.store.listThreadSegment(parsed.data));
    },
  },
];
