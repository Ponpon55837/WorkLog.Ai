import type { ServerResponse } from "node:http";
import type { AgentReviewItemKind } from "@work-intelligence/core";
import type { z } from "zod";
import {
  agentReviewedKnowledgeQuerySchema,
  agentReviewRequestIdSchema,
  agentReviewRequestQuerySchema,
  createAgentReviewRequestInputSchema,
  overturnAgentReviewInputSchema,
  flattenInputError,
} from "@work-intelligence/schema";
import { reasonInLanguage } from "@work-intelligence/storage";
import { numberParam, readJsonObject, sendError, sendJson, textParam } from "../http.js";
import { parseRequestInput, type Route, type RouteContext } from "./router.js";

interface ReviewResult {
  outcome: string;
  reason?: string;
  requestId?: string;
  knowledgeId?: string;
}

const CONFLICT_REASONS = new Set([
  "idempotency_conflict",
  "request_not_open",
  "request_closed",
  "not_agent_reviewed",
  "decision_changed",
  "knowledge_changed",
  "created_knowledge_kept",
  "history_unreadable",
]);
const QUIET_OUTCOMES = new Set(["skipped", "agent_review_not_needed", "agent_review_unchecked", "not_found"]);

function sendResult(response: ServerResponse, result: ReviewResult, successStatus: number): void {
  if (result.outcome === "rejected") {
    const conflict = CONFLICT_REASONS.has(result.reason ?? "");
    sendError(
      response,
      conflict ? 409 : 400,
      "Agent review request could not be applied.",
      { reason: result.reason, requestId: result.requestId, knowledgeId: result.knowledgeId },
      conflict ? "conflict" : "invalid_input",
    );
    return;
  }
  sendJson(response, QUIET_OUTCOMES.has(result.outcome) ? 200 : successStatus, result);
}

function reviewRoute<S extends z.ZodType>(
  schema: S,
  input: (context: RouteContext) => unknown,
  run: (context: RouteContext, data: z.output<S>) => ReviewResult,
  status = 200,
): Route["handler"] {
  return async (context) => {
    const parsed = parseRequestInput(schema, await input(context));
    if (!parsed.success) {
      sendError(context.response, 400, "Invalid Agent review input.", flattenInputError(parsed.error));
      return;
    }
    sendResult(context.response, reasonInLanguage(run(context, parsed.data), context.language), status);
  };
}

function overturnRoute(itemKind: AgentReviewItemKind, param: string): Route["handler"] {
  return reviewRoute(
    overturnAgentReviewInputSchema,
    async ({ request, params }) => ({ ...(await readJsonObject(request)), itemKind, itemId: params[param] }),
    ({ store }, input) => store.overturnAgentReview(input),
  );
}

export const agentReviewRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/api/agent-review-requests",
    handler: reviewRoute(
      createAgentReviewRequestInputSchema,
      ({ request }) => readJsonObject(request),
      ({ store }, input) => store.createAgentReviewRequest(input),
      201,
    ),
  },
  {
    method: "GET",
    pattern: "/api/agent-review-requests",
    handler: reviewRoute(
      agentReviewRequestQuerySchema,
      ({ url }) => ({
        projectId: textParam(url, "projectId"),
        status: textParam(url, "status"),
        page: numberParam(url, "page"),
        pageSize: numberParam(url, "pageSize"),
      }),
      ({ store }, input) => store.listAgentReviewRequests(input),
    ),
  },
  {
    method: "GET",
    pattern: "/api/agent-review-pending",
    handler: ({ response, store }) => sendJson(response, 200, store.listAgentReviewPending()),
  },
  {
    method: "POST",
    pattern: "/api/agent-review-requests/:requestId/cancel",
    handler: reviewRoute(
      agentReviewRequestIdSchema,
      async ({ request, params }) => ({ ...(await readJsonObject(request)), requestId: params.requestId }),
      ({ store }, input) => store.cancelAgentReviewRequest(input.requestId),
    ),
  },
  {
    method: "POST",
    pattern: "/api/session-decisions/:decisionId/overturn",
    handler: overturnRoute("decision", "decisionId"),
  },
  {
    method: "POST",
    pattern: "/api/knowledge/candidates/:candidateId/overturn",
    handler: overturnRoute("candidate", "candidateId"),
  },
  {
    method: "GET",
    pattern: "/api/agent-review-knowledge",
    handler: reviewRoute(
      agentReviewedKnowledgeQuerySchema,
      ({ url }) => ({
        projectRoot: textParam(url, "projectRoot"),
        limit: url.searchParams.get("limit") || undefined,
        cursor: url.searchParams.get("cursor") || undefined,
      }),
      ({ store }, input) => store.listAgentReviewedKnowledge(input),
    ),
  },
  {
    method: "POST",
    pattern: "/api/knowledge/:knowledgeId/overturn",
    handler: overturnRoute("knowledge", "knowledgeId"),
  },
];
