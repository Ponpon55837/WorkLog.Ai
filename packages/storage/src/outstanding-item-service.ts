import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  BatchUpdateOutstandingItemStatusInput,
  BatchUpdateOutstandingItemStatusResult,
  FinalizeSessionInput,
  ListOutstandingItemWalkInput,
  ListOutstandingItemsInput,
  NextStepStatus,
  OutstandingItem,
  OutstandingItemClosedBy,
  OutstandingItemEventSource,
  OutstandingItemIdsResult,
  OutstandingItemListQueryResult,
  OutstandingItemWalkResult,
  OutstandingItemRejectionCode,
  OutstandingItemRejectionReason,
  OutstandingItemSyncSummary,
  ResolveOutstandingItemsInput,
  ResolveOutstandingItemsResult,
  OutstandingItemStatus,
  PolicyDecision,
  ScanCompleteness,
  UpdateOutstandingItemStatusResult,
} from "@work-intelligence/core";
import {
  CALENDAR_RANGE_RULES,
  COMPLETE,
  isCalendarRangeIssue,
  MAX_OUTSTANDING_ITEM_BATCH_SIZE,
  OUTSTANDING_ITEM_STATUSES,
  readingZone,
  resolveCalendarRange,
  type CalendarRange,
  type OutstandingItemListResult,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import {
  compareBinary,
  identifiersIn,
  issueSpansIn,
  rankRelatedPendingWithin,
  RELATED_PENDING_UNIT_LIMIT,
  sharesIdentifier,
  spansOverlap,
  type RelatedPendingCandidate,
} from "./outstanding-item-relevance.js";
import { advancedAtSql } from "./version-rank.js";
import { MAX_STORED_CHANGED_FILES_JSON_BYTES } from "./applies-to-match.js";
import { pairRewordedItems } from "./outstanding-item-matching.js";
import {
  applyMembership,
  closedByLeaving,
  listItems,
  membership,
  rankListed,
  type MemberRow,
  readAsStored,
} from "./outstanding-item-membership.js";
import { normalizePath, parseQueryWords } from "./search-text.js";
import { rangeClauses, rangeFilterValue } from "./query/calendar-range.js";
import { createPageInfo } from "./pagination.js";
import type { CursorFilterValue } from "./query/cursor-codec.js";
import { mergeInKeyOrder, runKeysetMerged } from "./query/keyset.js";
import { throughIndex } from "./database-schema.js";
import { OPEN_CLEANUP_REQUEST, OPEN_CLEANUP_SNAPSHOTS } from "./outstanding-cleanup-requests.js";
import {
  byIdList,
  idListJson,
  perTrackedProjectRow,
  PROJECT_NAME_SQL,
  SESSION_COLUMN_SQL,
  TRACKED_PROJECT_IDS_SQL,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import { firstPageTotal } from "./query/bounded-total.js";
import { EXAMINED_ROW_LIMIT } from "./query/examined-rows.js";
import {
  OUTSTANDING_BY_SESSION,
  OUTSTANDING_BY_WALK,
  type OutstandingKeyRow,
  type WalkKeyRow,
} from "./query/keyset-specs.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";
import { windowHit, windowScan } from "./query/scan-window.js";
import { refusal } from "./policy-helper.js";

export interface OutstandingItemFocus {
  projectId?: string;
  task?: string;
  paths?: readonly string[];
  sourceSessionIds?: readonly string[];
  excludeSourceSessionId?: string;
  excludeItemIds?: readonly string[];
  identifierText?: string;
  nextSteps?: readonly string[];
}

export type RelatedPendingItem = OutstandingItem & { possiblyDone?: true; possibleDuplicateOf?: number };

type OutstandingItemRow = {
  id: string;
  source_session_id: string;
  project_id: string;
  project_name: string;
  source_session_title: string;
  source_session_completed_at: string;
  position: number;
  text: string;
  status: OutstandingItemStatus;
  closed_by?: OutstandingItemClosedBy | null;
  created_at: string;
  updated_at: string;
};

/** A row of the walk: the item's columns (the IDs projection reads only `id`) and its key. */
type WalkedItemRow = OutstandingItemRow & WalkKeyRow;
type SessionOrderedItemRow = OutstandingItemRow & OutstandingKeyRow;

type OutstandingWarnings = NonNullable<
  Extract<ResolveOutstandingItemsResult, { outcome: "outstanding_items_resolved" }>["outstandingItemWarnings"]
>;

const HELD_BY_CLEANUP_HINT =
  "held_by_cleanup 的項目由 reasons[].requestId 指向的整理請求保護：請在該請求內用 work_submit_outstanding_cleanup_proposals 提交 completed 判定（證據 Session 可以是請求開立後完成的），不要先把所有項目標為已檢查；或請使用者取消該請求。";
const FINALIZE_WARNING_MESSAGE = "部分指定項目無效、已處理、跨專案或正在整理待審，因此未標記完成或不再需要，維持原狀。";

const NEXT_STEPS_REWRITE_MESSAGE =
  "這些項目已從 nextSteps 移除，狀態為 not_needed；若其實已完成，應在同一次 finalize 列入 resolvedOutstandingItemIds。";

interface RejectedRequest {
  unresolvedIds: readonly string[];
  unsupersededIds: readonly string[];
  ambiguous: ReadonlySet<string>;
  hasNextSteps: boolean;
  later?: { actorSessionId: string; actorCompletedAt: string };
}

type RejectionRow = {
  id: string;
  project_id: string;
  status: OutstandingItemStatus;
  source_session_id: string;
  source_voided_at: string | null;
  source_completed_at: string | null;
  held_request_id: string | null;
};

type RelatedPendingRow = OutstandingItemRow & RelatedPendingCandidate;

interface OutstandingItemDependencies {
  checkProjectById(projectId: string): PolicyDecision;
  checkProjectRoot(projectRoot: string): PolicyDecision;
}

const RELATED_PENDING_LIMIT = 5;
const MAX_LEADING_DUPLICATES = 3;
/** About 45 times the largest real project's pending items. */
const RELATED_PENDING_CANDIDATE_LIMIT = 2_000;
const RELATED_PENDING_WINDOW_ID = "outstanding.relatedPending";

/** Web edits record the Session as actor but are a person's decision, so only source = 'agent' counts as the Session. A nextSteps removal by the source Session is always not_needed; its own later completion is a resolve like any other Session's. */
const CLOSED_BY_SQL = `CASE WHEN i.status = 'pending' THEN NULL ELSE (
  SELECT CASE
    WHEN e.cleanup_proposal_id IS NOT NULL THEN 'cleanup_review'
    WHEN e.source = 'migration' THEN 'migration'
    WHEN e.source = 'agent' AND e.actor_session_id IS i.source_session_id AND e.to_status = 'not_needed' THEN 'source_session'
    WHEN e.source = 'agent' THEN 'later_session'
    ELSE 'user' END
  FROM outstanding_item_events e
  WHERE e.item_id = i.id AND e.to_status = i.status
  ORDER BY e.created_at DESC, e.id DESC LIMIT 1) END`;

export function nextStepsRewrite(notNeededIds: string[]): { notNeededIds: string[]; message: string } {
  return { notNeededIds, message: NEXT_STEPS_REWRITE_MESSAGE };
}

const FULL_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_ARGUMENT_NAMES = {
  resolved: "resolvedOutstandingItemIds",
  superseded: "supersededOutstandingItemIds",
} as const;

function heldHint(reasons: readonly OutstandingItemRejectionReason[]): { hint?: string } {
  return reasons.some((reason) => reason.code === "held_by_cleanup") ? { hint: HELD_BY_CLEANUP_HINT } : {};
}

/** Ids shown shortened elsewhere never match; resolving prefixes would change which item a write touches. */
function shortIdHint(reasons: readonly OutstandingItemRejectionReason[]): { hint?: string } {
  const failed = reasons.filter((reason) => reason.code === "not_found" && !FULL_ID_PATTERN.test(reason.id));
  if (failed.length === 0) return {};
  const lists = [...new Set(failed.map((reason) => LIST_ARGUMENT_NAMES[reason.list]))].join(" and ");
  return {
    hint: `Not found in ${lists}: ${failed.map((reason) => reason.id).join(", ")}. Pass the full item id (UUID); short prefixes are not resolved.`,
  };
}

function joinHints(...parts: Array<{ hint?: string }>): { hint?: string } {
  const hints = parts.flatMap((part) => (part.hint ? [part.hint] : []));
  return hints.length > 0 ? { hint: hints.join(" ") } : {};
}

function notFoundSourceSession(
  sourceSessionId: string,
): Extract<OutstandingItemListQueryResult, { outcome: "not_found" }> {
  return {
    outcome: "not_found",
    argument: "sourceSessionId",
    sourceSessionId,
    ...(FULL_ID_PATTERN.test(sourceSessionId)
      ? {}
      : { hint: "sourceSessionId was not found. Pass the full session id (UUID); short prefixes are not resolved." }),
  };
}

function notFoundSession(sessionId: string): ResolveOutstandingItemsResult {
  return {
    outcome: "not_found",
    sessionId,
    argument: "sessionId",
    ...(FULL_ID_PATTERN.test(sessionId)
      ? {}
      : { hint: "sessionId was not found. Pass the full session id (UUID); short prefixes are not resolved." }),
  };
}

function toOutstandingItem(row: OutstandingItemRow): OutstandingItem {
  return {
    id: row.id,
    sourceSessionId: row.source_session_id,
    projectId: row.project_id,
    projectName: row.project_name,
    sourceSessionTitle: row.source_session_title,
    sourceSessionCompletedAt: row.source_session_completed_at,
    position: row.position,
    text: row.text,
    status: row.status,
    ...(row.closed_by ? { closedBy: row.closed_by } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The item columns a row maps (`OutstandingItemRow` less what a statement adds), named so that a column added later does not widen any read. */
const ITEM_ROW_COLUMNS = [
  "id",
  "source_session_id",
  "project_id",
  "position",
  "text",
  "status",
  "created_at",
  "updated_at",
] as const satisfies readonly (keyof OutstandingItemRow)[];

function itemRowColumns(): string {
  return ITEM_ROW_COLUMNS.map((column) => `i.${column}`).join(", ");
}

function itemColumns(projectName: string, sessionColumn: (column: string) => string): string {
  return `${itemRowColumns()}, ${projectName} AS project_name, ${sessionColumn("title")} AS source_session_title,
                 ${sessionColumn("completed_at")} AS source_session_completed_at, ${CLOSED_BY_SQL} AS closed_by`;
}

/** A column of a Session the `sessions` walk passed, read by key for the rows it returns, not carried by every Session. */
function WALKED_SESSION_SQL(column: string): string {
  return column === "title" ? SESSION_COLUMN_SQL("s", "title", "id") : `s.${column}`;
}

/** The columns of a `key` or `tracked` walk, which read each item's project row once per project or item. */
const ITEM_COLUMNS = itemColumns("tracked_project.name", (column) => `s.${column}`);

/** The display order of items: their Sessions newest first, then position. */
const ITEM_ORDER_SQL = "ORDER BY s.completed_at DESC, s.walk_seq DESC, i.position ASC, i.id ASC";

/** The display order of `relatedPending`'s candidates: newest Session first (time, then ID), then position, then ID. */
function compareForDisplay(
  a: Pick<RelatedPendingRow, "source_session_completed_at" | "source_session_id" | "position" | "id">,
  b: Pick<RelatedPendingRow, "source_session_completed_at" | "source_session_id" | "position" | "id">,
): number {
  return (
    compareBinary(b.source_session_completed_at, a.source_session_completed_at) ||
    compareBinary(b.source_session_id, a.source_session_id) ||
    a.position - b.position ||
    compareBinary(a.id, b.id)
  );
}

/** The display order of one source Session's items. */
const SESSION_ITEM_ORDER_SQL = "ORDER BY i.position ASC, i.id ASC";

/**
 * An item index read by itself: one project's items of one status, by Session for a count or by walk order for the walk,
 * or one source Session's items (`idx_outstanding_items_session`), whose cost is that Session's items.
 */
type ItemWalkIndex =
  | "idx_outstanding_items_project_status"
  | "idx_outstanding_items_project_status_walk"
  | "idx_outstanding_items_session";

/**
 * Which index the read walks. `key` reads the items of an id list (bound to `idListJson`) through the primary key,
 * each checked against the tracked projects. `tracked` walks the items of one status across the tracked projects: the
 * tracked project ids drive one seek of the status index each (`perTrackedProjectRow`), cost the matching items, plus
 * a sort for a list. Both read the item's project row by its key
 * (alias `tracked_project`: per item for `key`, which checks its status, once per project for `tracked`) for the
 * project's name, and join each item's Session by its full key: the bound list is the outer loop, which has no statistics, and SQLite builds a Bloom filter on a later loop only
 * when every loop before it has statistics. The Session's project key is the item's as an expression
 * (`+i.project_id`, as `projectIds` explains). An item index walks one project's items of the status, a project its caller
 * already found tracked, and checks each item's Session by its key in a scalar subquery of its own (`sessionWhere`
 * holds the Session conditions): joined after the item index, the statistics could make SQLite build a Bloom filter
 * over every Session first.
 * `sessions` walks the source Sessions as the outer loop, in the order of one project's live-Session index, so a list in
 * Session order stops at its LIMIT instead of sorting every matching item; its cost is the Sessions walked, so a status
 * that few items have walks more of them. The walk is a subquery of its own, with the Session conditions
 * (`sessionWhere`) and the project id as its first parameter; each side matches the project on its own: with
 * `i.project_id = s.project_id` the planner statistics chose which side of that equality seeks the item index and
 * which one is checked per item. Its `LIMIT -1` keeps SQLite from flattening it into the join, so it runs as a
 * co-routine whose rows carry no statistics, and SQLite puts a Bloom filter on a join's table only when every table
 * before it has statistics: joined directly, a fresh count of Sessions beside an old one of items made SQLite walk
 * every item of the project and status into a Bloom filter before the first Session. Handing each Session over costs
 * a few VM steps more per Session walked, so the walk carries only the key and order columns, and a returned row
 * reads its Session's title by key (`WALKED_SESSION_SQL`). `projects` is joined only by its key, at a place the
 * CROSS JOINs fix after a JSON list (docs/architecture.md, "資料庫沒有規劃器統計").
 */
function baseSelect(
  where: string,
  columns = ITEM_COLUMNS,
  walk: "key" | "tracked" | "sessions" | ItemWalkIndex = "key",
  sessionWhere = "",
): string {
  if (walk === "sessions") {
    return `SELECT ${columns}
          FROM (SELECT s.id, s.completed_at, s.walk_seq
              FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
              WHERE s.project_id = ? AND s.voided_at IS NULL ${sessionWhere}
              ORDER BY s.completed_at DESC, s.walk_seq DESC
              LIMIT -1) s
          CROSS JOIN ${throughIndex("idx_outstanding_items_project_status", "i")} ON i.source_session_id = s.id
          WHERE 1 ${where}`;
  }
  if (walk === "key" || walk === "tracked") {
    return `SELECT ${columns}
          FROM ${
            walk === "key"
              ? `${byIdList("sqlite_autoindex_outstanding_items_1", "i")} ON i.id = ids.value
                 CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "tracked_project")}
                   ON tracked_project.id = i.project_id`
              : perTrackedProjectRow("idx_outstanding_items_project_status", "i")
          }
          CROSS JOIN ${throughIndex("idx_sessions_id_project", "s")}
            ON s.id = i.source_session_id AND s.project_id = +i.project_id
          WHERE s.voided_at IS NULL ${walk === "key" ? "AND tracked_project.status = 'tracked'" : ""} ${where} ${sessionWhere}`;
  }
  return `SELECT ${columns}
          FROM ${throughIndex(walk, "i")}
          WHERE 1 ${where}
            AND (SELECT 1 FROM ${throughIndex("idx_sessions_id_project", "s")}
              WHERE s.id = i.source_session_id AND s.project_id = i.project_id AND s.voided_at IS NULL ${sessionWhere}) = 1`;
}

/**
 * One project's items of one status in display order: the Sessions that have one (`item_sessions`, live by definition)
 * in their order, then the items of each in their position, both from an index, so a page stops at its LIMIT however rare
 * the status is. Bound: the source Session when it is named, the project and the status, then the project and the status.
 */
function sessionOrderedItems(sourceSession: boolean, project = "?"): string {
  return `${throughIndex(sourceSession ? "sqlite_autoindex_item_sessions_1" : "idx_item_sessions_order", "o")}
          CROSS JOIN ${throughIndex("idx_outstanding_items_project_status", "i")} ON i.source_session_id = o.session_id
          WHERE ${sourceSession ? "o.session_id = ? AND" : ""} o.project_id = ${project} AND o.status = ?
            AND i.project_id = ${project} AND i.status = ?`;
}

/** The parameters of a `sessions` walk: its own conditions first, the project id leading them (`baseSelect`). */
function sessionsParameters(scope: {
  projectId?: string;
  sessionParams: Array<string | number>;
  itemParams: Array<string | number>;
}): Array<string | number> {
  return scope.projectId === undefined ? [] : [scope.projectId, ...scope.sessionParams, ...scope.itemParams];
}

function appendEvent(
  db: DatabaseSync,
  itemId: string,
  projectId: string,
  fromStatus: OutstandingItemStatus | null,
  toStatus: OutstandingItemStatus,
  source: OutstandingItemEventSource,
  actorSessionId: string | undefined,
  createdAt: string,
): void {
  db.prepare(
    `INSERT INTO outstanding_item_events
       (id, item_id, project_id, from_status, to_status, source, actor_session_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), itemId, projectId, fromStatus, toStatus, source, actorSessionId ?? null, createdAt);
}

export class OutstandingItemService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: OutstandingItemDependencies,
  ) {}

  /** The tracked project, status, closer and date filter that `list` and `walk` share. */
  private resolveScope(input: Omit<ListOutstandingItemsInput, "page" | "pageSize">):
    | {
        where: string;
        itemWhere: string;
        /** `itemWhere` without the project: the conditions of one project's items once the project is bound. */
        statusWhere: string;
        sessionWhere: string;
        params: Array<string | number>;
        itemParams: Array<string | number>;
        sourceSessionId?: string;
        statusParams: Array<string | number>;
        sessionParams: Array<string | number>;
        projectId?: string;
        project?: { id: string; name: string };
        range?: CalendarRange;
      }
    | Exclude<OutstandingItemListQueryResult, OutstandingItemListResult> {
    const range =
      input.from || input.to
        ? resolveCalendarRange(input, readingZone(input.timeZone), CALENDAR_RANGE_RULES.open)
        : undefined;
    if (range && isCalendarRangeIssue(range)) return range;
    let projectId = input.projectId;
    let project: { id: string; name: string } | undefined;
    if (input.projectRoot) {
      const policy = this.dependencies.checkProjectRoot(input.projectRoot);
      if (!policy.allowed || !policy.project) {
        return refusal(policy, { projectRoot: policy.canonicalRoot });
      }
      if (projectId && projectId !== policy.project.id) {
        return refusal(
          { projectStatus: "tracked", reason: "Project root and id do not identify the same tracked project." },
          { projectRoot: policy.canonicalRoot, projectId },
        );
      }
      projectId = policy.project.id;
      project = { id: policy.project.id, name: policy.project.name };
    } else if (projectId) {
      const policy = this.dependencies.checkProjectById(projectId);
      if (!policy.allowed || !policy.project) {
        return refusal(policy, { projectId });
      }
      project = { id: policy.project.id, name: policy.project.name };
    }
    const sourceSessionId = input.sourceSessionId;
    if (sourceSessionId !== undefined) {
      const source = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(sourceSessionId) as
        { project_id: string } | undefined;
      if (!source || (projectId !== undefined && source.project_id !== projectId))
        return notFoundSourceSession(sourceSessionId);
      if (projectId === undefined) {
        // The Session names the project, which passes the same gate as a given one.
        const policy = this.dependencies.checkProjectById(source.project_id);
        if (!policy.allowed || !policy.project) return refusal(policy, { projectId: source.project_id });
        projectId = source.project_id;
        project = { id: policy.project.id, name: policy.project.name };
      }
    }
    const status = input.status ?? "pending";
    const closedBy = [...new Set(input.closedBy ?? [])];
    const completed = rangeClauses("s.completed_at", range);
    const statusWhere = `${sourceSessionId === undefined ? "" : "AND i.source_session_id = ?"} AND i.status = ?
      ${closedBy.length ? `AND (${CLOSED_BY_SQL}) IN (SELECT value FROM json_each(?))` : ""}`;
    const itemWhere = `${projectId ? "AND i.project_id = ?" : ""} ${statusWhere}`;
    const sessionWhere = completed.clauses.map((clause) => `AND ${clause}`).join(" ");
    const statusParams = [
      ...(sourceSessionId === undefined ? [] : [sourceSessionId]),
      status,
      ...(closedBy.length ? [JSON.stringify(closedBy)] : []),
    ];
    const itemParams = [...(projectId ? [projectId] : []), ...statusParams];
    return {
      where: `${itemWhere} ${sessionWhere}`,
      itemWhere,
      statusWhere,
      sessionWhere,
      params: [...itemParams, ...completed.parameters],
      itemParams,
      statusParams,
      sessionParams: completed.parameters,
      ...(projectId ? { projectId } : {}),
      ...(project ? { project } : {}),
      ...(sourceSessionId === undefined ? {} : { sourceSessionId }),
      ...(range ? { range } : {}),
    };
  }

  /**
   * The exact number of items the scope matches: one project's count walks what its filter bounds, the Sessions of a
   * completion range or else the project's items of the status (one index range each); across projects it walks the
   * items of the status of each tracked project; with a source Session, that Session's items. O(matching items).
   */
  private countMatching(
    scope: Exclude<ReturnType<OutstandingItemService["resolveScope"]>, { outcome: string }>,
  ): number {
    const countWalk = scope.sourceSessionId
      ? "idx_outstanding_items_session"
      : !scope.projectId
        ? "tracked"
        : scope.range
          ? "sessions"
          : "idx_outstanding_items_project_status";
    return (
      this.db
        .prepare(baseSelect(scope.itemWhere, "COUNT(*) AS count", countWalk, scope.sessionWhere))
        .get(...(countWalk === "sessions" ? sessionsParameters(scope) : scope.params)) as { count: number }
    ).count;
  }

  /**
   * The items a person reads, newest Session first (`OUTSTANDING_BY_SESSION`), by the same cursor paging as `walk`. The
   * completion range is the key's own range; who closed an item is read from its events, so that filter alone is a test
   * on each row and bounds what a page examines (`KeysetTests`).
   */
  private sessionOrderedPage(
    input: ListOutstandingItemWalkInput,
    scope: Exclude<ReturnType<OutstandingItemService["resolveScope"]>, { outcome: string }>,
    filter: Record<string, CursorFilterValue>,
    projects: readonly string[],
  ) {
    const status = input.status ?? "pending";
    const closedBy = new Set(input.closedBy ?? []);
    const from = sessionOrderedItems(scope.sourceSessionId !== undefined);
    const bind = (projectId: string) => [
      ...(scope.sourceSessionId === undefined ? [] : [scope.sourceSessionId]),
      projectId,
      status,
      projectId,
      status,
    ];
    const completed = rangeClauses("o.completed_at", scope.range);
    const page = runKeysetMerged<SessionOrderedItemRow, string>(
      this.db,
      OUTSTANDING_BY_SESSION,
      {
        cursor: input.cursor,
        limit: input.limit,
        filter,
        range: { from: scope.range?.start, before: scope.range?.end },
        ...(closedBy.size > 0
          ? {
              tests: {
                limit: EXAMINED_ROW_LIMIT,
                listed: (row) => Boolean(row.closed_by && closedBy.has(row.closed_by)),
              },
            }
          : {}),
      },
      projects,
      (plan, projectId) => ({
        sql: `SELECT ${itemColumns(PROJECT_NAME_SQL("i"), (column) =>
          column === "title" ? SESSION_COLUMN_SQL("i", "title", "source_session_id") : `o.${column}`,
        )}, o.walk_seq AS session_walk_seq, i.walk_seq AS walk_seq
              FROM ${from} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
        parameters: [...bind(projectId), ...plan.whereParameters],
      }),
    );
    if ("outcome" in page || input.cursor !== undefined) return { page };
    const listed = closedBy.size > 0 ? `(${CLOSED_BY_SQL}) IN (SELECT value FROM json_each(?)) IS TRUE` : "1";
    const total = firstPageTotal(this.db, page, {
      sql: `SELECT ${listed} AS listed FROM json_each(?) p CROSS JOIN ${sessionOrderedItems(scope.sourceSessionId !== undefined, "p.value")}
            ${completed.clauses.map((clause) => `AND ${clause}`).join(" ")}`,
      parameters: [
        ...(closedBy.size > 0 ? [JSON.stringify([...closedBy])] : []),
        JSON.stringify(projects),
        ...(scope.sourceSessionId === undefined ? [] : [scope.sourceSessionId]),
        status,
        status,
        ...completed.parameters,
      ],
    });
    return { page, total };
  }

  public list(input: ListOutstandingItemsInput = {}): OutstandingItemListQueryResult {
    const scope = this.resolveScope(input);
    if ("outcome" in scope) return scope;
    const { params } = scope;
    const sessionsParams = sessionsParameters(scope);
    const total = this.countMatching(scope);
    const pageInfo = createPageInfo(input.page, input.pageSize, total, 100);
    // One project's list walks its Sessions in display order. Across projects that walk would pass every Session of
    // every project before a rare status filled a page, so that list sorts the items of the status (Phase 3 moves the
    // order key onto the item).
    // A source Session's items are read from its index, in their position: they share one Session's order.
    const read = scope.sourceSessionId
      ? {
          sql: `${baseSelect(
            scope.itemWhere,
            itemColumns("?", (column) => SESSION_COLUMN_SQL("i", column, "source_session_id")),
            "idx_outstanding_items_session",
            scope.sessionWhere,
          )} ${SESSION_ITEM_ORDER_SQL}`,
          parameters: [scope.project!.name, ...params],
        }
      : scope.project
        ? {
            sql: `${baseSelect(scope.itemWhere, itemColumns("?", WALKED_SESSION_SQL), "sessions", scope.sessionWhere)} ${ITEM_ORDER_SQL}`,
            parameters: [scope.project.name, ...sessionsParams],
          }
        : {
            sql: `${baseSelect(scope.itemWhere, ITEM_COLUMNS, "tracked", scope.sessionWhere)} ${ITEM_ORDER_SQL}`,
            parameters: params,
          };
    const rows = this.db
      .prepare(`${read.sql} LIMIT ? OFFSET ?`)
      .all(...read.parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize) as OutstandingItemRow[];
    return {
      outcome: "outstanding_items",
      items: rows.map(toOutstandingItem),
      pageInfo,
      ...(scope.range ? { timeZone: scope.range.timeZone } : {}),
    };
  }

  /**
   * The items that matched throughout a walk, each exactly once, in `walk_seq` order (keyset paging): `walk_seq` is
   * assigned at insert and no write changes it, so completing, reopening or importing items between two pages cannot
   * move a matching item across the cursor. One walk with two projections: the IDs of a select-all, or the items an
   * Agent reads, whose page is cut by its answer's budget (`takePage`, next-fit on the prefix) and whose first page
   * carries the exact total. Each project is read through `(project_id, status, walk_seq)`, and the projects of a read
   * across them are merged lazily, so a page reads its rows, its look-ahead row and one head row per project: O(log N + k)
   * per page, O(N + pages) for the whole walk; the total is O(matching items), on the first page only.
   */
  public walk(input: ListOutstandingItemWalkInput, projection: "ids"): OutstandingItemIdsResult;
  public walk(input: ListOutstandingItemWalkInput, projection: "items"): OutstandingItemWalkResult;
  public walk(
    input: ListOutstandingItemWalkInput,
    projection: "ids" | "items",
  ): OutstandingItemIdsResult | OutstandingItemWalkResult {
    const scope = this.resolveScope(input);
    if ("outcome" in scope) return scope;
    // The cursor is bound to the filter as resolved here: a root and its project id name the same walk.
    const filter: Record<string, CursorFilterValue> = {
      projectId: scope.projectId ?? null,
      status: input.status ?? "pending",
      closedBy: [...new Set(input.closedBy ?? [])],
      range: rangeFilterValue(scope.range) ?? null,
      sourceSessionId: scope.sourceSessionId ?? null,
    };
    if (input.order === "session" && projection === "items") {
      const projects = scope.projectId
        ? [scope.projectId]
        : (this.db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map((row) => row.id);
      const { page, total } = this.sessionOrderedPage(input, scope, filter, projects);
      if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
      return {
        outcome: "outstanding_items",
        ...(scope.project ? { project: scope.project } : {}),
        ...total,
        items: page.items.map(toOutstandingItem),
        completeness: page.completeness,
        ...(scope.range ? { timeZone: scope.range.timeZone } : {}),
      };
    }
    const items = projection === "items";
    // A cursor call continues the list alone; the total belongs to the first page.
    const total = items && input.cursor === undefined ? this.countMatching(scope) : undefined;
    const frame = { ...(scope.project ? { project: scope.project } : {}), ...(total === undefined ? {} : { total }) };
    const answer = items ? input.budget : undefined;
    const budget = answer && {
      capacity: answer.capacity - answer.frame(frame),
      weigh: (row: WalkedItemRow) => answer.weigh(toOutstandingItem(row)),
      ...(answer.exact
        ? { exact: (rows: readonly WalkedItemRow[]) => answer.exact!(rows.map(toOutstandingItem)) }
        : {}),
    };
    // One project's name is a constant of the statement, a parameter that binds before the others.
    const name = scope.project
      ? { sql: "?", parameters: [scope.project.name] }
      : { sql: PROJECT_NAME_SQL("i"), parameters: [] };
    const columns = items
      ? `${itemColumns(name.sql, (column) => SESSION_COLUMN_SQL("i", column, "source_session_id"))}, i.walk_seq AS walk_seq`
      : "i.id AS id, i.walk_seq AS walk_seq";
    const projects = scope.projectId
      ? [scope.projectId]
      : (this.db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map((row) => row.id);
    const page = runKeysetMerged<WalkedItemRow, string>(
      this.db,
      OUTSTANDING_BY_WALK,
      { cursor: input.cursor, limit: input.limit, filter, ...(budget ? { budget } : {}) },
      projects,
      (plan, projectId) => ({
        sql: `${baseSelect(
          `AND i.project_id = ? ${scope.statusWhere}`,
          columns,
          scope.sourceSessionId ? "idx_outstanding_items_session" : "idx_outstanding_items_project_status_walk",
          scope.sessionWhere,
        )} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
        parameters: [
          ...(items ? name.parameters : []),
          projectId,
          ...scope.statusParams,
          ...scope.sessionParams,
          ...plan.whereParameters,
        ],
      }),
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    const timeZone = scope.range ? { timeZone: scope.range.timeZone } : {};
    if (!items)
      return {
        outcome: "outstanding_item_ids",
        itemIds: page.items.map((row) => row.id),
        completeness: page.completeness,
        ...timeZone,
      };
    return {
      outcome: "outstanding_items",
      ...frame,
      items: page.items.map(toOutstandingItem),
      completeness: page.completeness,
      ...timeZone,
    };
  }

  public hasPending(projectId: string, excludeSourceSessionId?: string): boolean {
    const policy = this.dependencies.checkProjectById(projectId);
    if (!policy.allowed || !policy.project) return false;
    return Boolean(
      this.db
        .prepare(
          `${baseSelect(
            "AND i.project_id = ? AND i.status = 'pending' AND i.source_session_id <> ?",
            "i.id",
            "idx_outstanding_items_project_status",
          )} LIMIT 1`,
        )
        .get(projectId, excludeSourceSessionId ?? ""),
    );
  }

  public relatedPending(input: OutstandingItemFocus): {
    items: RelatedPendingItem[];
    total: number;
    completeness: ScanCompleteness;
  } {
    if (input.projectId) {
      const policy = this.dependencies.checkProjectById(input.projectId);
      if (!policy.allowed || !policy.project) return { items: [], total: 0, completeness: COMPLETE };
    }
    const terms = [...new Set(parseQueryWords((input.task ?? "").slice(0, 2_000)).flatMap((word) => word.terms))].slice(
      0,
      24,
    );
    const projects = input.paths?.length
      ? (this.db
          .prepare(
            `SELECT name, root_path AS rootPath FROM projects WHERE status = 'tracked' ${input.projectId ? "AND id = ?" : ""}`,
          )
          .all(...(input.projectId ? [input.projectId] : [])) as Array<{ name: string; rootPath: string }>)
      : [];
    const paths = [...new Set((input.paths ?? []).map((path) => normalizePath(path, projects)).filter(Boolean))].slice(
      0,
      20,
    );
    const sources = [...new Set(input.sourceSessionIds ?? [])].slice(0, 20);
    const excludedIds = [...new Set(input.excludeItemIds ?? [])];
    const identifiers = identifiersIn(input.identifierText ?? "");
    const nextStepSpans = (input.nextSteps ?? []).map(issueSpansIn);
    if (
      !terms.length &&
      !paths.length &&
      !sources.length &&
      identifiers.size === 0 &&
      !nextStepSpans.some((spans) => spans.length)
    )
      return { items: [], total: 0, completeness: COMPLETE };
    const window = this.newestPending(input, excludedIds, terms.length > 0);
    const read = window.slice(0, RELATED_PENDING_CANDIDATE_LIMIT).sort(compareForDisplay);
    // Read once per source Session: copied into every item row, 2,000 rows of a 200 KB list were 400 MB.
    const filesBySession = new Map<string, string | null>();
    if (paths.length > 0 && read.length > 0) {
      const rows = this.db
        .prepare(
          `SELECT s.id, CASE WHEN octet_length(s.changed_files_json) <= ${MAX_STORED_CHANGED_FILES_JSON_BYTES}
                           THEN s.changed_files_json END AS changed_files_json
           FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
        )
        .all(JSON.stringify([...new Set(read.map((row) => row.source_session_id))])) as Array<{
        id: string;
        changed_files_json: string | null;
      }>;
      for (const row of rows) filesBySession.set(row.id, row.changed_files_json);
    }
    const overBound = [...filesBySession.values()].some((json) => json === null);
    const scoring = read.map((row) => ({
      ...row,
      changed_files_json: filesBySession.get(row.source_session_id) ?? "[]",
    }));
    const { ranked, exhausted } = rankRelatedPendingWithin(
      scoring,
      { terms, paths, sources },
      RELATED_PENDING_UNIT_LIMIT,
    );
    const completeness =
      exhausted || overBound
        ? windowHit(RELATED_PENDING_WINDOW_ID, read.length, RELATED_PENDING_CANDIDATE_LIMIT, "work_budget")
        : windowScan(RELATED_PENDING_WINDOW_ID, window.length, RELATED_PENDING_CANDIDATE_LIMIT);
    const rankedIds = new Set(ranked.map((row) => row.id));
    const possiblyDone = new Set(read.filter((row) => sharesIdentifier(row.text, identifiers)).map((row) => row.id));
    const possibleDuplicateOf = new Map<string, number>();
    if (nextStepSpans.some((spans) => spans.length)) {
      for (const row of read) {
        const spans = issueSpansIn(row.text);
        const index = nextStepSpans.findIndex((stepSpans) => spansOverlap(stepSpans, spans));
        if (index >= 0) possibleDuplicateOf.set(row.id, index);
      }
    }
    const prioritized = possiblyDone.size
      ? [
          ...ranked.filter((row) => possiblyDone.has(row.id)),
          ...read.filter((row) => possiblyDone.has(row.id) && !rankedIds.has(row.id)),
          ...ranked.filter((row) => !possiblyDone.has(row.id)),
        ]
      : ranked;
    const leading = read.filter((row) => possibleDuplicateOf.has(row.id)).slice(0, MAX_LEADING_DUPLICATES);
    const leadingIds = new Set(leading.map((row) => row.id));
    const ordered = leading.length
      ? [...leading, ...prioritized.filter((row) => !leadingIds.has(row.id))]
      : prioritized;
    return {
      items: ordered.slice(0, RELATED_PENDING_LIMIT).map((row) => ({
        ...toOutstandingItem(row),
        ...(possiblyDone.has(row.id) ? { possiblyDone: true as const } : {}),
        ...(possibleDuplicateOf.has(row.id) ? { possibleDuplicateOf: possibleDuplicateOf.get(row.id) } : {}),
      })),
      total: ordered.length,
      completeness,
    };
  }

  /**
   * The newest pending items `relatedPending` may score, in `walk_seq` order (when they arrived here), one more than the
   * limit when more qualify. Each project in scope is walked newest first through `(project_id, status, walk_seq)` to
   * its own limit, and the walks are merged lazily, so the cost is the limit plus one head per project, plus the pending
   * items passed over (voided source, the excluded Session or IDs), never every match. A row carries what scoring and
   * display read, so no second read by ID follows; the text keys are read only when there are terms to match.
   */
  private newestPending(
    input: OutstandingItemFocus,
    excludedIds: readonly string[],
    withTextKeys: boolean,
  ): Array<Omit<RelatedPendingRow, "changed_files_json">> {
    const projects = input.projectId
      ? [input.projectId]
      : (this.db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map((row) => row.id);
    const sql = `SELECT ${itemRowColumns()}, i.walk_seq AS walk_seq, tracked_project.name AS project_name,
             s.title AS source_session_title, s.completed_at AS source_session_completed_at,
             ${withTextKeys ? "lower(i.text)" : "''"} AS text_key,
             ${withTextKeys ? "lower(s.title)" : "''"} AS title_key,
             ${withTextKeys ? "lower(substr(s.summary, 1, 2000))" : "''"} AS summary_key
      FROM ${throughIndex("idx_outstanding_items_project_status_walk", "i")}
      CROSS JOIN ${throughIndex("idx_sessions_id_project", "s")}
        ON s.id = i.source_session_id AND s.project_id = +i.project_id
      CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "tracked_project")} ON tracked_project.id = i.project_id
      WHERE i.project_id = ? AND i.status = 'pending' AND i.source_session_id <> ? AND s.voided_at IS NULL
        ${excludedIds.length ? "AND i.id NOT IN (SELECT value FROM json_each(?))" : ""}
      ORDER BY i.walk_seq DESC LIMIT ?`;
    const take = RELATED_PENDING_CANDIDATE_LIMIT + 1;
    const walks = projects.map(
      (projectId) =>
        this.db
          .prepare(sql)
          .iterate(
            projectId,
            input.excludeSourceSessionId ?? "",
            ...(excludedIds.length ? [JSON.stringify(excludedIds)] : []),
            take,
          ) as Iterator<WalkKeyRow & Omit<RelatedPendingRow, "changed_files_json">>,
    );
    return mergeInKeyOrder(walks, (a, b) => b.walk_seq - a.walk_seq, take);
  }

  public batchUpdateStatus(input: BatchUpdateOutstandingItemStatusInput): BatchUpdateOutstandingItemStatusResult {
    const { itemIds, status, expectedStatus } = input;
    if (
      !Array.isArray(itemIds) ||
      itemIds.length < 1 ||
      itemIds.length > MAX_OUTSTANDING_ITEM_BATCH_SIZE ||
      itemIds.some((id) => typeof id !== "string" || !id.trim() || id !== id.trim() || id.length > 200) ||
      new Set(itemIds).size !== itemIds.length ||
      !OUTSTANDING_ITEM_STATUSES.includes(status) ||
      (expectedStatus !== undefined && !OUTSTANDING_ITEM_STATUSES.includes(expectedStatus))
    ) {
      return { outcome: "rejected", reason: "invalid_batch", invalidItemIds: [] };
    }
    return runImmediateTransaction(this.db, () => {
      const placeholders = itemIds.map(() => "?").join(", ");
      const metadata = this.db
        .prepare(`SELECT id, project_id FROM outstanding_items WHERE id IN (${placeholders})`)
        .all(...itemIds) as Array<{ id: string; project_id: string }>;
      for (const projectId of new Set(metadata.map((row) => row.project_id))) {
        const policy = this.dependencies.checkProjectById(projectId);
        if (!policy.allowed || !policy.project) {
          return refusal(policy, {});
        }
      }
      const rows = this.db.prepare(baseSelect("")).all(idListJson(itemIds)) as OutstandingItemRow[];
      const byId = new Map(rows.map((row) => [row.id, row]));
      const invalidItemIds = itemIds.filter((id) => !byId.has(id));
      if (invalidItemIds.length) return { outcome: "rejected", reason: "invalid_items", invalidItemIds };
      const conflicts =
        expectedStatus === undefined ? [] : rows.filter((row) => row.status !== expectedStatus).map((row) => row.id);
      if (conflicts.length) return { outcome: "rejected", reason: "status_conflict", invalidItemIds: conflicts };
      const updatedAt = nowIso();
      const update = this.db.prepare(
        `UPDATE outstanding_items SET status = ?, updated_at = ${advancedAtSql("outstanding_items", "@now")} WHERE id = ?`,
      );
      const updatedItemIds: string[] = [];
      for (const id of itemIds) {
        const row = byId.get(id)!;
        if (row.status === status) continue;
        update.run({ now: updatedAt }, status, id);
        appendEvent(this.db, id, row.project_id, row.status, status, "web", undefined, updatedAt);
        row.status = status;
        updatedItemIds.push(id);
      }
      // Re-read so closedBy reflects the events just appended.
      const fresh = new Map(
        (this.db.prepare(baseSelect("")).all(idListJson(itemIds)) as OutstandingItemRow[]).map((row) => [row.id, row]),
      );
      return {
        outcome: "outstanding_items_updated",
        items: itemIds.map((id) => toOutstandingItem(fresh.get(id) ?? byId.get(id)!)),
        updatedItemIds,
        duplicate: updatedItemIds.length === 0,
      };
    });
  }

  public updateStatus(
    itemId: string,
    status: OutstandingItemStatus,
    source: OutstandingItemEventSource = "web",
  ): UpdateOutstandingItemStatusResult {
    const projectRow = this.db.prepare("SELECT project_id FROM outstanding_items WHERE id = ?").get(itemId) as
      { project_id: string } | undefined;
    if (!projectRow) return { outcome: "not_found", itemId };
    const policy = this.dependencies.checkProjectById(projectRow.project_id);
    if (!policy.allowed || !policy.project) {
      return refusal(policy, { itemId });
    }

    return runImmediateTransaction(this.db, () => {
      const row = this.db
        .prepare(
          `SELECT ${itemRowColumns()} FROM outstanding_items i
           JOIN sessions s ON s.id = i.source_session_id AND s.project_id = i.project_id
           WHERE i.id = ? AND i.project_id = ? AND s.voided_at IS NULL`,
        )
        .get(itemId, projectRow.project_id) as
        (Pick<OutstandingItemRow, "id" | "project_id" | "status"> & Record<string, unknown>) | undefined;
      if (!row) return { outcome: "not_found", itemId };
      const currentPolicy = this.dependencies.checkProjectById(row.project_id);
      if (!currentPolicy.allowed || !currentPolicy.project) {
        return refusal(currentPolicy, { itemId });
      }
      const duplicate = row.status === status;
      if (!duplicate) {
        const updatedAt = nowIso();
        this.db
          .prepare(
            `UPDATE outstanding_items SET status = ?, updated_at = ${advancedAtSql("outstanding_items", "@now")} WHERE id = ?`,
          )
          .run({ now: updatedAt }, status, itemId);
        appendEvent(this.db, itemId, row.project_id, row.status, status, source, undefined, updatedAt);
      }
      const updated = this.getRow(itemId);
      return updated
        ? { outcome: "outstanding_item_updated", item: toOutstandingItem(updated), duplicate }
        : { outcome: "not_found", itemId };
    });
  }

  /**
   * The status now of each item of a Session's `nextSteps`, by position. Which row an item is follows `membership`, as
   * a write of the list decides it; an item it gives no row is `unknown`. One statement, over the Session's own rows.
   */
  public nextStepStatuses(sessionId: string, nextSteps: readonly string[]): NextStepStatus[] {
    if (nextSteps.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT i.id, i.position, i.text, i.status, i.retired_at AS retiredAt, i.updated_at AS updatedAt,
                ${CLOSED_BY_SQL} AS closedBy
         FROM ${throughIndex("idx_outstanding_items_session", "i")} WHERE i.source_session_id = ?`,
      )
      .all(sessionId) as unknown as Array<MemberRow & { updatedAt: string; closedBy: OutstandingItemClosedBy | null }>;
    // A read moves no row: `retireAt` only has to mark the rows no item takes.
    const { place } = membership(listItems(nextSteps), rows, rankListed, { retireAt: (row) => row.updatedAt });
    const statusAt = new Map<number, NextStepStatus>();
    for (const row of rows) {
      const { position, retiredAt } = place.get(row.id)!;
      if (retiredAt !== null) continue;
      const superseded = row.status === "not_needed" && row.closedBy === "later_session";
      statusAt.set(position, superseded ? "superseded" : row.status);
    }
    // `listItems` leaves blank items out, so they take no place.
    let listed = 0;
    return nextSteps.map((item) =>
      listItems([item]).length === 0 ? "unknown" : (statusAt.get(listed++) ?? "unknown"),
    );
  }

  /** Call inside the caller's transaction. */
  public syncForSessionInTransaction(
    sessionId: string,
    projectId: string,
    nextSteps: readonly string[],
    source: Exclude<OutstandingItemEventSource, "migration">,
    actorSessionId: string,
    updatedAt: string,
    /**
     * The same list as the write would store it with nothing selected (A = ∅), when the write hid blocks in it: the
     * words the rows are known by. An item is the row it was before the write by these words; what the write hides
     * changes the row's text and nothing else of it. `nextSteps[i]` and `asSent[i]` are one item: masking keeps a
     * list's length.
     */
    asSent: readonly string[] = nextSteps,
  ): OutstandingItemSyncSummary {
    const existing = this.db
      .prepare(
        `SELECT id, position, text, status, retired_at AS retiredAt, updated_at AS updatedAt,
                created_at AS createdAt
         FROM outstanding_items WHERE source_session_id = ? ORDER BY position, id`,
      )
      .all(sessionId) as unknown as Array<MemberRow & { updatedAt: string; createdAt: string }>;
    // An Agent's compatibility-array edit must not close obligations awaiting human cleanup review.
    const heldIds =
      source === "agent" && existing.some((row) => row.status === "pending")
        ? new Set(
            (
              this.db
                .prepare(
                  `SELECT ci.item_id FROM ${OPEN_CLEANUP_SNAPSHOTS}
                   WHERE ${OPEN_CLEANUP_REQUEST} AND r.project_id = ? AND ci.source_session_id = ?`,
                )
                .all(projectId, sessionId) as Array<{ item_id: string }>
            ).map((row) => row.item_id),
          )
        : new Set<string>();
    const words = listItems(asSent);
    const stored = listItems(nextSteps);
    if (words.length !== stored.length) throw new Error("A masked list keeps its length.");
    const known = readAsStored(existing, (row) => row.retiredAt === null);
    const { place, create, adopted } = membership(words, known, rankListed, {
      stored,
      // Only an open item still in the list can have been reworded.
      adopt: (open, unused) => {
        const candidates = unused.filter(
          (row) => row.retiredAt === null && row.status === "pending" && !heldIds.has(row.id),
        );
        const byId = new Map(candidates.map((row) => [row.id, row]));
        return pairRewordedItems(candidates, open).map((pair) => [pair.index, byId.get(pair.id)!]);
      },
      // A status someone already chose keeps a time of its own, so it never reads as closed by leaving.
      retireAt: (row) => (row.status === "not_needed" ? row.createdAt : updatedAt),
    });
    const setStatus = this.db.prepare(
      `UPDATE outstanding_items SET status = ?, updated_at = ${advancedAtSql("outstanding_items", "@now")} WHERE id = ? RETURNING updated_at AS at`,
    );
    /** Close what left the list on this write, and reopen what leaving had closed and the list holds again. */
    const turned: Array<{ id: string; from: OutstandingItemStatus; to: OutstandingItemStatus }> = [];
    for (const row of existing) {
      const placement = place.get(row.id)!;
      // A row behind the list keeps the words it is stored with.
      const next = placement.retiredAt === null ? placement : { ...placement, text: row.text };
      place.set(row.id, next);
      const [was, is] = [row.retiredAt === null, next.retiredAt === null];
      const closes = was && !is && row.status === "pending" && !heldIds.has(row.id);
      if (!closes && !(!was && is && closedByLeaving(row))) continue;
      const to = closes ? "not_needed" : "pending";
      const { at } = setStatus.get({ now: updatedAt }, to, row.id) as { at: string };
      // The row left at the version that closed it: that is how leaving is told from a choice (`closedByLeaving`).
      if (closes) place.set(row.id, { ...next, retiredAt: at });
      turned.push({ id: row.id, from: row.status, to });
    }
    applyMembership(this.db, "outstanding_items", existing, place);
    const insert = this.db.prepare(
      `INSERT INTO outstanding_items
         (id, source_session_id, project_id, position, text, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
    );
    for (const { position, text } of create) {
      const id = randomUUID();
      insert.run(id, sessionId, projectId, position, text, updatedAt, updatedAt);
      appendEvent(this.db, id, projectId, null, "pending", source, actorSessionId, updatedAt);
    }
    for (const { id, from, to } of turned) {
      appendEvent(this.db, id, projectId, from, to, source, actorSessionId, updatedAt);
    }
    return {
      created: create.length,
      retained: words.length - create.length - adopted.size,
      reworded: adopted.size,
      closed: turned.filter(({ to }) => to === "not_needed").length,
    };
  }

  public resolvePendingInTransaction(
    itemIds: readonly string[],
    projectId: string,
    actorSessionId: string,
    updatedAt: string,
  ): { resolvedIds: string[]; unresolvedIds: string[] } {
    return this.transitionPendingInTransaction(itemIds, projectId, actorSessionId, updatedAt, "completed");
  }

  public supersedePendingInTransaction(
    itemIds: readonly string[],
    projectId: string,
    actorSessionId: string,
    updatedAt: string,
  ): { resolvedIds: string[]; unresolvedIds: string[] } {
    return this.transitionPendingInTransaction(itemIds, projectId, actorSessionId, updatedAt, "not_needed");
  }

  public transitionForFinalize(
    request: Pick<FinalizeSessionInput, "resolvedOutstandingItemIds" | "supersededOutstandingItemIds">,
    projectId: string,
    actorSessionId: string,
    updatedAt: string,
  ): { resolvedIds: string[]; supersededIds: string[]; warnings?: OutstandingWarnings } {
    const resolution = this.resolvePendingInTransaction(
      request.resolvedOutstandingItemIds ?? [],
      projectId,
      actorSessionId,
      updatedAt,
    );
    const supersession = this.supersedePendingInTransaction(
      request.supersededOutstandingItemIds ?? [],
      projectId,
      actorSessionId,
      updatedAt,
    );
    const { unresolvedIds } = resolution;
    const unsupersededIds = supersession.unresolvedIds;
    const rejected = unresolvedIds.length > 0 || unsupersededIds.length > 0;
    const reasons = rejected
      ? this.explainRejections(projectId, {
          unresolvedIds,
          unsupersededIds,
          ambiguous: new Set(),
          hasNextSteps: true,
        })
      : [];
    return {
      resolvedIds: resolution.resolvedIds,
      supersededIds: supersession.resolvedIds,
      ...(rejected
        ? {
            warnings: {
              unresolvedIds,
              unsupersededIds,
              message: FINALIZE_WARNING_MESSAGE,
              reasons,
              ...heldHint(reasons),
            },
          }
        : {}),
    };
  }

  public explainRejections(projectId: string, rejected: RejectedRequest): OutstandingItemRejectionReason[] {
    const ids = [...new Set([...rejected.unresolvedIds, ...rejected.unsupersededIds])];
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT i.id, i.project_id, i.status, i.source_session_id,
                s.voided_at AS source_voided_at, s.completed_at AS source_completed_at,
                (
                  SELECT r.id FROM ${OPEN_CLEANUP_SNAPSHOTS}
                  WHERE ${OPEN_CLEANUP_REQUEST} AND r.project_id = i.project_id AND ci.item_id = i.id
                ) AS held_request_id
         FROM outstanding_items i
         LEFT JOIN sessions s ON s.id = i.source_session_id
         WHERE i.id IN (${ids.map(() => "?").join(", ")})`,
      )
      .all(...ids) as RejectionRow[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const codeFor = (id: string, list: "resolved" | "superseded"): OutstandingItemRejectionCode | undefined => {
      if (rejected.ambiguous.has(id)) return "both_lists";
      if (list === "superseded" && !rejected.hasNextSteps) return "no_next_steps";
      const row = byId.get(id);
      if (!row) return "not_found";
      if (row.project_id !== projectId) return "other_project";
      if (row.status !== "pending") return "not_pending";
      if (row.source_voided_at) return "source_voided";
      if (row.held_request_id) return "held_by_cleanup";
      const { later } = rejected;
      if (!later) return undefined;
      const own = row.source_session_id === later.actorSessionId;
      const notEarlier = own ? list === "superseded" : (row.source_completed_at ?? "") >= later.actorCompletedAt;
      return notEarlier ? "not_earlier" : undefined;
    };
    const reasons: OutstandingItemRejectionReason[] = [];
    for (const [list, listIds] of [
      ["resolved", rejected.unresolvedIds],
      ["superseded", rejected.unsupersededIds],
    ] as const) {
      for (const id of listIds) {
        const code = codeFor(id, list);
        if (!code) continue;
        const requestId = code === "held_by_cleanup" ? byId.get(id)?.held_request_id : undefined;
        reasons.push({ id, list, code, ...(requestId ? { requestId } : {}) });
      }
    }
    return reasons;
  }

  public resolveForSession(input: ResolveOutstandingItemsInput): ResolveOutstandingItemsResult {
    const { sessionId } = input;
    const projectRow = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(sessionId) as
      { project_id: string } | undefined;
    if (!projectRow) return notFoundSession(sessionId);
    const policy = this.dependencies.checkProjectById(projectRow.project_id);
    if (!policy.allowed || !policy.project) {
      return refusal(policy, { sessionId });
    }
    return runImmediateTransaction(this.db, (): ResolveOutstandingItemsResult => {
      const actor = this.db
        .prepare("SELECT project_id, status, completed_at, voided_at, work_summary_json FROM sessions WHERE id = ?")
        .get(sessionId) as
        | {
            project_id: string;
            status: string;
            completed_at: string;
            voided_at: string | null;
            work_summary_json: string | null;
          }
        | undefined;
      if (!actor) return notFoundSession(sessionId);
      const current = this.dependencies.checkProjectById(actor.project_id);
      if (!current.allowed || !current.project) {
        return refusal(current, { sessionId });
      }
      if (actor.voided_at) {
        return refusal(
          { projectStatus: current.projectStatus, reason: "已作廢的 Session 不可結案未結項；請先還原。" },
          { sessionId, code: "session_voided" },
        );
      }
      if (actor.status !== "finalized") {
        return refusal(
          { projectStatus: current.projectStatus, reason: "Session 尚未完成 finalize。" },
          { sessionId, code: "session_not_finalized" },
        );
      }
      const resolvedRequested = input.resolvedOutstandingItemIds ?? [];
      const supersededRequested = input.supersededOutstandingItemIds ?? [];
      const supersededSet = new Set(supersededRequested);
      const ambiguous = new Set(resolvedRequested.filter((id) => supersededSet.has(id)));
      // Replays: what this Session already moved is reported as applied, not as a warning.
      const completedBefore = new Set(this.transitionedByActorSession(sessionId, "completed"));
      const notNeededBefore = new Set(this.transitionedByActorSession(sessionId, "not_needed"));
      const appliedResolved = resolvedRequested.filter((id) => !ambiguous.has(id) && completedBefore.has(id));
      const appliedSuperseded = supersededRequested.filter((id) => !ambiguous.has(id) && notNeededBefore.has(id));
      let nextStepCount: number;
      try {
        const parsed = JSON.parse(actor.work_summary_json ?? "{}") as { nextSteps?: unknown };
        nextStepCount = Array.isArray(parsed.nextSteps) ? parsed.nextSteps.length : 0;
      } catch {
        nextStepCount = 0;
      }
      const updatedAt = nowIso();
      const later = { actorCompletedAt: actor.completed_at };
      const resolution = this.transitionPendingInTransaction(
        resolvedRequested.filter((id) => !ambiguous.has(id) && !completedBefore.has(id)),
        actor.project_id,
        sessionId,
        updatedAt,
        "completed",
        { ...later, allowOwn: true },
      );
      const supersession = this.transitionPendingInTransaction(
        nextStepCount > 0 ? supersededRequested.filter((id) => !ambiguous.has(id) && !notNeededBefore.has(id)) : [],
        actor.project_id,
        sessionId,
        updatedAt,
        "not_needed",
        later,
      );
      const unresolvedIds = [...new Set([...resolution.unresolvedIds, ...ambiguous])];
      const unsupersededIds = [
        ...new Set([
          ...supersession.unresolvedIds,
          ...ambiguous,
          ...(nextStepCount > 0
            ? []
            : supersededRequested.filter((id) => !notNeededBefore.has(id) && !ambiguous.has(id))),
        ]),
      ];
      const reasons = this.explainRejections(actor.project_id, {
        unresolvedIds,
        unsupersededIds,
        ambiguous,
        hasNextSteps: nextStepCount > 0,
        later: { actorSessionId: sessionId, actorCompletedAt: actor.completed_at },
      });
      const alreadyAppliedIds = [...new Set([...appliedResolved, ...appliedSuperseded])];
      const changed = resolution.resolvedIds.length + supersession.resolvedIds.length > 0;
      const warned = unresolvedIds.length > 0 || unsupersededIds.length > 0;
      return {
        outcome: "outstanding_items_resolved",
        sessionId,
        resolvedOutstandingItemIds: resolution.resolvedIds,
        supersededOutstandingItemIds: supersession.resolvedIds,
        ...(alreadyAppliedIds.length > 0 ? { alreadyAppliedIds } : {}),
        ...(!changed && !warned && alreadyAppliedIds.length > 0 ? { duplicate: true as const } : {}),
        ...(warned
          ? {
              outstandingItemWarnings: {
                unresolvedIds,
                unsupersededIds,
                reasons,
                ...joinHints(heldHint(reasons), shortIdHint(reasons)),
                message:
                  "部分指定項目無效、已處理、跨專案、來源 Session 已作廢、正在整理待審、來源不早於本 Session、要取代本 Session 自己的項目、本 Session 未提供 nextSteps 或同時指定完成與取代，因此維持原狀。",
              },
            }
          : {}),
      };
    });
  }

  public transitionedByActorSession(actorSessionId: string, status: "completed" | "not_needed"): string[] {
    return (
      this.db
        .prepare(
          `SELECT e.item_id FROM ${throughIndex("idx_outstanding_item_events_actor", "e")}
      WHERE e.actor_session_id = ? AND e.source = 'agent' AND e.from_status = 'pending' AND e.to_status = ?
      ORDER BY e.created_at, e.id`,
        )
        .all(actorSessionId, status) as Array<{ item_id: string }>
    ).map(({ item_id }) => item_id);
  }

  /**
   * Replays a finalize: items the Session itself dropped from nextSteps are a rewrite, not a supersession. The Session's
   * transitions drive the join, so the read is the Session's own items, never a walk of the item list.
   */
  public notNeededByActorSession(sessionId: string): { supersededIds: string[]; rewrittenIds: string[] } {
    const rows = this.db
      .prepare(
        `SELECT i.id, i.source_session_id FROM (
           SELECT DISTINCT e.item_id FROM ${throughIndex("idx_outstanding_item_events_actor", "e")}
           WHERE e.actor_session_id = ? AND e.source = 'agent' AND e.from_status = 'pending' AND e.to_status = 'not_needed'
         ) moved
         CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_items_1", "i")} ON i.id = moved.item_id
         ORDER BY i.position, i.id`,
      )
      .all(sessionId) as Array<{ id: string; source_session_id: string }>;
    return {
      supersededIds: rows.filter((row) => row.source_session_id !== sessionId).map((row) => row.id),
      rewrittenIds: rows.filter((row) => row.source_session_id === sessionId).map((row) => row.id),
    };
  }

  public resolvedByActorSession(actorSessionId: string): string[] {
    return this.transitionedByActorSession(actorSessionId, "completed");
  }

  /**
   * The pending items of a list of Sessions, with the list as the driving table: each Session's items are a seek of
   * the per-Session index and the Session a seek of its full (id, project_id) key. Joined to `projects`, the planner
   * statistics decided whether the projects were scanned per row (docs/architecture.md, "資料庫沒有規劃器統計"). The `+`
   * keeps SQLite from carrying `ids.value` over to the Session seek through the item's column, which it did or did not
   * do depending on the statistics: the same plan, with different work.
   */
  public pendingForSessions(sessionIds: readonly string[]): OutstandingItem[] {
    if (sessionIds.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT ${itemColumns(PROJECT_NAME_SQL("i"), (column) => `s.${column}`)}
         FROM ${byIdList("idx_outstanding_items_session", "i")} ON i.source_session_id = ids.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "s")}
           ON s.id = +i.source_session_id AND s.project_id = +i.project_id
         WHERE i.status = 'pending' AND s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("i")}
         ORDER BY i.source_session_id, i.position, i.id`,
      )
      .all(idListJson(sessionIds)) as OutstandingItemRow[];
    return rows.map(toOutstandingItem);
  }

  private transitionPendingInTransaction(
    itemIds: readonly string[],
    projectId: string,
    actorSessionId: string,
    updatedAt: string,
    status: "completed" | "not_needed",
    later?: { actorCompletedAt: string; allowOwn?: boolean },
  ): { resolvedIds: string[]; unresolvedIds: string[] } {
    const requestedIds = [...new Set(itemIds)];
    if (requestedIds.length === 0) return { resolvedIds: [], unresolvedIds: [] };
    const placeholders = requestedIds.map(() => "?").join(", ");
    const laterSql = later
      ? later.allowOwn
        ? "AND (s.id = ? OR s.completed_at < ?)"
        : "AND s.id <> ? AND s.completed_at < ?"
      : "";
    const laterParams = later ? [actorSessionId, later.actorCompletedAt] : [];
    const pending = this.db
      .prepare(
        `SELECT i.id FROM outstanding_items i
         JOIN sessions s ON s.id = i.source_session_id AND s.project_id = i.project_id
         WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM ${OPEN_CLEANUP_SNAPSHOTS}
             WHERE ${OPEN_CLEANUP_REQUEST} AND r.project_id = i.project_id AND ci.item_id = i.id
           )
           ${laterSql}
           AND i.id IN (${placeholders})`,
      )
      .all(projectId, ...laterParams, ...requestedIds) as Array<{ id: string }>;
    const update = this.db.prepare(
      `UPDATE outstanding_items SET status = ?, updated_at = ${advancedAtSql("outstanding_items", "@now")}
       WHERE id = ? AND status = 'pending' AND project_id = ?
         AND EXISTS (
           SELECT 1 FROM sessions s
           WHERE s.id = outstanding_items.source_session_id
             AND s.project_id = outstanding_items.project_id
             AND s.voided_at IS NULL
         )`,
    );
    for (const { id } of pending) {
      update.run({ now: updatedAt }, status, id, projectId);
      appendEvent(this.db, id, projectId, "pending", status, "agent", actorSessionId, updatedAt);
    }
    const resolvedIds = pending.map(({ id }) => id);
    const resolved = new Set(resolvedIds);
    return { resolvedIds, unresolvedIds: requestedIds.filter((id) => !resolved.has(id)) };
  }

  private getRow(itemId: string): OutstandingItemRow | undefined {
    return this.db.prepare(baseSelect("")).get(idListJson([itemId])) as OutstandingItemRow | undefined;
  }
}
