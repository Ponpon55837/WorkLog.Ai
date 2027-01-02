import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  BatchUpdateOutstandingItemStatusInput,
  BatchUpdateOutstandingItemStatusResult,
  FinalizeSessionInput,
  ItemsLeftOpen,
  NextStepsLack,
  ListOutstandingItemWalkInput,
  ListOutstandingItemsInput,
  NextStepStatus,
  OutstandingItem,
  OutstandingItemEventSource,
  OutstandingItemIdsResult,
  OutstandingItemListQueryResult,
  OutstandingItemSeen,
  OutstandingItemStatusConflict,
  OutstandingItemWalkResult,
  FinalizedSessionResult,
  FinalizeItemReason,
  OutstandingItemList,
  OutstandingItemRejectionCode,
  OutstandingItemRejectionReason,
  OutstandingItemSyncSummary,
  ResolveOutstandingItemsInput,
  ResolveOutstandingItemsResult,
  OutstandingItemStatus,
  PolicyDecision,
  Unreadable,
  UpdateOutstandingItemStatusResult,
} from "@work-intelligence/core";
import {
  CALENDAR_RANGE_RULES,
  COMPLETE,
  isCalendarRangeIssue,
  MAX_OUTSTANDING_ITEM_BATCH_SIZE,
  OUTSTANDING_ITEM_STATUSES,
  pairRewordedItems,
  readingZone,
  resolveCalendarRange,
  type CalendarRange,
  type OutstandingItemListResult,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { prepared } from "./prepared-statements.js";
import { advancedAtSql } from "./version-rank.js";
import {
  applyMembership,
  listItems,
  membership,
  rankListed,
  type MemberRow,
  readAsStored,
  turnedByList,
} from "./outstanding-item-membership.js";
import { changedItems, itemVersion, shownItem } from "./outstanding-item-version.js";
import { itemTextFilter, type ItemTextFilter } from "./outstanding-item-text.js";
import { relatedPendingAnswer, type RelatedPendingAnswer } from "./related-pending.js";
import { rangeClauses, rangeFilterValue } from "./query/calendar-range.js";
import { createPageInfo } from "./pagination.js";
import { gainsOpenWork } from "./decision-left.js";
import { APPLIED_ITEMS_SQL, CLOSED_BY_SQL, CLOSING_SQL, readClosing, REOPENED_SQL } from "./query/closing-event.js";
import type { CursorFilterValue } from "./query/cursor-codec.js";
import { runKeysetMerged } from "./query/keyset.js";
import { WANTED_SQL } from "./query/wanted-item.js";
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
import { OUTSTANDING_BY_WALK, type WalkKeyRow } from "./query/keyset-specs.js";
import { admission, type Admission, UNDER_LOCK, writeAdmitted } from "./observation-stamp.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { refusal, type Refusal } from "./policy-helper.js";
import { readFields } from "./stored-fields.js";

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

/** @internal test-only outside this file. */
export type RelatedPendingItem = OutstandingItem & { possiblyDone?: true; possibleDuplicateOf?: number };

export interface RelatedPending extends Omit<RelatedPendingAnswer, "picks"> {
  items: RelatedPendingItem[];
}

export interface ContextPendingInput {
  projectId?: string;
  pageSize: number;
  /** What the related items are compared with; without it only the newest are read. */
  related?: OutstandingItemFocus;
}

export interface ContextPending {
  related?: RelatedPending;
  /** Absent when the project is not tracked. */
  newest?: OutstandingItemListResult<OutstandingItem>;
}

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
  closing?: string | null;
  created_at: string;
  updated_at: string;
};

/** A row of the walk: the item's columns (the IDs projection reads only what `itemVersion` takes) and its key. */
type WalkedItemRow = OutstandingItemRow & WalkKeyRow;

type OutstandingWarnings = NonNullable<
  Extract<ResolveOutstandingItemsResult, { outcome: "outstanding_items_resolved" }>["outstandingItemWarnings"]
>;

/** The items a finalize named and left as they were, in each list's order, and why. */
export type FinalizeItemRefusals = Pick<OutstandingWarnings, "unresolvedIds" | "unsupersededIds" | "reasons">;

/** The items a Session closed as not needed: other Sessions' (superseded) and its own (dropped from nextSteps). */
export interface NotNeededItems {
  supersededIds: string[];
  rewrittenIds: string[];
}

const HELD_BY_CLEANUP_HINT =
  "held_by_cleanup 的項目由 reasons[].requestId 指向的整理請求保護：請在該請求內用 work_submit_outstanding_cleanup_proposals 提交 completed 判定（證據 Session 可以是請求開立後完成的），不要先把所有項目標為已檢查；或請使用者取消該請求。";
const FINALIZE_WARNING_MESSAGE =
  "部分指定項目無效、已處理、跨專案、來源不早於本 Session 或正在整理待審，因此未標記完成或不再需要，維持原狀。";

const NEXT_STEPS_REWRITE_MESSAGE =
  "這些項目已從 nextSteps 移除，狀態為 not_needed；若其實已完成，應在同一次 finalize 列入 resolvedOutstandingItemIds。";

