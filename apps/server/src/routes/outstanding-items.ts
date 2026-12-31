import type { ServerResponse } from "node:http";
import type { BatchUpdateOutstandingItemStatusResult } from "@work-intelligence/core";
import {
  batchUpdateOutstandingItemStatusInputSchema,
  webOutstandingItemIdsQuerySchema,
  webOutstandingItemListQuerySchema,
  updateOutstandingItemStatusInputSchema,
  flattenInputError,
} from "@work-intelligence/schema";
import { numberParam, readJsonObject, sendError, sendJson, textParam } from "../http.js";
import { parseRequestInput, validatedRoute, type Route } from "./router.js";

function sendRejected(
  response: ServerResponse,
  { outcome: _outcome, ...details }: Extract<BatchUpdateOutstandingItemStatusResult, { outcome: "rejected" }>,
): void {
  const conflict = details.reason === "status_conflict";
  sendError(
    response,
    conflict ? 409 : 400,
    conflict ? "Outstanding item changed." : "Invalid outstanding item batch.",
    details,
    conflict ? "conflict" : "invalid_input",
  );
}

export const outstandingItemRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/outstanding-items",
    handler: validatedRoute(
      webOutstandingItemListQuerySchema,
      "Invalid outstanding item filters.",
      ({ url }) => ({
        projectId: textParam(url, "projectId"),
        status: textParam(url, "status"),
        closedBy: textParam(url, "closedBy"),
        sourceSessionId: textParam(url, "sourceSessionId"),
        q: textParam(url, "q"),
        page: numberParam(url, "page"),
        pageSize: numberParam(url, "pageSize"),
        from: textParam(url, "from"),
        to: textParam(url, "to"),
        timeZone: textParam(url, "timeZone"),
      }),
      ({ store }, data) => store.listOutstandingItems(data),
    ),
  },
  {
    method: "GET",
    pattern: "/api/outstanding-items/ids",
    handler: validatedRoute(
      webOutstandingItemIdsQuerySchema,
      "Invalid outstanding item filters.",
      ({ url }) => ({
        projectId: textParam(url, "projectId"),
        status: textParam(url, "status"),
        closedBy: textParam(url, "closedBy"),
        sourceSessionId: textParam(url, "sourceSessionId"),
        q: textParam(url, "q"),
        from: textParam(url, "from"),
        to: textParam(url, "to"),
        timeZone: textParam(url, "timeZone"),
        cursor: textParam(url, "cursor"),
        limit: numberParam(url, "limit"),
      }),
      ({ store }, data) => store.listOutstandingItemIds(data),
    ),
  },
  {
    method: "PATCH",
    pattern: "/api/outstanding-items/batch",
    handler: async ({ request, response, store }) => {
      const parsed = parseRequestInput(batchUpdateOutstandingItemStatusInputSchema, await readJsonObject(request));
      if (!parsed.success) {
        sendError(response, 400, "Invalid outstanding item batch.", flattenInputError(parsed.error));
        return;
      }
      const result = store.batchUpdateOutstandingItemStatus(parsed.data);
      if (result.outcome === "rejected") sendRejected(response, result);
      else sendJson(response, 200, result);
    },
  },
  {
    method: "PATCH",
    pattern: "/api/outstanding-items/:itemId",
    handler: async ({ request, response, store, params }) => {
      const input = { ...(await readJsonObject(request)), itemId: params.itemId };
      const parsed = parseRequestInput(updateOutstandingItemStatusInputSchema, input);
      if (!parsed.success) {
        sendError(response, 400, "Invalid outstanding item status.", flattenInputError(parsed.error));
        return;
      }
      const { itemId, status, ...seen } = parsed.data;
      const result = store.updateOutstandingItemStatus(itemId, status, "web", seen);
      if (result.outcome === "rejected") sendRejected(response, result);
      else sendJson(response, 200, result);
    },
  },
];
