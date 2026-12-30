import type { DatabaseSync } from "node:sqlite";
import {
  KEYSET_CURSOR_SHAPES,
  type OutstandingCleanupRequest,
  type OutstandingCleanupRequestStatus,
  isWorkableStatus,
} from "@work-intelligence/core";
import { CLEANUP_REQUESTS_PAGE_LIMIT } from "@work-intelligence/schema";
import { throughIndex } from "./database-schema.js";
import {
  keysetFilterOf,
  runKeysetMerged,
  type KeysetPage,
  type KeysetRefusal,
  type KeysetRequest,
  type KeysetSpec,
} from "./query/keyset.js";
import { PROJECT_NAME_SQL } from "./query/single-candidate.js";
import { sliceWholeCharacters } from "@work-intelligence/shared";
import { openStatusSql } from "./request-statuses.js";

export type RequestRow = {
  id: string;
  project_id: string;
  project_name: string;
  status: OutstandingCleanupRequestStatus;
  requested_at: string;
  completed_at: string | null;
  item_count: number;
  examined_count: number;
  proposal_count: number;
  walk_seq: number;
};

/**
 * The open cleanup requests, alias `r`: the unique partial index `idx_outstanding_cleanup_active_project` holds them, at
 * most one per project, so a project's open request is one probe of it, however many closed requests the project has.
 * A statement reads it as `FROM ${OPEN_CLEANUP_REQUESTS} ... WHERE ${OPEN_CLEANUP_REQUEST}`. The test is the index's
 * WHERE clause as written: SQLite reads a partial index only for a WHERE that contains its terms, and does not derive
 * `status IN ('pending', 'awaiting_review')` from `status = 'pending'` (then it seeks the list index by project and
 * reads every request the project ever had). No row has been `awaiting_review` since migration 43, which closed them,
 * as an import of an older file does (`normalizeLegacyCleanupRows`), so the open requests are the pending ones.
 */
export const OPEN_CLEANUP_REQUESTS = throughIndex("idx_outstanding_cleanup_active_project", "r");
export const OPEN_CLEANUP_REQUEST = `r.status IN ${openStatusSql("outstanding_cleanup_requests")}`;
/**
 * The snapshot rows of the open requests, alias `ci`, each request's rows read by the request's key: what a cleanup
 * holds. A caller adds its scope (`r.project_id = ...`, an item) after `WHERE ${OPEN_CLEANUP_REQUEST}`.
 */
export const OPEN_CLEANUP_SNAPSHOTS = `${OPEN_CLEANUP_REQUESTS}
  CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_cleanup_request_items_2", "ci")} ON ci.request_id = r.id`;

// One table read: the project and the three counts are lookups by key. All three count the rows there are now, not the
// `item_count` taken at the start: deleting a Session removes its items, checked ones too. Three indexes of the items start with request_id,
// and once planner statistics said the table was small the examined count scanned it per request, so the count names
// its index (#659).
export const REQUEST_SELECT = `SELECT r.id, r.project_id, r.status, r.requested_at, r.completed_at, r.walk_seq,
  ${PROJECT_NAME_SQL("r")} AS project_name,
  (SELECT COUNT(*) FROM ${throughIndex("idx_outstanding_cleanup_items_page", "ci")}
   WHERE ci.request_id = r.id) AS item_count,
  (SELECT COUNT(*) FROM ${throughIndex("idx_outstanding_cleanup_items_page", "ci")}
   WHERE ci.request_id = r.id AND ci.examined_submission_id IS NOT NULL) AS examined_count,
  (SELECT COUNT(*) FROM ${throughIndex("idx_outstanding_cleanup_proposals_review", "cp")}
   WHERE cp.request_id = r.id AND cp.review_status = 'accepted') AS proposal_count
  FROM outstanding_cleanup_requests r`;

/**
 * The requests of a list, by project, newest request first: the project, the order and the page all come from this one
 * index, `(project_id, requested_at DESC, walk_seq DESC)`. Without the name, the planner statistics chose between it, a
 * scan of the table and its other indexes.
 */