/**
 * Whether Session `s` completed before the Session it binds: `(completed_at, walk_seq)`, the order every list shows, so
 * of two that completed in the same millisecond the one recorded first is the earlier. The order is total and strict: a
 * Session is never earlier than itself.
 */
const EARLIER_THAN_ACTOR_SQL =
  "(s.completed_at, s.walk_seq) < (SELECT actor.completed_at, actor.walk_seq FROM sessions actor WHERE actor.id = ?)";

/**
 * Which items a Session may close, by the Session `s` they are from: earlier work's, with its own (`own`), or with only
 * those of its own that a person wants, or those alone. An own item no person wants is closed by leaving it off the list.
 */
const REACH_SQL = {
  own: `(s.id = ? OR ${EARLIER_THAN_ACTOR_SQL})`,
  wanted: `((s.id = ? AND ${WANTED_SQL}) OR ${EARLIER_THAN_ACTOR_SQL})`,
  wantedAlone: `(s.id = ? AND ${WANTED_SQL})`,
} as const;

export function nextStepsLackOf(
  nextSteps: readonly string[] | null | undefined,
  { unreadable }: Unreadable<string>,
): NextStepsLack | undefined {
  if (unreadable?.includes("workSummary")) return "next_steps_unreadable";
  return nextSteps?.length ? undefined : "no_next_steps";
}

interface RejectedRequest {
  unresolvedIds: readonly string[];
  unsupersededIds: readonly string[];
  ambiguous: ReadonlySet<string>;
  nextStepsLack: NextStepsLack | undefined;
  actorSessionId: string;
}

type RejectionRow = {
  id: string;
  project_id: string;
  status: OutstandingItemStatus;
  reopened: 0 | 1;
  wanted: 0 | 1;
  source_session_id: string;
  source_voided_at: string | null;
  source_earlier: 0 | 1 | null;
  held_request_id: string | null;
};

/** What a write made of the list of its Session. */
export interface OutstandingItemSync {
  summary: OutstandingItemSyncSummary;
  /** Whether the list has open work it did not have before the write (`gainsOpenWork`). */
  gained: boolean;
  /** How many items stay open off the list, since nobody could read the list they were on. */
  unlisted: number;
}

interface OutstandingItemDependencies {
  checkProjectById(projectId: string): PolicyDecision;
  checkProjectRoot(projectRoot: string): PolicyDecision;
}

const CLOSED_CODES = { completed: "already_completed", not_needed: "already_not_needed" } as const satisfies Record<
  Exclude<OutstandingItemStatus, "pending">,
  OutstandingItemRejectionCode
>;

/** Whether the code says the item was closed already; `not_pending` is what an earlier version kept of one. */
export function saysClosed(code: string | null | undefined): boolean {
  return code === "not_pending" || Object.values<string | null | undefined>(CLOSED_CODES).includes(code);
}

/** Whether a write of the list did anything to an item but keep it. */
export function syncChangedItems({ retained: _retained, ...changed }: OutstandingItemSyncSummary): boolean {
  return Object.values(changed).some((items) => items > 0);
}

export function nextStepsRewrite(notNeededIds: string[]): { notNeededIds: string[]; message: string } {
  return { notNeededIds, message: NEXT_STEPS_REWRITE_MESSAGE };
}

const FULL_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function heldHint(reasons: readonly FinalizeItemReason[]): { hint?: string } {
  return reasons.some((reason) => reason.code === "held_by_cleanup") ? { hint: HELD_BY_CLEANUP_HINT } : {};
}

export function finalizeItemWarnings(
  refusals: Omit<FinalizeItemRefusals, "reasons"> & { reasons: FinalizeItemReason[] },
): NonNullable<FinalizedSessionResult["outstandingItemWarnings"]> {
  return { ...refusals, message: FINALIZE_WARNING_MESSAGE, ...heldHint(refusals.reasons) };
}

/** Ids shown shortened elsewhere never match; resolving prefixes would change which item a write touches. */
function shortIdHint(reasons: readonly OutstandingItemRejectionReason[]): { hint?: string } {
  const failed = reasons.filter((reason) => reason.code === "not_found" && !FULL_ID_PATTERN.test(reason.id));
  if (failed.length === 0) return {};
  const lists = [...new Set(failed.map((reason) => reason.list))].join(" and ");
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
    ...readClosing(row.closing),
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
                 ${sessionColumn("completed_at")} AS source_session_completed_at, ${CLOSING_SQL} AS closing`;
}

/** A column of a Session the `sessions` walk passed, read by key for the rows it returns, not carried by every Session. */
function WALKED_SESSION_SQL(column: string): string {
  return column === "title" ? SESSION_COLUMN_SQL("s", "title", "id") : `s.${column}`;
}

/** The columns of a `key` or `tracked` walk, which read each item's project row once per project or item. */
const ITEM_COLUMNS = itemColumns("tracked_project.name", (column) => `s.${column}`);

/** The display order of items: their Sessions newest first, then position. */
const ITEM_ORDER_SQL = "ORDER BY s.completed_at DESC, s.walk_seq DESC, i.position ASC, i.id ASC";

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
  prepared(
    db,
    `INSERT INTO outstanding_item_events
       (id, item_id, project_id, from_status, to_status, source, actor_session_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), itemId, projectId, fromStatus, toStatus, source, actorSessionId ?? null, createdAt);
}

