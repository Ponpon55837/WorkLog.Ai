import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { OPEN_CLEANUP_REQUEST, OPEN_CLEANUP_REQUESTS } from "./outstanding-cleanup-requests.js";
import { openStatusSql } from "./request-statuses.js";

/** A request that snapshots items and collects one conclusion per item. */
export type ItemRequestKind = "cleanup" | "review";

/** Where each kind keeps its open requests (alias `r`), its items by request (alias `i`) and an item's conclusion. */
const ITEM_REQUESTS: Record<ItemRequestKind, { open: string; isOpen: string; items: string; conclusion: string }> = {
  cleanup: {
    open: OPEN_CLEANUP_REQUESTS,
    isOpen: OPEN_CLEANUP_REQUEST,
    items: throughIndex("idx_outstanding_cleanup_items_page", "i"),
    conclusion: "i.examined_submission_id",
  },
  review: {
    open: throughIndex("idx_agent_review_requests_open_project", "r"),
    isOpen: `r.status IN ${openStatusSql("agent_review_requests")}`,
    items: throughIndex("sqlite_autoindex_agent_review_request_items_3", "i"),
    conclusion: "i.outcome",
  },
};

/**
 * What an open request is once its items are what they are now: undefined while an item waits for a conclusion, else
 * completed when one has a conclusion and cancelled when none is left. It is a function of the items stored, not of the
 * `item_count` taken at the start, because deleting a Session removes items. Cost: the request's items, by index.
 */
export function settledStatus(
  db: DatabaseSync,
  kind: ItemRequestKind,
  requestId: string,
): "completed" | "cancelled" | undefined {
  const { items, conclusion } = ITEM_REQUESTS[kind];
  const count = db
    .prepare(`SELECT COUNT(*) AS items, COUNT(${conclusion}) AS concluded FROM ${items} WHERE i.request_id = ?`)
    .get(requestId) as { items: number; concluded: number };
  if (count.concluded < count.items) return undefined;
  return count.concluded > 0 ? "completed" : "cancelled";
}

/**
 * The open request that holds an item of this Session, read before the Session's rows go. A project has at most one open
 * request of a kind (a unique partial index), so this is one probe of it and that request's items.
 */
export function openRequestHolding(
  db: DatabaseSync,
  kind: ItemRequestKind,
  projectId: string,
  sessionId: string,
): string | undefined {
  const { open, isOpen, items } = ITEM_REQUESTS[kind];
  const row = db
    .prepare(
      `SELECT r.id FROM ${open} WHERE r.project_id = ? AND ${isOpen}
         AND EXISTS (SELECT 1 FROM ${items} WHERE i.request_id = r.id AND i.source_session_id = ?)`,
    )
    .get(projectId, sessionId) as { id: string } | undefined;
  return row?.id;
}
