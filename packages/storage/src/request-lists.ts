import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  KEYSET_CURSOR_SHAPES,
  METADATA_BACKFILL_REQUEST_STATUSES,
  REPORT_SYNTHESIS_STATUSES,
} from "@work-intelligence/core";
import { BACKFILL_REQUESTS_PAGE_LIMIT, SYNTHESIS_REQUESTS_PAGE_LIMIT } from "@work-intelligence/schema";
import { throughIndex } from "./database-schema.js";
import type { CursorFilterValue } from "./query/cursor-codec.js";
import {
  keysetFilterOf,
  runKeysetMerged,
  type KeysetPage,
  type KeysetRefusal,
  type KeysetRequest,
  type KeysetSpec,
} from "./query/keyset.js";
import { PROJECT_NAME_SQL, TRACKED_PROJECT_IDS_SQL, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";

/** The key of a request row: when it was requested and its `walk_seq` (migration 65). */
export interface RequestKeyRow {
  readonly requested_at: string;
  readonly walk_seq: number;
}

/**
 * The report synthesis requests, newest first: `(requested_at, walk_seq)` descending. `requested_at` is written once, at
 * the insert, and `walk_seq` is unique and never changed (migration 65), so a request's key never moves: a read that
 * follows the cursor lists every request that stays in its filter exactly once while others start, finish or are
 * cancelled between its pages. A display list by its first column, a business time nothing rewrites. The largest page
 * is L (`SYNTHESIS_REQUESTS_PAGE_LIMIT`).
 */
const SYNTHESIS_REQUESTS_BY_REQUESTED: KeysetSpec<RequestKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.synthesisRequests,
  class: "display",
  columns: [
    { sql: "r.requested_at", direction: "desc", kind: "timestamp", read: (row) => row.requested_at },
    { sql: "r.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: SYNTHESIS_REQUESTS_PAGE_LIMIT,
  maxLimit: SYNTHESIS_REQUESTS_PAGE_LIMIT,
};

/** The metadata backfill requests, in the same order and for the same reason (`BACKFILL_REQUESTS_PAGE_LIMIT`). */
const BACKFILL_REQUESTS_BY_REQUESTED: KeysetSpec<RequestKeyRow> = {
  ...KEYSET_CURSOR_SHAPES.backfillRequests,
  class: "display",
  columns: [
    { sql: "r.requested_at", direction: "desc", kind: "timestamp", read: (row) => row.requested_at },
    { sql: "r.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: BACKFILL_REQUESTS_PAGE_LIMIT,
  maxLimit: BACKFILL_REQUESTS_PAGE_LIMIT,
};

/**
 * Each request table's list: its spec, the columns its rows map from (`counted`: the Agent's read, the count of the
 * saved source Sessions in place of their JSON list, so no column grows with a request's period; read-budget.ts), its statuses, the index the list reads in key order (`(project_id, status,
 * requested_at DESC, walk_seq DESC)`) and the key index a read of one request seeks.
 */
const REQUEST_LISTS = {
  report_synthesis_requests: {
    spec: SYNTHESIS_REQUESTS_BY_REQUESTED,
    columns: `r.id, r.idempotency_key, r.scope_type, r.project_id, r.period, r.range_from, r.range_to, r.time_zone,
      r.calendar_json, r.calendar_key, r.status, r.requested_at, r.started_at, r.completed_at, r.failure_reason,
      r.source_session_ids_json, r.walk_seq`,
    counted: `r.id, r.idempotency_key, r.scope_type, r.project_id, r.period, r.range_from, r.range_to, r.time_zone,
      r.calendar_key, r.status, r.requested_at, r.started_at, r.completed_at, r.failure_reason,
      json_array_length(r.source_session_ids_json) AS source_session_count, r.walk_seq`,
    statuses: REPORT_SYNTHESIS_STATUSES,
    list: "idx_report_synthesis_requests_list",
    key: "sqlite_autoindex_report_synthesis_requests_1",
  },
  metadata_backfill_requests: {
    spec: BACKFILL_REQUESTS_BY_REQUESTED,
    columns: `r.id, r.idempotency_key, r.scope_type, r.project_id, r.status, r.requested_at, r.started_at,
      r.completed_at, r.failure_reason, r.source_session_ids_json, r.walk_seq`,
    counted: `r.id, r.idempotency_key, r.scope_type, r.project_id, r.status, r.requested_at, r.started_at,
      r.completed_at, r.failure_reason, json_array_length(r.source_session_ids_json) AS source_session_count,
      r.walk_seq`,
    statuses: METADATA_BACKFILL_REQUEST_STATUSES,
    list: "idx_metadata_backfill_requests_scope",
    key: "sqlite_autoindex_metadata_backfill_requests_1",
  },
} as const;

/** The statuses of a request an Agent still has to finish, both tables' (a context block lists only these). */
export const OPEN_REQUEST_STATUSES = ["pending", "processing"] as const;

/** What a request list reads: its project, status and request filters, and the checks on each row it finds. */
export interface RequestListScope {
  /** A project the caller checked; without it, the requests of every tracked project and those of no project. */
  readonly projectId?: string;
  /** With `projectId`: also the requests of no project, which a context block of that project shows. */
  readonly withNoProject?: boolean;
  readonly status?: string;
  /** In place of `status`: several statuses, one partition each (a context block's open requests). */
  readonly statuses?: readonly string[];
  readonly requestId?: string;
  /** Read the count of each request's source Sessions in place of their IDs (`REQUEST_LISTS`). */
  readonly counted?: boolean;
  /** Conditions on each row the walk finds (the scope type, a report's period and dates), with their parameters. */
  readonly checks: readonly string[];
  readonly checkParameters: readonly SQLInputValue[];
  /** The filter values the checks come from, which the cursor is bound to with the rest. */
  readonly checkFilter: Readonly<Record<string, CursorFilterValue>>;
}

type Partition = { readonly requestId: string } | { readonly projectId: string | null; readonly status: string };

/**
 * One page of a request table's list, newest request first. Known algorithm: keyset paging over a lazy k-way merge
 * (`runKeysetMerged`). Each partition is one seek of the list index in key order, one per (project, status) the filter
 * names: the project (with the requests of no project too for a context block) or,
 * unscoped, every tracked project and the requests of no project (an `all` scope); the status, the statuses given or
 * every status. Every other filter is a check on the row the seek found. A page reads its rows, its look-ahead row
 * and one head row per partition, and its budget cuts it as it is read: O(p log N + k) for p partitions, O(N + pages)
 * for the whole list. A read of one request seeks its key instead. The cursor is bound to every filter.
 */
export function readRequestPage<Row extends RequestKeyRow>(
  db: DatabaseSync,
  table: keyof typeof REQUEST_LISTS,
  scope: RequestListScope,
  request: Pick<KeysetRequest<Row>, "cursor" | "limit" | "budget">,
): KeysetPage<Row> | KeysetRefusal {
  const list = REQUEST_LISTS[table];
  const projects: Array<string | null> = !scope.projectId
    ? [null, ...(db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map((row) => row.id)]
    : scope.withNoProject
      ? [scope.projectId, null]
      : [scope.projectId];
  const statuses: readonly string[] = scope.statuses ?? (scope.status ? [scope.status] : list.statuses);
  const partitions: Partition[] = scope.requestId
    ? [{ requestId: scope.requestId }]
    : projects.flatMap((projectId) => statuses.map((status) => ({ projectId, status })));
  const checks = scope.checks.map((check) => `AND ${check}`).join(" ");
  const filter = keysetFilterOf({
    projectId: scope.projectId,
    withNoProject: scope.withNoProject,
    status: scope.status,
    statuses: scope.statuses,
    requestId: scope.requestId,
    ...scope.checkFilter,
  });
  return runKeysetMerged<Row, Partition>(db, list.spec, { ...request, filter }, partitions, (plan, partition) => {
    const select = `SELECT ${scope.counted ? list.counted : list.columns}, ${PROJECT_NAME_SQL("r")} AS project_name`;
    if ("requestId" in partition) {
      const project = scope.projectId ? "r.project_id = ?" : `(r.project_id IS NULL OR ${TRACKED_PROJECT_SQL("r")})`;
      return {
        sql: `${select} FROM ${throughIndex(list.key, "r")}
              WHERE r.id = ? AND ${project} ${scope.status ? "AND r.status = ?" : ""} ${checks}
              ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
        parameters: [
          partition.requestId,
          ...(scope.projectId ? [scope.projectId] : []),
          ...(scope.status ? [scope.status] : []),
          ...scope.checkParameters,
          ...plan.whereParameters,
        ],
      };
    }
    return {
      sql: `${select} FROM ${throughIndex(list.list, "r")}
            WHERE r.project_id IS ? AND r.status = ? ${checks}
            ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [partition.projectId, partition.status, ...scope.checkParameters, ...plan.whereParameters],
    };
  });
}