/**
 * Gives an item another status and records who did. The event has the time of the row after the write,
 * max(`at`, the row's own + 1 ms), so an item's events stand in the order in which they were written, also where a
 * Session that completed earlier is recorded later. Answers with that time.
 */
function moveItem(
  db: DatabaseSync,
  item: { id: string; projectId: string; from: OutstandingItemStatus },
  to: OutstandingItemStatus,
  { source, actorSessionId, at }: { source: OutstandingItemEventSource; actorSessionId?: string; at: string },
): string {
  const { updatedAt } = prepared(
    db,
    `UPDATE outstanding_items SET status = ?, updated_at = ${advancedAtSql("outstanding_items", "@now")}
     WHERE id = ? RETURNING updated_at AS updatedAt`,
  ).get({ now: at }, to, item.id) as { updatedAt: string };
  appendEvent(db, item.id, item.projectId, item.from, to, source, actorSessionId, updatedAt);
  return updatedAt;
}

type StoredItem = Pick<OutstandingItemRow, "id" | "project_id" | "status"> & Record<string, unknown>;

interface ActorRow {
  project_id: string;
  status: string;
  completed_at: string;
  voided_at: string | null;
  work_summary_json: string | null;
}

/** The ids a Session asks to close, and which of them it closed before. */
interface AskedResolution {
  readonly actor: ActorRow;
  readonly resolvedRequested: readonly string[];
  readonly supersededRequested: readonly string[];
  /** Asked for in both lists. */
  readonly ambiguous: ReadonlySet<string>;
  readonly completedBefore: ReadonlySet<string>;
  readonly notNeededBefore: ReadonlySet<string>;
  readonly appliedResolved: readonly string[];
  readonly appliedSuperseded: readonly string[];
}

/** The answer to a call that asks for nothing its Session has not already done; undefined when something is left. */
function alreadyResolved(sessionId: string, found: AskedResolution): ResolveOutstandingItemsResult | undefined {
  const alreadyAppliedIds = [...new Set([...found.appliedResolved, ...found.appliedSuperseded])];
  const allApplied =
    found.appliedResolved.length === found.resolvedRequested.length &&
    found.appliedSuperseded.length === found.supersededRequested.length;
  if (!allApplied || alreadyAppliedIds.length === 0) return undefined;
  return {
    outcome: "outstanding_items_resolved",
    sessionId,
    resolvedOutstandingItemIds: [],
    supersededOutstandingItemIds: [],
    alreadyAppliedIds,
    duplicate: true,
  };
}

/** The open items of a Session that leaving its list does not close. */
interface KeptOpen {
  readonly inReview: ReadonlySet<string>;
  readonly wanted: ReadonlySet<string>;
}

/** Why an item stays open off its list: a cleanup reviews it, a person wants it, or nobody could read that list. */
function staysOpen(
  id: string,
  { inReview, wanted }: KeptOpen,
  listUnread: boolean,
): keyof KeptOpen | "unlisted" | undefined {
  if (inReview.has(id)) return "inReview";
  if (wanted.has(id)) return "wanted";
  return listUnread ? "unlisted" : undefined;
}

const NONE_RELATED: RelatedPending = { items: [], total: 0, completeness: COMPLETE };

type ItemScope = Exclude<ReturnType<OutstandingItemService["resolveScope"]>, { outcome: string }>;