const LISTED_REQUESTS = throughIndex("idx_outstanding_cleanup_requests_date", "r");

/**
 * Where a list of requests filtered by `status` reads them, and the filter's SQL terms (binding the status, if any).
 * An open status reads the open requests alone: at most one per project (the unique partial index), so the read costs
 * O(log N) per project however many closed requests the project has. Any other filter reads the list index, where the
 * project's requests are in list order.
 */
export function listedRequestsOf(status: OutstandingCleanupRequestStatus | undefined): {
  from: string;
  select: string;
  terms: string;
} {
  const open = status !== undefined && isWorkableStatus("outstanding_cleanup_requests", status);
  const from = open ? OPEN_CLEANUP_REQUESTS : LISTED_REQUESTS;
  return {
    from,
    select: REQUEST_SELECT.replace(/FROM outstanding_cleanup_requests r$/, `FROM ${from}`),
    terms: open ? `AND ${OPEN_CLEANUP_REQUEST} AND r.status = ?` : status ? "AND r.status = ?" : "",
  };
}

/** A list's order of the requests, as the list index holds it. */
export const LISTED_REQUESTS_ORDER = "ORDER BY r.requested_at DESC, r.walk_seq DESC";

export function toRequest(row: RequestRow): OutstandingCleanupRequest {
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: sliceWholeCharacters(row.project_name, 0, 160),
    ...(row.project_name.length > 160 ? { projectNameTruncated: true } : {}),
    status: row.status,
    requestedAt: row.requested_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    itemCount: row.item_count,
    examinedCount: row.examined_count,
    proposalCount: row.proposal_count,
  };
}

/**
 * The Agent's list of requests, newest first: `(requested_at, walk_seq)` descending. `requested_at` is written once, at
 * the insert, and `walk_seq` is unique and never changed (migration 64), so the key of a request never moves: a read
 * that follows the cursor lists every request that stays in its filter exactly once, while requests complete or are
 * cancelled between its pages. It is a display list by its first column, a business time; nothing rewrites that time.
 * The largest page is L (`CLEANUP_REQUESTS_PAGE_LIMIT`).
 */
const CLEANUP_REQUESTS_BY_REQUESTED: KeysetSpec<RequestRow> = {
  ...KEYSET_CURSOR_SHAPES.cleanupRequests,
  class: "display",
  columns: [
    { sql: "r.requested_at", direction: "desc", kind: "timestamp", read: (row) => row.requested_at },
    { sql: "r.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: CLEANUP_REQUESTS_PAGE_LIMIT,
  maxLimit: CLEANUP_REQUESTS_PAGE_LIMIT,
};

/**
 * One page of the requests of `projects` (one, or the tracked ones) in the list's order: each project is one seek of the
 * list index in key order and the projects are merged lazily, so a page reads its rows, its look-ahead row and one head
 * row per project, and its budget cuts it as it is read (`runKeysetMerged`): O(log N + k) per page, O(N + pages) for the
 * whole list; an open status reads at most one request per project (`listedRequestsOf`). The cursor is bound to the
 * scope and the status as resolved by the caller.
 */
export function readCleanupRequestPage(
  db: DatabaseSync,
  projects: readonly string[],
  scope: { projectId?: string; status?: OutstandingCleanupRequestStatus },
  request: Pick<KeysetRequest<RequestRow>, "cursor" | "limit" | "budget">,
): KeysetPage<RequestRow> | KeysetRefusal {
  const listed = listedRequestsOf(scope.status);
  return runKeysetMerged<RequestRow, string>(
    db,
    CLEANUP_REQUESTS_BY_REQUESTED,
    { ...request, filter: keysetFilterOf(scope) },
    projects,
    (plan, projectId) => ({
      sql: `${listed.select} WHERE r.project_id = ? ${listed.terms} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [projectId, ...(scope.status ? [scope.status] : []), ...plan.whereParameters],
    }),
  );
}
