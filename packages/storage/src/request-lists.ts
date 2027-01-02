import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  KEYSET_CURSOR_SHAPES,
  METADATA_BACKFILL_REQUEST_STATUSES,
  REPORT_SYNTHESIS_STATUSES,
  type AnswerBudget,
  type CountedSources,
  type Unreadable,
} from "@work-intelligence/core";
import { BACKFILL_REQUESTS_PAGE_LIMIT, SYNTHESIS_REQUESTS_PAGE_LIMIT } from "@work-intelligence/schema";
import { throughIndex } from "./database-schema.js";
import type { CursorFilterValue } from "./query/cursor-codec.js";
import {
  firstPageTotal,
  keysetFilterOf,
  runKeysetMerged,
  type KeysetPage,
  type KeysetRefusal,
  type KeysetRequest,
  type KeysetSpec,
} from "./query/keyset.js";
import {
  idListJson,
  PROJECT_NAME_SQL,
  TRACKED_PROJECT_IDS_SQL,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import { prepared } from "./prepared-statements.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { storedCountSql } from "./stored-cell-sql.js";
import { CELLS } from "./stored-cells.js";
import { asMarkedAt, BACKFILL_REQUESTS, SYNTHESIS_REQUESTS, type AsMarked } from "./stalled-requests.js";

const UNREADABLE_SOURCES_NOTICE =
  "The saved list of this request's source Sessions cannot be read, so none of them is listed. This does not mean the request has no sources. Tell the user, who can cancel this request and make a new one.";

const SAVE_REFUSED_NOTICE =
  "Do not write anything for it: a save for this request is refused, because what it cites cannot be checked.";

/** What `source_session_count` of a counted row says: NULL where nobody can read the list. */
export const storedSourceCount = (row: {
  readonly source_session_count: number | null;
}): Pick<CountedSources<{ sourceSessionIds: string[] }>, "sourceSessionCount"> & Unreadable<"sourceSessionIds"> =>
  row.source_session_count === null
    ? { unreadable: ["sourceSessionIds"] }
    : { sourceSessionCount: row.source_session_count };

/** What the context of a request says where nobody can read its list, for the Agent to pass on. */
export const unreadableSourcesNotice = (request: Unreadable<"sourceSessionIds">): { notice?: string } =>
  request.unreadable ? { notice: UNREADABLE_SOURCES_NOTICE } : {};

/** The same for a request whose sources each save is checked against: said before the work is done, not after. */
export const unsavableSourcesNotice = (request: Unreadable<"sourceSessionIds">): { notice?: string } =>
  request.unreadable ? { notice: `${UNREADABLE_SOURCES_NOTICE} ${SAVE_REFUSED_NOTICE}` } : {};

/** The key of a request row: when it was requested and its `walk_seq` (migration 65). */
export interface RequestKeyRow {
  readonly id: string;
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
 * requested_at DESC, walk_seq DESC)`), the key index a read of one request seeks, and its queue.
 */
const REQUEST_LISTS = {
  report_synthesis_requests: {
    queue: SYNTHESIS_REQUESTS,
    spec: SYNTHESIS_REQUESTS_BY_REQUESTED,
    columns: `r.id, r.idempotency_key, r.scope_type, r.project_id, r.period, r.range_from, r.range_to, r.time_zone,
      r.calendar_json, r.calendar_key, r.status, r.requested_at, r.started_at, r.completed_at, r.failure_reason,
      r.source_session_ids_json, r.walk_seq`,
    counted: `r.id, r.idempotency_key, r.scope_type, r.project_id, r.period, r.range_from, r.range_to, r.time_zone,
      r.calendar_key, r.status, r.requested_at, r.started_at, r.completed_at, r.failure_reason,
      ${storedCountSql("r.source_session_ids_json", CELLS.report_synthesis_requests.source_session_ids_json)} AS source_session_count, r.walk_seq`,
    statuses: REPORT_SYNTHESIS_STATUSES,
    list: "idx_report_synthesis_requests_list",
    key: "sqlite_autoindex_report_synthesis_requests_1",
  },
  metadata_backfill_requests: {
    queue: BACKFILL_REQUESTS,
    spec: BACKFILL_REQUESTS_BY_REQUESTED,
    columns: `r.id, r.idempotency_key, r.scope_type, r.project_id, r.status, r.requested_at, r.started_at,
      r.completed_at, r.failure_reason, r.source_session_ids_json, r.walk_seq`,
    counted: `r.id, r.idempotency_key, r.scope_type, r.project_id, r.status, r.requested_at, r.started_at,
      r.completed_at, r.failure_reason, ${storedCountSql("r.source_session_ids_json", CELLS.metadata_backfill_requests.source_session_ids_json)} AS source_session_count,
      r.walk_seq`,
    statuses: METADATA_BACKFILL_REQUEST_STATUSES,
    list: "idx_metadata_backfill_requests_scope",
    key: "sqlite_autoindex_metadata_backfill_requests_1",
  },
} as const;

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

/** The requests of one stored status: with `stalled`, those still to be marked, or those that are not. */
interface StoredStatus {
  readonly status: string;
  readonly stalled?: boolean;
}

/**
 * Where the requests told as `status` are stored:
 *
 *   told(r) = failed if stalled(r), else stored(r)
 *   { r | told(r) = s } = { r | stored(r) = s ∧ ¬stalled(r) } ∪ (s = failed ? { r | stalled(r) } : ∅)
 *
 * With none stalled each status is where it is stored.
 */
function storedAs(status: string, stalled: ReadonlySet<string>): StoredStatus[] {
  if (stalled.size === 0) return [{ status }];
  if (status === "processing") return [{ status, stalled: false }];
  return status === "failed" ? [{ status }, { status: "processing", stalled: true }] : [{ status }];
}

type Partition = Partial<StoredStatus> & ({ readonly requestId: string } | { readonly projectId: string | null });

/**
 * One page of a request table's list, newest request first, as the list is once its stalled requests are marked
 * (`asMarkedAt`), of one snapshot. Known algorithm: keyset paging over a lazy k-way merge (`runKeysetMerged`). Each
 * partition is one seek of the list index in key order, one per (project, status) the filter
 * names: the project (with the requests of no project too for a context block) or,
 * unscoped, every tracked project and the requests of no project (an `all` scope); the status, the statuses given or
 * every status. Every other filter is a check on the row the seek found. A page reads its rows, its look-ahead row
 * and one head row per partition, and its budget cuts it as it is read: O(p log N + k) for p partitions, O(N + pages)
 * for the whole list, and the processing rows passed over while some of them are still to be marked. A read of one
 * request seeks its key instead. The cursor is bound to every filter.
 */
export function readRequestPage<Row extends RequestKeyRow>(
  db: DatabaseSync,
  table: keyof typeof REQUEST_LISTS,
  scope: RequestListScope,
  request: Pick<KeysetRequest<Row>, "cursor" | "limit" | "budget">,
): KeysetPage<Row> | KeysetRefusal {
  return runReadTransaction(db, () =>
    readMarkedPage(db, table, { ...scope, marked: markedFor(db, table, scope) }, request),
  );
}

/**
 * The Agent's page of the same list (`counted`), each row as `toRequest` gives it, cut by its answer's budget when one
 * is given. The first page carries the exact total: the page, the total and the stalled requests are of one snapshot.
 */
export function readAgentRequestPage<Row extends RequestKeyRow, Request>(
  db: DatabaseSync,
  table: keyof typeof REQUEST_LISTS,
  scope: RequestListScope,
  {
    cursor,
    limit,
    budget,
    toRequest,
  }: { cursor?: string; limit?: number; budget?: AnswerBudget<Request>; toRequest: (row: Row) => Request },
): (KeysetPage<Request> & { total?: number }) | KeysetRefusal {
  return runReadTransaction(db, () => {
    const marked = markedFor(db, table, scope);
    const rowBudget = budget && {
      capacity: budget.capacity - budget.frame({}),
      weigh: (row: Row) => budget.weigh(toRequest(row)),
    };
    const page = readMarkedPage<Row>(
      db,
      table,
      { ...scope, counted: true, marked },
      {
        cursor,
        limit,
        ...(rowBudget ? { budget: rowBudget } : {}),
      },
    );
    if ("outcome" in page) return page;
    const total = firstPageTotal(cursor, page, () => countRequests(db, table, scope, marked.stalled));
    return { items: page.items.map(toRequest), completeness: page.completeness, ...total };
  });
}

/** The stalled requests a list has to tell as failed. */
function markedFor(db: DatabaseSync, table: keyof typeof REQUEST_LISTS, scope: RequestListScope): AsMarked {
  return asMarkedAt(db, REQUEST_LISTS[table].queue, {
    projectId: scope.withNoProject ? undefined : scope.projectId,
  });
}

/** A page of the list with its rows as marking leaves them. */
function readMarkedPage<Row extends RequestKeyRow>(
  db: DatabaseSync,
  table: keyof typeof REQUEST_LISTS,
  { marked, ...scope }: RequestListScope & { marked: AsMarked },
  { budget, ...request }: Pick<KeysetRequest<Row>, "cursor" | "limit" | "budget">,
): KeysetPage<Row> | KeysetRefusal {
  const page = readMergedPage<Row>(db, table, scope, marked.stalled, {
    ...request,
    ...(budget ? { budget: { ...budget, weigh: (row: Row) => budget.weigh(marked.row(row)) } } : {}),
  });
  return "outcome" in page ? page : { ...page, items: page.items.map(marked.row) };
}

/** The exact number of requests of the list: the partitions are disjoint, so the sum of theirs, O(the requests counted). */
function countRequests(
  db: DatabaseSync,
  table: keyof typeof REQUEST_LISTS,
  scope: RequestListScope,
  stalled: ReadonlySet<string>,
): number {
  const sourceOf = partitionSource(table, scope, stalled);
  return partitionsOf(db, table, scope, stalled).reduce((sum, partition) => {
    const { sql, parameters } = sourceOf(partition);
    return sum + (prepared(db, `SELECT COUNT(*) AS count ${sql}`).get(...parameters) as { count: number }).count;
  }, 0);
}

/** The partitions a list's filter names, each status where its requests are stored. */
function partitionsOf(
  db: DatabaseSync,
  table: keyof typeof REQUEST_LISTS,
  { projectId, withNoProject, status, statuses, requestId }: RequestListScope,
  stalled: ReadonlySet<string>,
): Partition[] {
  if (requestId) {
    return status ? storedAs(status, stalled).map((stored) => ({ requestId, ...stored })) : [{ requestId }];
  }
  const projects: Array<string | null> = !projectId
    ? [null, ...(db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map((row) => row.id)]
    : withNoProject
      ? [projectId, null]
      : [projectId];
  const told: readonly string[] = statuses ?? (status ? [status] : REQUEST_LISTS[table].statuses);
  const stored = told.flatMap((one) => storedAs(one, stalled));
  return projects.flatMap((project) => stored.map((one) => ({ projectId: project, ...one })));
}

/** The rows of one partition that meet the list's checks, as the FROM and WHERE of a statement that reads them. */
function partitionSource(
  table: keyof typeof REQUEST_LISTS,
  scope: RequestListScope,
  stalled: ReadonlySet<string>,
): (partition: Partition) => { sql: string; parameters: SQLInputValue[] } {
  const list = REQUEST_LISTS[table];
  const stalledIds = idListJson(stalled);
  const checks = scope.checks.map((check) => `AND ${check}`).join(" ");
  return (partition) => {
    const { status, stalled: ofStalled } = partition;
    const told = [
      ...(status === undefined ? [] : ["AND r.status = ?"]),
      ...(ofStalled === undefined ? [] : [`AND r.id ${ofStalled ? "" : "NOT"} IN (SELECT value FROM json_each(?))`]),
    ].join(" ");
    const parameters = [
      ...(status === undefined ? [] : [status]),
      ...(ofStalled === undefined ? [] : [stalledIds]),
      ...scope.checkParameters,
    ];
    if ("requestId" in partition) {
      const project = scope.projectId ? "r.project_id = ?" : `(r.project_id IS NULL OR ${TRACKED_PROJECT_SQL("r")})`;
      return {
        sql: `FROM ${throughIndex(list.key, "r")} WHERE r.id = ? AND ${project} ${told} ${checks}`,
        parameters: [partition.requestId, ...(scope.projectId ? [scope.projectId] : []), ...parameters],
      };
    }
    return {
      sql: `FROM ${throughIndex(list.list, "r")} WHERE r.project_id IS ? ${told} ${checks}`,
      parameters: [partition.projectId, ...parameters],
    };
  };
}

/** The page of the rows as they are stored. */
function readMergedPage<Row extends RequestKeyRow>(
  db: DatabaseSync,
  table: keyof typeof REQUEST_LISTS,
  scope: RequestListScope,
  stalled: ReadonlySet<string>,
  request: Pick<KeysetRequest<Row>, "cursor" | "limit" | "budget">,
): KeysetPage<Row> | KeysetRefusal {
  const list = REQUEST_LISTS[table];
  const filter = keysetFilterOf({
    projectId: scope.projectId,
    withNoProject: scope.withNoProject,
    status: scope.status,
    statuses: scope.statuses,
    requestId: scope.requestId,
    ...scope.checkFilter,
  });
  const partitions = partitionsOf(db, table, scope, stalled);
  const sourceOf = partitionSource(table, scope, stalled);
  const select = `SELECT ${scope.counted ? list.counted : list.columns}, ${PROJECT_NAME_SQL("r")} AS project_name`;
  return runKeysetMerged<Row, Partition>(db, list.spec, { ...request, filter }, partitions, (plan, partition) => {
    const { sql, parameters } = sourceOf(partition);
    return {
      sql: `${select} ${sql} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [...parameters, ...plan.whereParameters],
    };
  });
}