export class OutstandingItemService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: OutstandingItemDependencies,
  ) {}

  /** The tracked project, status, closer, date and text filter that `list` and `walk` share. */
  private resolveScope(input: Omit<ListOutstandingItemsInput, "page" | "pageSize">):
    | {
        text: ItemTextFilter;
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
    const text = itemTextFilter(input.q);
    const statusWhere = `${sourceSessionId === undefined ? "" : "AND i.source_session_id = ?"} AND i.status = ?
      ${closedBy.length ? `AND (${CLOSED_BY_SQL}) IN (SELECT value FROM json_each(?))` : ""} ${text.where}`;
    const itemWhere = `${projectId ? "AND i.project_id = ?" : ""} ${statusWhere}`;
    const sessionWhere = completed.clauses.map((clause) => `AND ${clause}`).join(" ");
    const statusParams = [
      ...(sourceSessionId === undefined ? [] : [sourceSessionId]),
      status,
      ...(closedBy.length ? [JSON.stringify(closedBy)] : []),
      ...text.parameters,
    ];
    const itemParams = [...(projectId ? [projectId] : []), ...statusParams];
    return {
      text,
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
  private countMatching(scope: ItemScope): number {
    const countWalk = scope.sourceSessionId
      ? "idx_outstanding_items_session"
      : !scope.projectId
        ? "tracked"
        : scope.range
          ? "sessions"
          : "idx_outstanding_items_project_status";
    return (
      prepared(this.db, baseSelect(scope.itemWhere, "COUNT(*) AS count", countWalk, scope.sessionWhere)).get(
        ...(countWalk === "sessions" ? sessionsParameters(scope) : scope.params),
      ) as { count: number }
    ).count;
  }

  public list(input: ListOutstandingItemsInput = {}): OutstandingItemListQueryResult {
    const scope = this.resolveScope(input);
    if ("outcome" in scope) return scope;
    const page = this.page(scope, input, this.countMatching(scope));
    return { ...page, items: page.items.map(shownItem) };
  }

  /** One page of the scope's items beside their total, which the caller has. */
  private page(
    scope: ItemScope,
    input: ListOutstandingItemsInput,
    total: number,
  ): OutstandingItemListResult<OutstandingItem> {
    const { params } = scope;
    const sessionsParams = sessionsParameters(scope);
    const pageInfo = createPageInfo(input.page, input.pageSize, total, 100);
    // One project's list walks its Sessions in display order. Across projects that walk would pass every Session of
    // every project before a rare status filled a page, so that list sorts the items of the status.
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
    const rows = prepared(this.db, `${read.sql} LIMIT ? OFFSET ?`).all(
      ...read.parameters,
      pageInfo.pageSize,
      (pageInfo.page - 1) * pageInfo.pageSize,
    ) as OutstandingItemRow[];
    return {
      outcome: "outstanding_items",
      items: rows.map(toOutstandingItem),
      pageInfo,
      ...(scope.range ? { timeZone: scope.range.timeZone } : {}),
      ...scope.text.said,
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
      ...scope.text.bound,
    };
    const items = projection === "items";
    // A cursor call continues the list alone; the total belongs to the first page.
    const total = items && input.cursor === undefined ? this.countMatching(scope) : undefined;
    const frame = {
      ...(scope.project ? { project: scope.project } : {}),
      ...(total === undefined ? {} : { total }),
      ...scope.text.said,
    };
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
      : "i.id AS id, i.text AS text, i.updated_at AS updated_at, i.walk_seq AS walk_seq";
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
        versions: Object.fromEntries(
          page.items.map(({ id, text, updated_at: updatedAt }) => [id, itemVersion({ text, updatedAt })]),
        ),
        completeness: page.completeness,
        ...timeZone,
        ...scope.text.said,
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

  /**
   * The pending items a context shows: those that match its focus, and the newest beside the exact total. One snapshot
   * for both, so the total is the number of items the focus was compared with, and no item is listed that it leaves out.
   */
  public contextPending({ related: focus, ...page }: ContextPendingInput): ContextPending {
    return runReadTransaction(this.db, () => {
      const input = { ...page, status: "pending" as const, page: 1 };
      const scope = this.resolveScope(input);
      if ("outcome" in scope) return { related: focus && NONE_RELATED };
      const related = focus && this.relatedOf(focus);
      return { related, newest: this.page(scope, input, related?.pending ?? this.countMatching(scope)) };
    });
  }

  public relatedPending(input: OutstandingItemFocus): RelatedPending {
    if (input.projectId) {
      const policy = this.dependencies.checkProjectById(input.projectId);
      if (!policy.allowed || !policy.project) return NONE_RELATED;
    }
    return runReadTransaction(this.db, () => this.relatedOf(input));
  }

  /** Of a project the caller has checked, in the caller's snapshot. */
  private relatedOf(focus: OutstandingItemFocus): RelatedPending {
    const { picks, ...answer } = relatedPendingAnswer(this.db, focus);
    const rows = this.rowsOfItems(picks.map(({ id }) => id));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      items: picks.map(({ id, possiblyDone, possibleDuplicateOf }) => ({
        ...toOutstandingItem(byId.get(id)!),
        ...(possiblyDone ? { possiblyDone } : {}),
        ...(possibleDuplicateOf === undefined ? {} : { possibleDuplicateOf }),
      })),
      ...answer,
    };
  }

  /** Every project the items are in takes the write, or the answer of the first that does not. */
  private admitItems(itemIds: readonly string[]): Admission<undefined, Refusal<object>> {
    const metadata = this.db
      .prepare(`SELECT id, project_id FROM outstanding_items WHERE id IN (${itemIds.map(() => "?").join(", ")})`)
      .all(...itemIds) as Array<{ id: string; project_id: string }>;
    for (const projectId of new Set(metadata.map((row) => row.project_id))) {
      const policy = this.dependencies.checkProjectById(projectId);
      if (!policy.allowed) return { refused: refusal(policy, {}) };
    }
    return { found: undefined };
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
    const admit = () => this.admitItems(itemIds);
    return writeAdmitted(this.db, admit, UNDER_LOCK, (): BatchUpdateOutstandingItemStatusResult => {
      const rows = this.rowsOfItems(itemIds);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const invalidItemIds = itemIds.filter((id) => !byId.has(id));
      if (invalidItemIds.length) return { outcome: "rejected", reason: "invalid_items", invalidItemIds };
      const conflict = this.statusConflict(rows, input);
      if (conflict) return conflict;
      const at = nowIso();
      const updatedItemIds: string[] = [];
      for (const id of itemIds) {
        const row = byId.get(id)!;
        if (row.status === status) continue;
        moveItem(this.db, { id, projectId: row.project_id, from: row.status }, status, { source: "web", at });
        row.status = status;
        updatedItemIds.push(id);
      }
      // Re-read so the closing reflects the events just appended.
      const fresh = new Map(this.rowsOfItems(itemIds).map((row) => [row.id, row]));
      return {
        outcome: "outstanding_items_updated",
        items: itemIds.map((id) => shownItem(toOutstandingItem(fresh.get(id) ?? byId.get(id)!))),
        updatedItemIds,
        duplicate: updatedItemIds.length === 0,
      };
    });
  }

  /** Asked in the write transaction: the answer when an item is no longer as the person's screen showed it. */
  private statusConflict(
    rows: readonly OutstandingItemRow[],
    seen: OutstandingItemSeen,
  ): OutstandingItemStatusConflict | undefined {
    const items = changedItems(rows.map(toOutstandingItem), seen);
    if (!items.length) return undefined;
    return { outcome: "rejected", reason: "status_conflict", invalidItemIds: items.map(({ id }) => id), items };
  }

  public updateStatus(
    itemId: string,
    status: OutstandingItemStatus,
    source: OutstandingItemEventSource,
    seen: OutstandingItemSeen = {},
  ): UpdateOutstandingItemStatusResult {
    const projectRow = this.db.prepare("SELECT project_id FROM outstanding_items WHERE id = ?").get(itemId) as
      { project_id: string } | undefined;
    if (!projectRow) return { outcome: "not_found", itemId };
    const policy = this.dependencies.checkProjectById(projectRow.project_id);
    if (!policy.allowed || !policy.project) {
      return refusal(policy, { itemId });
    }

    const admit = (): Admission<StoredItem, UpdateOutstandingItemStatusResult> => {
      const row = this.db
        .prepare(
          `SELECT ${itemRowColumns()} FROM outstanding_items i
           JOIN sessions s ON s.id = i.source_session_id AND s.project_id = i.project_id
           WHERE i.id = ? AND i.project_id = ? AND s.voided_at IS NULL`,
        )
        .get(itemId, projectRow.project_id) as StoredItem | undefined;
      if (!row) return { refused: { outcome: "not_found", itemId } };
      const asked = admission(this.dependencies.checkProjectById(row.project_id), { itemId });
      return "refused" in asked ? asked : { found: row };
    };
    return writeAdmitted(this.db, admit, UNDER_LOCK, (row): UpdateOutstandingItemStatusResult => {
      const conflict = this.statusConflict(this.rowsOfItems([itemId]), seen);
      if (conflict) return conflict;
      const duplicate = row.status === status;
      if (!duplicate) {
        const item = { id: itemId, projectId: row.project_id, from: row.status };
        moveItem(this.db, item, status, { source, at: nowIso() });
      }
      const updated = this.getRow(itemId);
      return updated
        ? { outcome: "outstanding_item_updated", item: shownItem(toOutstandingItem(updated)), duplicate }
        : { outcome: "not_found", itemId };
    });
  }

  /**
   * The status now of each item of a Session's `nextSteps` and who gave it, by position. Which row an item is follows
   * `membership`, as a write of the list decides it; an item it gives no row is `unknown`. One statement, over the
   * Session's own rows.
   */
  public nextStepStatuses(sessionId: string, nextSteps: readonly string[]): NextStepStatus[] {
    if (nextSteps.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT i.id, i.position, i.text, i.status, i.retired_at AS retiredAt, i.updated_at AS updatedAt,
                ${CLOSING_SQL} AS closing
         FROM ${throughIndex("idx_outstanding_items_session", "i")} WHERE i.source_session_id = ?`,
      )
      .all(sessionId) as unknown as Array<
      MemberRow & { status: OutstandingItemStatus; updatedAt: string; closing: string | null }
    >;
    // A read moves no row: `retireAt` only has to mark the rows no item takes.
    const { place } = membership(listItems(nextSteps), rows, rankListed, { retireAt: (row) => row.updatedAt });
    const statusAt = new Map<number, NextStepStatus>();
    for (const row of rows) {
      const { position, retiredAt } = place.get(row.id)!;
      if (retiredAt !== null) continue;
      statusAt.set(position, { status: row.status, ...readClosing(row.closing) });
    }
    // `listItems` leaves blank items out, so they take no place.
    let listed = 0;
    return nextSteps.map((item) => {
      const found = listItems([item]).length === 0 ? undefined : statusAt.get(listed++);
      return found ?? { status: "unknown" };
    });
  }

  /**
   * The items of the Session that an Agent's list does not close by leaving them out: `inReview` await a person's
   * cleanup review, and `wanted` a person added or opened again, so the Agent may never have read of it. A wanted one
   * can still be the item the list has in other words; one in review stays as the review shows it.
   */
  private keptOpen(sessionId: string, projectId: string): KeptOpen {
    const idsOf = (rows: unknown[]) => new Set((rows as Array<{ id: string }>).map(({ id }) => id));
    const inReview = this.db
      .prepare(
        `SELECT ci.item_id AS id FROM ${OPEN_CLEANUP_SNAPSHOTS}
                   WHERE ${OPEN_CLEANUP_REQUEST} AND r.project_id = ? AND ci.source_session_id = ?`,
      )
      .all(projectId, sessionId);
    const wanted = this.db
      .prepare(
        `SELECT i.id FROM outstanding_items i
         WHERE i.source_session_id = ? AND i.status = 'pending' AND ${WANTED_SQL}`,
      )
      .all(sessionId);
    return { inReview: idsOf(inReview), wanted: idsOf(wanted) };
  }

  /** How many items of the Session are off its list and open all the same, for an Agent to know (`keptOpen`). */
  public openOffList(sessionId: string, projectId: string): ItemsLeftOpen | undefined {
    const off = prepared(
      this.db,
      `SELECT id FROM outstanding_items
       WHERE source_session_id = ? AND status = 'pending' AND retired_at IS NOT NULL`,
    ).all(sessionId) as Array<{ id: string }>;
    if (off.length === 0) return undefined;
    const { inReview, wanted } = this.keptOpen(sessionId, projectId);
    const heldForReview = off.filter(({ id }) => inReview.has(id)).length;
    const held = off.filter(({ id }) => inReview.has(id) || wanted.has(id)).length;
    return held > 0 ? { held, heldForReview } : undefined;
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
    /**
     * Whether nobody could read the list before this write: what this one leaves out is then no choice of its writer,
     * who may not have known of it, so it stays open off the list.
     */
    listUnread = false,
  ): OutstandingItemSync {
    const existing = prepared(
      this.db,
      `SELECT id, position, text, status, retired_at AS retiredAt, updated_at AS updatedAt,
                created_at AS createdAt
         FROM outstanding_items WHERE source_session_id = ? ORDER BY position, id`,
    ).all(sessionId) as unknown as Array<MemberRow & { updatedAt: string; createdAt: string }>;
    const kept: KeptOpen =
      source === "agent" && existing.some((row) => row.status === "pending")
        ? this.keptOpen(sessionId, projectId)
        : { inReview: new Set(), wanted: new Set() };
    const words = listItems(asSent);
    const stored = listItems(nextSteps);
    if (words.length !== stored.length) throw new Error("A masked list keeps its length.");
    const known = readAsStored(existing, (row) => row.retiredAt === null);
    const { place, create, adopted } = membership(words, known, rankListed, {
      stored,
      // Only an open item still in the list can have been reworded.
      adopt: (open, unused) => {
        const candidates = unused.filter(
          (row) => row.retiredAt === null && row.status === "pending" && !kept.inReview.has(row.id),
        );
        const byId = new Map(candidates.map((row) => [row.id, row]));
        return pairRewordedItems(candidates, open).map((pair) => [pair.index, byId.get(pair.id)!]);
      },
      // A status someone already chose keeps a time of its own, so it never reads as closed by leaving.
      retireAt: (row) => (row.status === "not_needed" ? row.createdAt : updatedAt),
    });
    /** Close what left the list on this write, and reopen what leaving had closed and the list holds again. */
    const turned: Array<{ id: string; to: OutstandingItemStatus }> = [];
    const off = { inReview: 0, wanted: 0, unlisted: 0 };
    for (const row of existing) {
      const placement = place.get(row.id)!;
      // A row behind the list keeps the words it is stored with.
      const next = placement.retiredAt === null ? placement : { ...placement, text: row.text };
      place.set(row.id, next);
      const to = turnedByList(row, next.retiredAt === null);
      if (to === undefined) continue;
      const why = to === "not_needed" ? staysOpen(row.id, kept, listUnread) : undefined;
      if (why) {
        off[why] += 1;
        continue;
      }
      const at = moveItem(this.db, { id: row.id, projectId, from: row.status }, to, {
        source,
        actorSessionId,
        at: updatedAt,
      });
      // The row left at the version that closed it: that is how leaving is told from a choice (`closedByLeaving`).
      if (to === "not_needed") place.set(row.id, { ...next, retiredAt: at });
      turned.push({ id: row.id, to });
    }
    applyMembership(this.db, "outstanding_items", existing, place);
    const insert = prepared(
      this.db,
      `INSERT INTO outstanding_items
         (id, source_session_id, project_id, position, text, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
    );
    for (const { position, text } of create) {
      const id = randomUUID();
      insert.run(id, sessionId, projectId, position, text, updatedAt, updatedAt);
      appendEvent(this.db, id, projectId, null, "pending", source, actorSessionId, updatedAt);
    }
    // A closed row that turned is open again, and one behind the list has a place past it.
    const moved = new Set(turned.map(({ id }) => id));
    const closed = known.filter((row) => row.status !== "pending" && !moved.has(row.id));
    const closedPlaces = new Set(closed.map((row) => place.get(row.id)!.position));
    const held = off.inReview + off.wanted;
    return {
      unlisted: off.unlisted,
      summary: {
        created: create.length,
        retained: words.length - create.length - adopted.size,
        reworded: adopted.size,
        closed: turned.filter(({ to }) => to === "not_needed").length,
        ...(held > 0 ? { held } : {}),
        ...(off.inReview > 0 ? { heldForReview: off.inReview } : {}),
      },
      gained: gainsOpenWork(
        known.filter((row) => row.retiredAt === null && row.status === "pending").map(({ text }) => text),
        words.filter((_, position) => !closedPlaces.has(position)),
      ),
    };
  }

  public transitionForFinalize(
    request: Pick<FinalizeSessionInput, "resolvedOutstandingItemIds" | "supersededOutstandingItemIds">,
    projectId: string,
    actorSessionId: string,
    actorCompletedAt: string,
  ): FinalizeItemRefusals {
    // Its own items are those of the start record this call completes.
    const move = (ids: readonly string[] | undefined, status: "completed" | "not_needed") =>
      this.transitionPendingInTransaction(ids ?? [], projectId, actorSessionId, actorCompletedAt, status, "own")
        .unresolvedIds;
    const refused = {
      unresolvedIds: move(request.resolvedOutstandingItemIds, "completed"),
      unsupersededIds: move(request.supersededOutstandingItemIds, "not_needed"),
    };
    return {
      ...refused,
      reasons: this.explainRejections(projectId, {
        ...refused,
        ambiguous: new Set(),
        nextStepsLack: undefined,
        actorSessionId,
      }),
    };
  }

  public explainRejections(projectId: string, rejected: RejectedRequest): OutstandingItemRejectionReason[] {
    const ids = [...new Set([...rejected.unresolvedIds, ...rejected.unsupersededIds])];
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT i.id, i.project_id, i.status, i.source_session_id, ${REOPENED_SQL} AS reopened, ${WANTED_SQL} AS wanted,
                s.voided_at AS source_voided_at, ${EARLIER_THAN_ACTOR_SQL} AS source_earlier,
                (
                  SELECT r.id FROM ${OPEN_CLEANUP_SNAPSHOTS}
                  WHERE ${OPEN_CLEANUP_REQUEST} AND r.project_id = i.project_id AND ci.item_id = i.id
                ) AS held_request_id
         FROM outstanding_items i
         LEFT JOIN sessions s ON s.id = i.source_session_id
         WHERE i.id IN (${ids.map(() => "?").join(", ")})`,
      )
      .all(rejected.actorSessionId, rejected.actorSessionId, ...ids) as RejectionRow[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const codeFor = (id: string, list: OutstandingItemList): OutstandingItemRejectionCode | undefined => {
      if (rejected.ambiguous.has(id)) return "both_lists";
      const row = byId.get(id);
      const own = row?.source_session_id === rejected.actorSessionId;
      const superseded = list === "supersededOutstandingItemIds";
      if (superseded && !own && rejected.nextStepsLack) return rejected.nextStepsLack;
      if (!row) return "not_found";
      if (row.project_id !== projectId) return "other_project";
      if (row.status !== "pending") return CLOSED_CODES[row.status];
      if (row.reopened) return "reopened";
      if (row.source_voided_at) return "source_voided";
      if (row.held_request_id) return "held_by_cleanup";
      const notEarlier = own ? superseded && !row.wanted : row.source_earlier !== 1;
      return notEarlier ? "not_earlier" : undefined;
    };
    const reasons: OutstandingItemRejectionReason[] = [];
    for (const [list, listIds] of [
      ["resolvedOutstandingItemIds", rejected.unresolvedIds],
      ["supersededOutstandingItemIds", rejected.unsupersededIds],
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

  /** The ids asked for, against what the Session already moved; or the answer that refuses the Session. */
  private admitResolution(
    input: ResolveOutstandingItemsInput,
  ): Admission<AskedResolution, ResolveOutstandingItemsResult> {
    const { sessionId } = input;
    const actor = this.db
      .prepare("SELECT project_id, status, completed_at, voided_at, work_summary_json FROM sessions WHERE id = ?")
      .get(sessionId) as ActorRow | undefined;
    if (!actor) return { refused: notFoundSession(sessionId) };
    const current = this.dependencies.checkProjectById(actor.project_id);
    if (!current.allowed) return { refused: refusal(current, { sessionId }) };
    const { projectStatus } = current;
    if (actor.voided_at) {
      const reason = "已作廢的 Session 不可結案未結項；請先還原。";
      return { refused: refusal({ projectStatus, reason }, { sessionId, code: "session_voided" }) };
    }
    if (actor.status !== "finalized") {
      const reason = "Session 尚未完成 finalize。";
      return { refused: refusal({ projectStatus, reason }, { sessionId, code: "session_not_finalized" }) };
    }
    const resolvedRequested = input.resolvedOutstandingItemIds ?? [];
    const supersededRequested = input.supersededOutstandingItemIds ?? [];
    const supersededSet = new Set(supersededRequested);
    const ambiguous = new Set(resolvedRequested.filter((id) => supersededSet.has(id)));
    // applied ⟺ this Session gave the item the status ∧ the item has it now: reported as applied, not as a warning.
    const completedBefore = this.closedByActorSession(sessionId, "completed");
    const notNeededBefore = this.closedByActorSession(sessionId, "not_needed");
    const appliedResolved = resolvedRequested.filter((id) => !ambiguous.has(id) && completedBefore.has(id));
    const appliedSuperseded = supersededRequested.filter((id) => !ambiguous.has(id) && notNeededBefore.has(id));
    const already = { completedBefore, notNeededBefore, appliedResolved, appliedSuperseded };
    return { found: { actor, resolvedRequested, supersededRequested, ambiguous, ...already } };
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
    const admit = () => this.admitResolution(input);
    const replay = (found: AskedResolution) => alreadyResolved(sessionId, found);
    return writeAdmitted(this.db, admit, replay, (found): ResolveOutstandingItemsResult => {
      const { actor, resolvedRequested, supersededRequested, ambiguous, completedBefore, notNeededBefore } = found;
      const { appliedResolved, appliedSuperseded } = found;
      const { values, marks } = readFields("sessions", actor, ["workSummary"]);
      const nextStepsLack = nextStepsLackOf(values.workSummary?.nextSteps, marks);
      const updatedAt = nowIso();
      const resolution = this.transitionPendingInTransaction(
        resolvedRequested.filter((id) => !ambiguous.has(id) && !completedBefore.has(id)),
        actor.project_id,
        sessionId,
        updatedAt,
        "completed",
        "own",
      );
      const supersession = this.transitionPendingInTransaction(
        supersededRequested.filter((id) => !ambiguous.has(id) && !notNeededBefore.has(id)),
        actor.project_id,
        sessionId,
        updatedAt,
        "not_needed",
        // What replaces an item of other work is a next step of this one; its own wanted item may just not be needed.
        nextStepsLack ? "wantedAlone" : "wanted",
      );
      const unresolvedIds = [...new Set([...resolution.unresolvedIds, ...ambiguous])];
      const unsupersededIds = [...new Set([...supersession.unresolvedIds, ...ambiguous])];
      const reasons = this.explainRejections(actor.project_id, {
        unresolvedIds,
        unsupersededIds,
        ambiguous,
        nextStepsLack,
        actorSessionId: sessionId,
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
                  "部分指定項目無效、已處理、跨專案、來源 Session 已作廢、正在整理待審、來源不早於本 Session、要取代本 Session 自己而不是使用者加的項目、本 Session 未提供 nextSteps 或讀不出來、或同時指定完成與取代，因此維持原狀。",
              },
            }
          : {}),
      };
    });
  }

  /** The items that have the status now by the Session. */
  private closedByActorSession(actorSessionId: string, status: "completed" | "not_needed"): Set<string> {
    const rows = this.db.prepare(`SELECT i.id FROM ${APPLIED_ITEMS_SQL} AND i.status = ?`).all(actorSessionId, status);
    return new Set((rows as Array<{ id: string }>).map(({ id }) => id));
  }

  /**
   * Items the Session itself dropped from nextSteps are a rewrite, not a supersession.
   */
  public notNeededByActorSession(sessionId: string): NotNeededItems {
    const rows = prepared(
      this.db,
      `SELECT DISTINCT i.id, i.source_session_id, i.position FROM ${APPLIED_ITEMS_SQL} AND i.status = 'not_needed'
       ORDER BY i.position, i.id`,
    ).all(sessionId) as Array<{ id: string; source_session_id: string }>;
    return {
      supersededIds: rows.filter((row) => row.source_session_id !== sessionId).map((row) => row.id),
      rewrittenIds: rows.filter((row) => row.source_session_id === sessionId).map((row) => row.id),
    };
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
    const rows = prepared(
      this.db,
      `SELECT ${itemColumns(PROJECT_NAME_SQL("i"), (column) => `s.${column}`)}
         FROM ${byIdList("idx_outstanding_items_session", "i")} ON i.source_session_id = ids.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "s")}
           ON s.id = +i.source_session_id AND s.project_id = +i.project_id
         WHERE i.status = 'pending' AND s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("i")}
         ORDER BY i.source_session_id, i.position, i.id`,
    ).all(idListJson(sessionIds)) as OutstandingItemRow[];
    return rows.map(toOutstandingItem);
  }

  private transitionPendingInTransaction(
    itemIds: readonly string[],
    projectId: string,
    actorSessionId: string,
    updatedAt: string,
    status: "completed" | "not_needed",
    reach: keyof typeof REACH_SQL,
  ): { resolvedIds: string[]; unresolvedIds: string[] } {
    const requestedIds = [...new Set(itemIds)];
    if (requestedIds.length === 0) return { resolvedIds: [], unresolvedIds: [] };
    const placeholders = requestedIds.map(() => "?").join(", ");
    const actor = reach === "wantedAlone" ? [actorSessionId] : [actorSessionId, actorSessionId];
    const pending = prepared(
      this.db,
      `SELECT i.id FROM outstanding_items i
         JOIN sessions s ON s.id = i.source_session_id AND s.project_id = i.project_id
         WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM ${OPEN_CLEANUP_SNAPSHOTS}
             WHERE ${OPEN_CLEANUP_REQUEST} AND r.project_id = i.project_id AND ci.item_id = i.id
           )
           AND ${REACH_SQL[reach]}
           AND NOT ${REOPENED_SQL}
           AND i.id IN (${placeholders})`,
    ).all(projectId, ...actor, actorSessionId, ...requestedIds) as Array<{ id: string }>;
    for (const { id } of pending) {
      moveItem(this.db, { id, projectId, from: "pending" }, status, { source: "agent", actorSessionId, at: updatedAt });
    }
    const resolvedIds = pending.map(({ id }) => id);
    const resolved = new Set(resolvedIds);
    return { resolvedIds, unresolvedIds: requestedIds.filter((id) => !resolved.has(id)) };
  }

  private rowsOfItems(itemIds: readonly string[]): OutstandingItemRow[] {
    return prepared(this.db, baseSelect("")).all(idListJson(itemIds)) as OutstandingItemRow[];
  }

  private getRow(itemId: string): OutstandingItemRow | undefined {
    return this.rowsOfItems([itemId])[0];
  }
}
