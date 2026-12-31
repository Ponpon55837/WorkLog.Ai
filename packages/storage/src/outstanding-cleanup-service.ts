import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  CancelOutstandingCleanupRequestResult,
  CreateOutstandingCleanupRequestInput,
  CreateOutstandingCleanupRequestResult,
  OutstandingCleanupContextQuery,
  OutstandingCleanupCompletedAfterRequest,
  OutstandingCleanupContextResult,
  OutstandingCleanupEvidenceIssue,
  OutstandingCleanupEvidenceIssueCode,
  OutstandingCleanupItem,
  OutstandingCleanupProposal,
  OutstandingCleanupProposalKind,
  OutstandingCleanupProposalListResult,
  OutstandingCleanupProposalQuery,
  OutstandingCleanupRequestCursorQuery,
  OutstandingCleanupRequestCursorResult,
  OutstandingCleanupRequestListResult,
  OutstandingCleanupRequestQuery,
  OutstandingCleanupRequestStatus,
  OutstandingCleanupSession,
  OutstandingItemStatus,
  PolicyDecision,
  ProjectIdSkippedResult,
  RequestOutstandingCleanupResult,
  SubmitOutstandingCleanupProposalsInput,
  SubmitOutstandingCleanupProposalsResult,
} from "@work-intelligence/core";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  OUTSTANDING_CLEANUP_VERDICT_STATUSES,
  VERIFICATION_STATUSES,
  answerFrameLength,
  itemWeight,
  serializedLength,
  widestCompleteness,
  type Completeness,
  isElsewhereStatus,
  isWorkableStatus,
} from "@work-intelligence/core";
import { CLEANUP_CONTEXT_ITEMS_PAGE_LIMIT, CLEANUP_CONTEXT_SESSIONS_PAGE_LIMIT } from "@work-intelligence/schema";
import { nowIso, sliceWholeCharacters } from "@work-intelligence/shared";
import { prepared } from "./prepared-statements.js";
import { closedRequestReason, currentRequest, openStatusSql } from "./request-statuses.js";
import { advancedAtSql } from "./version-rank.js";
import { readConnectionDatabaseId } from "./data-revision-cache.js";
import { createPageInfo } from "./pagination.js";
import { throughIndex } from "./database-schema.js";
import {
  LISTED_REQUESTS_ORDER,
  listedRequestsOf,
  OPEN_CLEANUP_REQUEST,
  OPEN_CLEANUP_REQUESTS,
  OPEN_CLEANUP_SNAPSHOTS,
  readCleanupRequestPage,
  REQUEST_SELECT,
  toRequest,
  type RequestRow,
} from "./outstanding-cleanup-requests.js";
import { byIdList, idListJson, TRACKED_PROJECT_IDS_SQL, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import {
  firstPageTotal,
  readKeysetCursor,
  resumeCursor,
  runKeyset,
  type KeysetRefusal,
  type KeysetSpec,
} from "./query/keyset.js";
import type { CursorValue } from "./query/cursor-codec.js";
import { redactText } from "./secret-redaction.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { sessionCheckout } from "./session-record-codecs.js";
import { itemVersion } from "./outstanding-item-version.js";
import { newerFirst } from "./query/session-order.js";
import { sessionColumns, type SessionRow } from "./session-repository.js";
import { storedSource, withSource, type Sourced } from "./session-source.js";
import { recordedVerification } from "./session-verification.js";
import { parseVerification } from "./stored-json.js";
import { existingColumns } from "./stored-times.js";
import { refusal } from "./policy-helper.js";
import { admission, forFolder, UNDER_LOCK, writeAdmitted, writeFor } from "./observation-stamp.js";
import { settledStatus } from "./request-settlement.js";

interface CleanupDependencies {
  checkProjectById(projectId: string): PolicyDecision;
  checkProjectRoot(projectRoot: string): PolicyDecision;
}

type CleanupContext = Extract<OutstandingCleanupContextResult, { outcome: "outstanding_cleanup_context" }>;
type CleanupContextRefused = Exclude<OutstandingCleanupContextResult, CleanupContext>;
type AfterRequestSession = OutstandingCleanupCompletedAfterRequest["sessions"][number];

/** How a reader is given the Sessions of a context; what it is given is what the answer's budget weighs. */
interface CleanupSessionForm<Later, After> {
  later: (session: OutstandingCleanupSession) => Later;
  after: (session: AfterRequestSession, checkout: string | null) => After;
}
type CleanupContextOf<Later, After> = Omit<CleanupContext, "sessions" | "completedAfterRequest"> & {
  sessions: Later[];
  completedAfterRequest?: Omit<OutstandingCleanupCompletedAfterRequest, "sessions"> & { sessions: After[] };
};

/** A Session with its place in the order `(completed_at, walk_seq)`. */
type OrderedSessionRow = SessionRow & { walk_seq: number };

type SnapshotRow = {
  id: string;
  request_id: string;
  project_id: string;
  item_id: string;
  source_session_id: string;
  position: number;
  text: string;
  item_updated_at: string;
  source_updated_at: string;
  source_fingerprint: string;
  source_completed_at: string;
  examined_submission_id: string | null;
  current_status: string;
  current_updated_at: string;
  current_text: string;
};

type ProposalRow = {
  id: string;
  request_id: string;
  project_id: string;
  request_item_id: string;
  submission_id: string;
  target_status: "completed" | "not_needed";
  kind: OutstandingCleanupProposalKind;
  reason: string;
  review_status: "pending" | "accepted" | "rejected";
  created_at: string;
  decided_at: string | null;
};

type EvidenceRow = {
  proposal_id: string;
  session_id: string;
  session_updated_at: string;
  session_fingerprint: string;
  session_completed_at: string;
};

const REQUEST_CLOSED_HINT =
  "請求已完成、已取消，或正在另一台電腦進行中（elsewhere），這裡不接受提交，不要重試。仍 pending 的項目請用 work_request_outstanding_cleanup 開新請求（會再次納入）。";
const MAX_SNAPSHOT_ITEMS = 10_000;
const COMPLETED_AFTER_REQUEST_LIMIT = 10;
/** REST and the Web are given what is stored; an Agent, where each Session was made as well. */
export const STORED_SESSIONS: CleanupSessionForm<OutstandingCleanupSession, AfterRequestSession> = {
  later: (session) => session,
  after: (session) => session,
};
export const SOURCED_SESSIONS: CleanupSessionForm<Sourced<OutstandingCleanupSession>, Sourced<AfterRequestSession>> = {
  later: withSource,
  after: (session, checkout) => ({ ...session, checkout: storedSource(checkout) }),
};
const CONTEXT_HINT =
  "把 completeness.nextCursor 當作 cursor 讀到 complete：先是固定項目，接著是之後完成的來源 Session（sessions）。截短摘要只是指標，請讀完整 Session 核對成果與 PR。明確完成或已被取代才提交附證據 ID 的 verdict；範圍排除或已知限制、沒有後續動作的項目用 acknowledged（只需理由）。completedAfterRequest（僅第 1 頁）列出請求開立後才完成的 Session 指標（id、標題、完成時間與總數）：它們也可作為證據，先用 work_get_session 讀完整內容再引用，不在 sessions 清單內。證據不足只回報已檢查、不提交 verdict（請求未完成前，之後讀到證據可再提交該項目的 verdict；全部項目都檢視過後請求即完成，需用 work_request_outstanding_cleanup 開新請求）。stale 項目不提交；verdict 會立即變更項目狀態，使用者可在 Web 重新開啟。";
/**
 * One project's live Sessions completed in a range, newest first: a seek of the (project, voided, completed) index.
 * Unnamed, the statistics chose between it and the project's other Session indexes.
 */
const PROJECT_LIVE_SESSIONS = throughIndex("idx_sessions_project_voided_completed", "s");
/** One request's snapshot rows in position order, from the unique (request, position) key. */
const REQUEST_PAGE = throughIndex("sqlite_autoindex_outstanding_cleanup_request_items_3", "ci");
/**
 * A request's snapshot in position order. The rows are written once, when the request opens, at positions 0..n-1, and a
 * row's position never changes, so the key is unique and fixed: a read that follows the cursor reads every item once.
 */
const CLEANUP_CONTEXT_ITEMS: KeysetSpec<SnapshotRow> = {
  ...KEYSET_CURSOR_SHAPES.cleanupContextItems,
  class: "walk",
  columns: [{ sql: "ci.position", direction: "asc", kind: "integer", read: (row) => row.position }],
  defaultLimit: CLEANUP_CONTEXT_ITEMS_PAGE_LIMIT,
  maxLimit: CLEANUP_CONTEXT_ITEMS_PAGE_LIMIT,
};
/**
 * The later Sessions of a cleanup context, newest first: `(completed_at, walk_seq)` descending, the order of
 * `PROJECT_LIVE_SESSIONS`. A display list: a Session voided, or newly finalized, between pages leaves or joins it without
 * moving the others, but a start record rewritten in place takes its new completion time, and a read already past both
 * times can miss or repeat it (`keyset-callers.test.ts` names this read).
 */
const CLEANUP_LATER_SESSIONS: KeysetSpec<OrderedSessionRow> = {
  ...KEYSET_CURSOR_SHAPES.cleanupLaterSessions,
  class: "display",
  columns: [
    { sql: "s.completed_at", direction: "desc", kind: "timestamp", read: (row) => row.completed_at },
    { sql: "s.walk_seq", direction: "desc", kind: "integer", read: (row) => row.walk_seq },
  ],
  defaultLimit: CLEANUP_CONTEXT_SESSIONS_PAGE_LIMIT,
  maxLimit: CLEANUP_CONTEXT_SESSIONS_PAGE_LIMIT,
};

/**
 * The instant one millisecond after `instant`: stored instants are canonical and to the millisecond, so `x <= instant`
 * iff `x < nextInstant(instant)`, which writes an inclusive bound as a key range's exclusive end.
 */
function nextInstant(instant: string): string {
  return new Date(Date.parse(instant) + 1).toISOString();
}
/**
 * The snapshot rows `walk` reads (alias `ci`), each with its item's current state by the item's key. Joined without
 * names, the statistics chose which side drove and which index read the snapshots of a list of ids.
 */
function snapshotSelect(walk: string, joined = ""): string {
  return `SELECT ci.*, i.status AS current_status, i.updated_at AS current_updated_at, i.text AS current_text${joined}
  FROM ${walk}
  CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_items_1", "i")} ON i.id = ci.item_id AND i.project_id = ci.project_id`;
}

/** The source Session columns a context item reads: its title, and what `snapshotIsStale` compares. */
const SOURCE_COLUMNS = [
  "id",
  "project_id",
  "status",
  "title",
  "summary",
  "work_summary_json",
  "verification_json",
  "completed_at",
  "created_at",
  "updated_at",
  "commit_sha",
  "git_branch",
  "checkout",
  "changed_files_json",
  "changed_files_confirmed",
  "changed_files_provenance_json",
  "changed_file_changes_json",
  "voided_at",
] as const;

type SourceColumn = (typeof SOURCE_COLUMNS)[number];
type SnapshotWithSourceRow = SnapshotRow & { [K in SourceColumn as `src_${K}`]: unknown };

/**
 * A context page's snapshot rows, each with its source Session in the same statement: one primary-key seek per row
 * (a nested-loop join), so a page of k items is one statement of k + 1 rows whatever k is, not one read per source.
 * A source that is gone or now in another project leaves the `src_` columns NULL (the item reads as stale).
 */
function snapshotWithSourceSelect(walk: string): string {
  const columns = SOURCE_COLUMNS.map((column) => `, s.${column} AS src_${column}`).join("");
  return `${snapshotSelect(walk, columns)}
  LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = ci.source_session_id AND s.project_id = ci.project_id`;
}

/** The source Session a context row carries, or undefined when it is gone or moved. */
function sourceOf(row: SnapshotWithSourceRow): SessionRow | undefined {
  if (row.src_id === null) return undefined;
  return Object.fromEntries(SOURCE_COLUMNS.map((column) => [column, row[`src_${column}`]])) as unknown as SessionRow;
}

/** A snapshot row as the Agent reads it, with the source Session its page statement joined. */
function contextItem(row: SnapshotWithSourceRow): OutstandingCleanupItem {
  const source = sourceOf(row);
  const text = bounded(row.text, 400);
  const title = bounded(source?.title ?? "", 160);
  return {
    id: row.item_id,
    sourceSessionId: row.source_session_id,
    sourceSessionTitle: title.text,
    sourceSessionCompletedAt: row.source_completed_at,
    text: text.text,
    ...(text.truncated ? { textTruncated: true } : {}),
    ...(title.truncated ? { sourceSessionTitleTruncated: true } : {}),
    examined: Boolean(row.examined_submission_id),
    stale: snapshotIsStale(row, source),
  };
}

function parseObject(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function bounded(value: string, limit: number): { text: string; truncated: boolean } {
  return { text: sliceWholeCharacters(value, 0, limit), truncated: value.length > limit };
}

function validIds(ids: readonly string[], max = 100, min = 1): boolean {
  return (
    ids.length >= min &&
    ids.length <= max &&
    new Set(ids).size === ids.length &&
    ids.every((id) => typeof id === "string" && Boolean(id.trim()) && id === id.trim() && id.length <= 200)
  );
}

/**
 * The Session columns a cleanup snapshot's fingerprint covers, in the order it hashes them. A fingerprint a snapshot
 * stored is the hash of these columns' values as they were, so a column is added at the end and only for a row that
 * holds a value in it; the columns a read of a database under upgrade names are these, those the database has.
 */
const FINGERPRINT_COLUMNS = [
  "title",
  "summary",
  "work_summary_json",
  "verification_json",
  "completed_at",
  "commit_sha",
  "git_branch",
  "changed_files_json",
  "changed_files_confirmed",
  "changed_files_provenance_json",
  "changed_file_changes_json",
  "voided_at",
] as const satisfies readonly (keyof SessionRow)[];

/**
 * The column the fingerprint adds after those, only for a row that holds a value in it (migration 68): where the commit
 * and the branch were observed is part of what a reviewer saw. A row without one hashes the array it always did, so no
 * snapshot taken before the column is stale for it; the same row with its checkout changed hashes a longer array.
 */
const FINGERPRINT_TAIL_COLUMN = "checkout" as const satisfies keyof SessionRow;

type FingerprintColumn = (typeof FINGERPRINT_COLUMNS)[number] | typeof FINGERPRINT_TAIL_COLUMN;

function sessionFingerprint(row: Pick<SessionRow, (typeof FINGERPRINT_COLUMNS)[number] | "checkout">): string {
  const checkout = row[FINGERPRINT_TAIL_COLUMN];
  return createHash("sha256")
    .update(
      JSON.stringify([
        ...FINGERPRINT_COLUMNS.map((column) => row[column] ?? (column === "changed_files_confirmed" ? 0 : null)),
        ...(checkout === null || checkout === undefined ? [] : [checkout]),
      ]),
    )
    .digest("hex");
}

/**
 * Each snapshot row of an open cleanup request whose source Session is still there, by row id: the fingerprint it stored
 * and the one its source has now (carried across migration 57's respelling, `stored-time-hashes.ts`).
 */
export function openSnapshotFingerprints(db: DatabaseSync): Map<string, { stored: string; current: string }> {
  // The columns of the fingerprint this database has, not the latest schema's Session columns: the read runs inside
  // migration 57, on schema 56, and after it on every later one the upgrade has reached.
  const present = existingColumns(db, "sessions");
  const columns = [...FINGERPRINT_COLUMNS, FINGERPRINT_TAIL_COLUMN]
    .filter((column) => present.has(column))
    .map((column) => `s.${column}`)
    .join(", ");
  const rows = db
    .prepare(
      `SELECT ci.id AS snapshot_id, ci.source_fingerprint AS stored, ${columns}
       FROM ${OPEN_CLEANUP_SNAPSHOTS}
       JOIN sessions s ON s.id = ci.source_session_id
       WHERE ${OPEN_CLEANUP_REQUEST}`,
    )
    .all() as Array<Pick<SessionRow, FingerprintColumn> & { snapshot_id: string; stored: string }>;
  return new Map(rows.map((row) => [row.snapshot_id, { stored: row.stored, current: sessionFingerprint(row) }]));
}

function sessionVersion(row: SessionRow): string {
  return row.updated_at ?? row.created_at;
}

function skippedProject(projectId: string, policy: PolicyDecision): ProjectIdSkippedResult {
  return refusal(policy, { projectId });
}

function snapshotIsStale(row: SnapshotRow, source: SessionRow | undefined): boolean {
  return (
    !source ||
    Boolean(source.voided_at) ||
    source.status !== "finalized" ||
    source.project_id !== row.project_id ||
    row.current_status !== "pending" ||
    row.current_updated_at !== row.item_updated_at ||
    row.current_text !== row.text ||
    sessionFingerprint(source) !== row.source_fingerprint
  );
}

/** `origin` is the Session the item came from: evidence completed after it in the order every list shows. */
function evidenceIssue(
  source: OrderedSessionRow | undefined,
  origin: OrderedSessionRow | undefined,
  row: SnapshotRow,
  now: string,
): OutstandingCleanupEvidenceIssueCode | undefined {
  if (!source || source.project_id !== row.project_id) return "not_found_or_other_project";
  if (source.voided_at) return "voided";
  if (source.status !== "finalized") return "not_finalized";
  if (source.execution_status !== "completed") return "not_completed";
  if (!origin || newerFirst(source, origin) >= 0) return "not_later_than_source";
  if (source.completed_at > now) return "completed_in_future";
  return undefined;
}

function safePullRequest(reference: string): boolean {
  try {
    const url = new URL(reference);
    return url.protocol === "https:" && !url.username && !url.password && /\/pull\/\d+(?:\/|$)/.test(url.pathname);
  } catch {
    return false;
  }
}

type OpenedCleanupRequest = Exclude<CreateOutstandingCleanupRequestResult, ProjectIdSkippedResult>;

export class OutstandingCleanupService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: CleanupDependencies,
  ) {}

  public listRequests(input: OutstandingCleanupRequestQuery = {}): OutstandingCleanupRequestListResult {
    const scope = this.listScope(input);
    if ("outcome" in scope) return scope;
    const { select, where, parameters } = this.listedOf(scope.projectId, input.status);
    const total = this.countListed(scope.projectId, input.status);
    const pageInfo = createPageInfo(input.page, input.pageSize ?? 5, total, 100);
    const rows = prepared(this.db, `${select} ${where} ${LISTED_REQUESTS_ORDER} LIMIT ? OFFSET ?`).all(
      ...parameters,
      pageInfo.pageSize,
      (pageInfo.page - 1) * pageInfo.pageSize,
    ) as RequestRow[];
    return { outcome: "outstanding_cleanup_requests", requests: rows.map(toRequest), pageInfo };
  }

  /**
   * The whole list of a checked project, or of every tracked one, which are read once. An open status reads the open
   * requests alone, at most one per project (`listedRequestsOf`).
   */
  private listedOf(projectId: string | undefined, status: OutstandingCleanupRequestStatus | undefined) {
    const listed = listedRequestsOf(status);
    return {
      ...listed,
      where: `WHERE ${projectId ? "r.project_id = ?" : TRACKED_PROJECT_SQL("r")} ${listed.terms}`,
      parameters: [...(projectId ? [projectId] : []), ...(status ? [status] : [])],
    };
  }

  /** The exact number of requests both lists hold in all: O(the project's requests), or every request across projects. */
  private countListed(projectId: string | undefined, status: OutstandingCleanupRequestStatus | undefined): number {
    const { from, where, parameters } = this.listedOf(projectId, status);
    const row = prepared(this.db, `SELECT COUNT(*) AS count FROM ${from} ${where}`).get(...parameters);
    return (row as { count: number }).count;
  }

  /**
   * The Agent's read of the requests, by cursor (`readCleanupRequestPage`): newest first, each page cut by its answer's
   * budget, the exact total beside the first. A scoped read names its project once. One read is one snapshot.
   */
  public listRequestsByCursor(input: OutstandingCleanupRequestCursorQuery): OutstandingCleanupRequestCursorResult {
    return runReadTransaction(this.db, () => this.requestsPage(input));
  }

  private requestsPage(input: OutstandingCleanupRequestCursorQuery): OutstandingCleanupRequestCursorResult {
    const scope = this.listScope(input);
    if ("outcome" in scope) return scope;
    const { projectId, project } = scope;
    const frame = project ? { project } : {};
    const answer = input.budget;
    const budget = answer && {
      capacity: answer.capacity - answer.frame(frame),
      weigh: (row: RequestRow) => answer.weigh(toRequest(row)),
    };
    const projects = projectId
      ? [projectId]
      : (this.db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map((row) => row.id);
    const page = readCleanupRequestPage(
      this.db,
      projects,
      { projectId, status: input.status },
      { cursor: input.cursor, limit: input.limit, ...(budget ? { budget } : {}) },
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    return {
      outcome: "outstanding_cleanup_requests",
      ...frame,
      items: page.items.map(toRequest),
      completeness: page.completeness,
      ...firstPageTotal(input.cursor, page, () => this.countListed(projectId, input.status)),
    };
  }

  /** The project a list is scoped to, through the policy gate (a root or an ID); none for a list across the tracked ones. */
  private listScope(
    input: Pick<OutstandingCleanupRequestQuery, "projectId" | "projectRoot">,
  ):
    | { projectId?: string; project?: { id: string; name: string } }
    | ProjectIdSkippedResult
    | Extract<OutstandingCleanupRequestListResult, { outcome: "skipped"; projectRoot?: string }> {
    if (input.projectRoot) {
      const decision = this.dependencies.checkProjectRoot(input.projectRoot);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      return { projectId: decision.project.id, project: { id: decision.project.id, name: decision.project.name } };
    }
    if (!input.projectId) return {};
    const policy = this.dependencies.checkProjectById(input.projectId);
    if (!policy.allowed || !policy.project) return skippedProject(input.projectId, policy);
    return { projectId: input.projectId, project: { id: policy.project.id, name: policy.project.name } };
  }

  /**
   * One page of a request's cleanup context from `cursor`: the snapshot's items in position order, then the later
   * Sessions newest first, as one read. Each page is the longest prefix of that sequence whose answer fits B, at least one
   * entry (`runKeyset` with a budget: keyset on `position`, then on `(completed_at, walk_seq)`, next-fit on the prefix);
   * a page whose items end goes on with the Sessions in the room left, and when not even the first Session fits there it
   * ends after its last item instead. The first page also carries completedAfterRequest, part of its frame F.
   * Cost per page: O(log N + k) rows, plus one pass over the snapshot's source times on a page that reads Sessions (their
   * lower end); the whole context O(N + pages).
   */
  public context<Later, After extends AfterRequestSession>(
    input: OutstandingCleanupContextQuery,
    form: CleanupSessionForm<Later, After>,
  ): CleanupContextOf<Later, After> | CleanupContextRefused {
    const request = this.openContext(input);
    if ("outcome" in request) return request;
    const scope = { databaseId: readConnectionDatabaseId(this.db) };
    const itemQuery = { filter: { requestId: request.id } };
    let from: readonly CursorValue[] | undefined;
    let sessionsCursor: string | undefined;
    if (input.cursor !== undefined) {
      const items = readKeysetCursor(CLEANUP_CONTEXT_ITEMS, input.cursor, itemQuery, scope);
      if (!("outcome" in items)) from = items;
      else if (items.reason === "other_query") sessionsCursor = input.cursor;
      else return { outcome: "invalid_cursor", reason: items.reason };
    }
    const completedAfterRequest =
      input.cursor === undefined
        ? this.completedAfterRequest(request.project_id, request.requested_at, form)
        : undefined;
    const frame: CleanupContextOf<Later, After> = {
      outcome: "outstanding_cleanup_context",
      request: toRequest(request),
      items: [],
      sessions: [],
      ...(completedAfterRequest ? { completedAfterRequest } : {}),
      hint: CONTEXT_HINT,
      truncated: false,
      completeness: [KEYSET_CURSOR_SHAPES.cleanupContextItems, KEYSET_CURSOR_SHAPES.cleanupLaterSessions]
        .map((shape) => widestCompleteness(shape))
        .reduce((wider, next) => (serializedLength(next) > serializedLength(wider) ? next : wider)),
    };
    const capacity = AGENT_ANSWER_CHARACTERS - answerFrameLength(frame);
    const answer = (
      items: OutstandingCleanupItem[],
      later: OutstandingCleanupSession[],
      completeness: Completeness,
    ): CleanupContextOf<Later, After> => ({
      ...frame,
      items,
      sessions: later.map(form.later),
      truncated:
        request.project_name.length > 160 ||
        items.some((item) => item.textTruncated || item.sourceSessionTitleTruncated) ||
        Boolean(completedAfterRequest?.sessions.some((session) => session.titleTruncated)) ||
        later.some(
          (session) =>
            session.titleTruncated ||
            session.summaryTruncated ||
            session.branchTruncated ||
            session.commitShaTruncated ||
            session.outcomesTruncated ||
            session.outcomesOmitted > 0 ||
            session.pullRequestsOmitted > 0,
        ),
      completeness,
    });

    if (sessionsCursor !== undefined) {
      const sessions = this.laterSessionPage(request, sessionsCursor, capacity, false, scope, form);
      if ("outcome" in sessions) return { outcome: "invalid_cursor", reason: sessions.reason };
      return answer([], sessions.items, sessions.completeness);
    }
    const built = new Map<number, OutstandingCleanupItem>();
    const itemPage = runKeyset(
      this.db,
      CLEANUP_CONTEXT_ITEMS as KeysetSpec<SnapshotWithSourceRow>,
      {
        ...itemQuery,
        cursor: input.cursor,
        budget: {
          capacity,
          weigh: (row: SnapshotWithSourceRow) => {
            const item = contextItem(row);
            built.set(row.position, item);
            return itemWeight(item);
          },
        },
      },
      (plan) => ({
        sql: `${snapshotWithSourceSelect(REQUEST_PAGE)} WHERE ci.request_id = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
        parameters: [request.id, ...plan.whereParameters],
      }),
      scope,
    );
    if ("outcome" in itemPage) return { outcome: "invalid_cursor", reason: itemPage.reason };
    const items = itemPage.items.map((row) => built.get(row.position)!);
    if (itemPage.completeness.state !== "complete") return answer(items, [], itemPage.completeness);
    const room = capacity - items.reduce((sum, item) => sum + itemWeight(item), 0);
    const sessions = this.laterSessionPage(request, undefined, room, items.length > 0, scope, form);
    if ("outcome" in sessions) return { outcome: "invalid_cursor", reason: sessions.reason };
    const last = itemPage.items[itemPage.items.length - 1];
    if (sessions.overflow && last) {
      return answer(items, [], {
        state: "partial",
        reason: "response_budget",
        nextCursor: resumeCursor(CLEANUP_CONTEXT_ITEMS, last, from, itemQuery, scope),
      });
    }
    return answer(items, sessions.items, sessions.completeness);
  }

  /**
   * A page of the Sessions that can be evidence for the snapshot: the project's live, finalized, completed Sessions
   * created by the request and completed after its earliest item's source and by the request, newest first. The range
   * `[floor, requestedAt]` is the key range `[floor, next(requestedAt))` on stored instants (canonical, to the
   * millisecond, where `x <= t` iff `x < next(t)`), without those of the floor's own millisecond that come no later than
   * that source (`evidenceIssue`), so it and the cursor are one bound on each side of the index range.
   * With `afterItems` the page shares an answer with items: its first Session takes no separator, and one that does not
   * fit the room left is not taken (`overflow`); alone, the first Session always goes in.
   */
  private laterSessionPage(
    request: RequestRow,
    cursor: string | undefined,
    capacity: number,
    afterItems: boolean,
    scope: { databaseId: string },
    form: CleanupSessionForm<unknown, unknown>,
  ): { items: OutstandingCleanupSession[]; completeness: Completeness; overflow: boolean } | KeysetRefusal {
    const oldest = this.db
      .prepare(
        `SELECT ci.source_completed_at AS completed_at, s.walk_seq FROM ${REQUEST_PAGE}
         CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = ci.source_session_id
         WHERE ci.request_id = ? ORDER BY 1, 2 LIMIT 1`,
      )
      .get(request.id) as { completed_at: string; walk_seq: number } | undefined;
    // With no item left nothing is later.
    const floor = oldest ?? { completed_at: request.requested_at, walk_seq: Number.MAX_SAFE_INTEGER };
    const built = new Map<number, OutstandingCleanupSession>();
    const weights: number[] = [];
    const page = runKeyset(
      this.db,
      CLEANUP_LATER_SESSIONS,
      {
        cursor,
        filter: { requestId: request.id },
        range: { from: floor.completed_at, before: nextInstant(request.requested_at) },
        budget: {
          capacity,
          weigh: (row: OrderedSessionRow) => {
            const session = this.laterSession(row);
            built.set(row.walk_seq, session);
            const weight = serializedLength(form.later(session)) + (afterItems && weights.length === 0 ? 0 : 1);
            weights.push(weight);
            return weight;
          },
        },
      },
      (plan) => ({
        sql: `SELECT ${sessionColumns("s", ["walk_seq"])} FROM ${PROJECT_LIVE_SESSIONS}
              WHERE s.project_id = ? AND s.voided_at IS NULL AND s.status = 'finalized'
                AND s.execution_status = 'completed' AND s.created_at <= ?
                AND (s.completed_at > ? OR s.walk_seq > ?) ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
        parameters: [
          request.project_id,
          request.requested_at,
          floor.completed_at,
          floor.walk_seq,
          ...plan.whereParameters,
        ],
      }),
      scope,
    );
    if ("outcome" in page) return page;
    return {
      items: page.items.map((row) => built.get(row.walk_seq)!),
      completeness: page.completeness,
      overflow: afterItems && page.items.length > 0 && weights[0]! > capacity,
    };
  }

  private laterSession(row: SessionRow): OutstandingCleanupSession {
    const title = bounded(row.title, 160);
    const summary = bounded(row.summary, 400);
    const workSummary = parseObject(row.work_summary_json);
    const outcomes = Array.isArray(workSummary.outcomes)
      ? workSummary.outcomes.filter((value): value is string => typeof value === "string")
      : [];
    const shownOutcomes = outcomes.slice(0, 3).map((value) => bounded(value, 240));
    const verification = parseVerification(row.verification_json);
    const known = VERIFICATION_STATUSES.some((status) => status === verification?.status);
    const links = this.pullRequests([row.id]).get(row.id) ?? { values: [], total: 0 };
    return {
      id: row.id,
      title: title.text,
      ...(title.truncated ? { titleTruncated: true } : {}),
      summary: summary.text,
      ...(summary.truncated ? { summaryTruncated: true } : {}),
      completedAt: row.completed_at,
      outcomes: shownOutcomes.map((value) => value.text),
      outcomesOmitted: Math.max(0, outcomes.length - shownOutcomes.length),
      outcomesTruncated: shownOutcomes.some((value) => value.truncated),
      ...recordedVerification(known ? verification : undefined),
      ...(row.git_branch ? { branch: sliceWholeCharacters(row.git_branch, 0, 120) } : {}),
      ...(row.git_branch && row.git_branch.length > 120 ? { branchTruncated: true } : {}),
      ...(row.commit_sha ? { commitSha: row.commit_sha.slice(0, 80) } : {}),
      ...(row.commit_sha && row.commit_sha.length > 80 ? { commitShaTruncated: true } : {}),
      ...(row.checkout ? { checkout: sessionCheckout(row.checkout) } : {}),
      pullRequests: links.values,
      pullRequestsOmitted: Math.max(0, links.total - links.values.length),
    };
  }

  public listProposals(input: OutstandingCleanupProposalQuery): OutstandingCleanupProposalListResult {
    const request = this.request(input.requestId);
    if (!request) return { outcome: "not_found", requestId: input.requestId };
    const denied = this.denied(request.project_id);
    if (denied) return denied;
    const clause = input.reviewStatus ? "AND review_status = ?" : "";
    const parameters = [request.id, ...(input.reviewStatus ? [input.reviewStatus] : [])];
    const total = (
      this.db
        .prepare(`SELECT COUNT(*) AS count FROM outstanding_cleanup_proposals WHERE request_id = ? ${clause}`)
        .get(...parameters) as { count: number }
    ).count;
    const pageInfo = createPageInfo(input.page, input.pageSize ?? 10, total, 100);
    const rows = this.db
      .prepare(
        `SELECT * FROM outstanding_cleanup_proposals WHERE request_id = ? ${clause} ORDER BY created_at, id LIMIT ? OFFSET ?`,
      )
      .all(...parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize) as ProposalRow[];
    return {
      outcome: "outstanding_cleanup_proposals",
      request: toRequest(request),
      proposals: this.proposals(rows),
      pageInfo,
    };
  }

  public create(input: CreateOutstandingCleanupRequestInput): CreateOutstandingCleanupRequestResult {
    const denied = this.denied(input.projectId);
    if (denied) return denied;
    const replay = () => this.requestOfKey(input);
    return writeAdmitted(this.db, this.admitting(input.projectId), replay, () => this.openRequest(input));
  }

  /** Opens a request over the project's pending items, in the caller's write transaction. */
  private openRequest(input: CreateOutstandingCleanupRequestInput): OpenedCleanupRequest {
    const active = this.db
      .prepare(`SELECT r.id FROM ${OPEN_CLEANUP_REQUESTS} WHERE ${OPEN_CLEANUP_REQUEST} AND r.project_id = ?`)
      .get(input.projectId) as { id: string } | undefined;
    if (active) return { outcome: "rejected", reason: "active_request_exists", requestId: active.id };
    const pending = this.db
      .prepare(
        `SELECT i.id, i.source_session_id, i.text, i.updated_at FROM outstanding_items i
        JOIN sessions s ON s.id = i.source_session_id AND s.project_id = i.project_id
        WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL
        ORDER BY s.completed_at, i.source_session_id, i.position, i.id LIMIT ?`,
      )
      .all(input.projectId, MAX_SNAPSHOT_ITEMS + 1) as Array<{
      id: string;
      source_session_id: string;
      text: string;
      updated_at: string;
    }>;
    if (!pending.length) return { outcome: "not_needed", projectId: input.projectId };
    if (pending.length > MAX_SNAPSHOT_ITEMS) return { outcome: "rejected", reason: "too_many_items" };
    const id = randomUUID();
    const at = nowIso();
    this.db
      .prepare(
        "INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, item_count) VALUES (?, ?, ?, 'pending', ?, ?)",
      )
      .run(id, input.projectId, input.idempotencyKey, at, pending.length);
    const sources = this.sessions(
      pending.map((item) => item.source_session_id),
      input.projectId,
    );
    const insert = this.db.prepare(`INSERT INTO outstanding_cleanup_request_items
        (id, request_id, project_id, item_id, source_session_id, position, text, item_updated_at, source_updated_at, source_fingerprint, source_completed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    pending.forEach((item, position) => {
      const source = sources.get(item.source_session_id);
      if (!source) throw new Error("Missing cleanup source");
      insert.run(
        randomUUID(),
        id,
        input.projectId,
        item.id,
        source.id,
        position,
        item.text,
        item.updated_at,
        sessionVersion(source),
        sessionFingerprint(source),
        source.completed_at,
      );
    });
    const request = this.request(id);
    if (!request) throw new Error("Missing cleanup request");
    return { outcome: "outstanding_cleanup_request_created", request: toRequest(request), duplicate: false };
  }

  public requestForRoot(input: { projectRoot: string; idempotencyKey?: string }): RequestOutstandingCleanupResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    const asked = { projectId: decision.project.id, idempotencyKey: input.idempotencyKey ?? randomUUID() };
    const replay = () => this.requestOfKey(asked);
    return writeFor(this.db, forFolder(decision), replay, (): RequestOutstandingCleanupResult => {
      const result = this.openRequest(asked);
      if (result.outcome === "rejected" && result.reason === "active_request_exists" && result.requestId) {
        const active = this.request(result.requestId);
        if (active) return { outcome: "outstanding_cleanup_request_active", request: toRequest(active) };
      }
      return result;
    });
  }

  public submit(input: SubmitOutstandingCleanupProposalsInput): SubmitOutstandingCleanupProposalsResult {
    const request = this.request(input.requestId);
    if (!request) return { outcome: "not_found", requestId: input.requestId };
    const denied = this.denied(request.project_id);
    if (denied) return denied;
    if (
      !validIds(input.examinedItemIds) ||
      input.proposals.length > 100 ||
      new Set(input.proposals.map((proposal) => proposal.itemId)).size !== input.proposals.length ||
      input.proposals.some(
        (proposal) =>
          !input.examinedItemIds.includes(proposal.itemId) ||
          !validIds(proposal.evidenceSessionIds, 10, proposal.status === "acknowledged" ? 0 : 1) ||
          !proposal.reason.trim() ||
          proposal.reason.length > 2_000 ||
          !OUTSTANDING_CLEANUP_VERDICT_STATUSES.includes(proposal.status),
      )
    ) {
      return { outcome: "rejected", reason: "invalid_proposals" };
    }
    // Sorted before hashing, so set ordering is not a new submission.
    const normalized = {
      examinedItemIds: [...input.examinedItemIds].sort(),
      proposals: input.proposals
        .map((proposal) => ({
          itemId: proposal.itemId,
          status: proposal.status,
          reason: proposal.reason.trim(),
          evidenceSessionIds: [...proposal.evidenceSessionIds].sort(),
        }))
        .sort((left, right) => left.itemId.localeCompare(right.itemId)),
    };
    const hash = createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
    const replay = () => this.submissionOfKey(request.id, input.idempotencyKey, hash);
    const admit = this.admitting(request.project_id);
    return writeAdmitted(this.db, admit, replay, (): SubmitOutstandingCleanupProposalsResult => {
      const current = this.request(request.id);
      if (!current || current.status !== "pending") {
        return { outcome: "rejected", reason: "request_closed", hint: REQUEST_CLOSED_HINT };
      }
      const snapshots = this.snapshotsByItem(request.id, input.examinedItemIds);
      const byItem = new Map(snapshots.map((row) => [row.item_id, row]));
      const invalid = input.examinedItemIds.filter((id) => !byItem.has(id));
      if (invalid.length) return { outcome: "rejected", reason: "invalid_items", itemIds: invalid };
      const verdictItemIds = new Set(normalized.proposals.map((proposal) => proposal.itemId));
      const decided = this.itemsWithProposals(snapshots.map((row) => row.id));
      const examined = snapshots
        .filter((row) => row.examined_submission_id && (decided.has(row.id) || !verdictItemIds.has(row.item_id)))
        .map((row) => row.item_id);
      if (examined.length) return { outcome: "rejected", reason: "already_examined", itemIds: examined };
      const sourceIds = [
        ...snapshots.map((row) => row.source_session_id),
        ...normalized.proposals.flatMap((proposal) => proposal.evidenceSessionIds),
      ];
      const sources = this.sessions(sourceIds, current.project_id);
      const stale = normalized.proposals
        .filter((proposal) => {
          const snapshot = byItem.get(proposal.itemId);
          return !snapshot || snapshotIsStale(snapshot, sources.get(snapshot.source_session_id));
        })
        .map((proposal) => proposal.itemId);
      if (stale.length) return { outcome: "rejected", reason: "stale_proposal", itemIds: stale };
      const at = nowIso();
      const evidenceIssues: OutstandingCleanupEvidenceIssue[] = [];
      for (const proposal of normalized.proposals) {
        const snapshot = byItem.get(proposal.itemId);
        if (!snapshot) continue;
        for (const sessionId of proposal.evidenceSessionIds) {
          const code = evidenceIssue(sources.get(sessionId), sources.get(snapshot.source_session_id), snapshot, at);
          if (code) evidenceIssues.push({ itemId: proposal.itemId, sessionId, code });
        }
      }
      if (evidenceIssues.length) {
        return {
          outcome: "rejected",
          reason: "invalid_evidence",
          itemIds: [...new Set(evidenceIssues.map((issue) => issue.itemId))],
          evidenceIssues,
        };
      }
      const submissionId = randomUUID();
      this.db
        .prepare(
          "INSERT INTO outstanding_cleanup_submissions (id, request_id, project_id, idempotency_key, payload_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(submissionId, current.id, current.project_id, input.idempotencyKey, hash, at);
      const insertProposal = this.db.prepare(`INSERT INTO outstanding_cleanup_proposals
        (id, request_id, project_id, request_item_id, submission_id, target_status, kind, reason, evidence_count, review_status, created_at, decided_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'accepted', ?, ?)`);
      const insertEvidence = this.db.prepare(`INSERT INTO outstanding_cleanup_proposal_evidence
        (id, proposal_id, project_id, session_id, session_updated_at, session_fingerprint, session_completed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      const updateItem = this.db.prepare(
        `UPDATE outstanding_items SET status = ?, updated_at = ${advancedAtSql("outstanding_items", "@now")}
         WHERE id = ? AND status = 'pending' RETURNING updated_at AS updatedAt`,
      );
      const insertEvent = this.db.prepare(`INSERT INTO outstanding_item_events
        (id, item_id, project_id, from_status, to_status, source, actor_session_id, created_at, cleanup_request_id, cleanup_proposal_id)
        VALUES (?, ?, ?, 'pending', ?, 'agent', NULL, ?, ?, ?)`);
      for (const proposal of normalized.proposals) {
        const snapshot = byItem.get(proposal.itemId);
        if (!snapshot) throw new Error("Missing cleanup item");
        const acknowledged = proposal.status === "acknowledged";
        const targetStatus = acknowledged ? "not_needed" : proposal.status;
        const proposalId = randomUUID();
        insertProposal.run(
          proposalId,
          current.id,
          current.project_id,
          snapshot.id,
          submissionId,
          targetStatus,
          acknowledged ? "acknowledged" : "resolution",
          redactText(proposal.reason).value,
          proposal.evidenceSessionIds.length,
          at,
          at,
        );
        for (const sessionId of proposal.evidenceSessionIds) {
          const source = sources.get(sessionId);
          if (!source) throw new Error("Missing cleanup evidence");
          insertEvidence.run(
            randomUUID(),
            proposalId,
            current.project_id,
            sessionId,
            sessionVersion(source),
            sessionFingerprint(source),
            source.completed_at,
          );
        }
        const moved = updateItem.get({ now: at }, targetStatus, proposal.itemId) as { updatedAt: string } | undefined;
        if (!moved) throw new Error("Cleanup item changed during submission");
        insertEvent.run(
          randomUUID(),
          proposal.itemId,
          current.project_id,
          targetStatus,
          // The time of the row, which orders the events of an item (`moveItem`).
          moved.updatedAt,
          current.id,
          proposalId,
        );
      }
      this.db
        .prepare(
          "UPDATE outstanding_cleanup_request_items SET examined_submission_id = ? WHERE request_id = ? AND examined_submission_id IS NULL AND item_id IN (SELECT value FROM json_each(?))",
        )
        .run(submissionId, current.id, JSON.stringify(input.examinedItemIds));
      this.settle(current.id, at);
      return this.submissionResult(current.id, submissionId, false);
    });
  }

  public cancel(requestId: string): CancelOutstandingCleanupRequestResult {
    const request = this.request(requestId);
    if (!request) return { outcome: "not_found", requestId };
    const denied = this.denied(request.project_id);
    if (denied) return denied;
    const admit = this.admitting(request.project_id);
    return writeAdmitted(this.db, admit, UNDER_LOCK, (): CancelOutstandingCleanupRequestResult => {
      const current = this.request(request.id);
      if (!current) return { outcome: "not_found", requestId };
      const duplicate = current.status === "cancelled";
      if (!duplicate && !isWorkableStatus("outstanding_cleanup_requests", current.status))
        return { outcome: "rejected", reason: "request_closed" };
      if (!duplicate)
        this.db
          .prepare("UPDATE outstanding_cleanup_requests SET status = 'cancelled', completed_at = ? WHERE id = ?")
          .run(nowIso(), request.id);
      const updated = this.request(request.id);
      if (!updated) throw new Error("Missing cleanup request");
      return { outcome: "outstanding_cleanup_request_cancelled", request: toRequest(updated), duplicate };
    });
  }

  /** The request this key opened before; undefined for a new key. */
  private requestOfKey({
    projectId,
    idempotencyKey,
  }: CreateOutstandingCleanupRequestInput): OpenedCleanupRequest | undefined {
    const previous = this.db
      .prepare("SELECT id, project_id FROM outstanding_cleanup_requests WHERE idempotency_key = ?")
      .get(idempotencyKey) as { id: string; project_id: string } | undefined;
    if (!previous) return undefined;
    if (previous.project_id !== projectId) return { outcome: "rejected", reason: "idempotency_conflict" };
    const request = this.request(previous.id);
    return request && { outcome: "outstanding_cleanup_request_created", request: toRequest(request), duplicate: true };
  }

  /** What the submission under this key already answers; undefined for a new key. */
  private submissionOfKey(
    requestId: string,
    idempotencyKey: string,
    hash: string,
  ): SubmitOutstandingCleanupProposalsResult | undefined {
    const previous = this.db
      .prepare(
        "SELECT id, payload_hash FROM outstanding_cleanup_submissions WHERE request_id = ? AND idempotency_key = ?",
      )
      .get(requestId, idempotencyKey) as { id: string; payload_hash: string } | undefined;
    if (!previous) return undefined;
    if (previous.payload_hash !== hash) return { outcome: "rejected", reason: "idempotency_conflict" };
    return this.submissionResult(requestId, previous.id, true);
  }

  /**
   * Closes an open request whose items all have a conclusion or are gone, in the caller's write transaction. One that
   * still waits is written back as it is: every submission has counted as a write of its request in `data_revision`,
   * and the stamps taken after it follow that count.
   */
  public settle(requestId: string, at: string): void {
    const status = settledStatus(this.db, "cleanup", requestId) ?? null;
    this.db
      .prepare(
        `UPDATE outstanding_cleanup_requests SET status = COALESCE(?, status), completed_at = COALESCE(?, completed_at)
         WHERE id = ? AND status IN ${openStatusSql("outstanding_cleanup_requests")}`,
      )
      .run(status, status && at, requestId);
  }

  /** The project asked again, inside the write's transaction. */
  private admitting(projectId: string) {
    return () => admission(this.dependencies.checkProjectById(projectId), { projectId });
  }

  private denied(projectId: string): ProjectIdSkippedResult | undefined {
    const policy = this.dependencies.checkProjectById(projectId);
    return policy.allowed && policy.project ? undefined : skippedProject(projectId, policy);
  }

  private resolveContextRequest(input: OutstandingCleanupContextQuery): RequestRow | CleanupContextRefused {
    if (input.requestId) {
      return this.request(input.requestId) ?? { outcome: "not_found", requestId: input.requestId };
    }
    const decision = this.dependencies.checkProjectRoot(input.projectRoot ?? "");
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }
    // At most one open request per project: one probe of the unique partial index, no order needed.
    const listed = listedRequestsOf("pending");
    const open = this.db
      .prepare(`${listed.select} WHERE r.project_id = ? ${listed.terms}`)
      .get(decision.project.id, "pending") as RequestRow | undefined;
    const current = currentRequest("outstanding_cleanup_requests", open, () =>
      this.newestRequestOf(decision.project.id),
    );
    return current ?? { outcome: "no_open_request", projectId: decision.project.id };
  }

  private newestRequestOf(projectId: string): RequestRow | undefined {
    const listed = listedRequestsOf(undefined);
    return this.db
      .prepare(`${listed.select} WHERE r.project_id = ? ${LISTED_REQUESTS_ORDER} LIMIT 1`)
      .get(projectId) as RequestRow | undefined;
  }

  /** The request a context read may page through, or what the read answers instead. */
  private openContext(input: OutstandingCleanupContextQuery): RequestRow | CleanupContextRefused {
    const resolved = this.resolveContextRequest(input);
    if ("outcome" in resolved) return resolved;
    const denied = this.denied(resolved.project_id);
    if (denied) return denied;
    if (!isElsewhereStatus("outstanding_cleanup_requests", resolved.status)) return resolved;
    return { outcome: "request_not_open", request: toRequest(resolved), reason: closedRequestReason(resolved.status) };
  }

  private request(id: string): RequestRow | undefined {
    return this.db.prepare(`${REQUEST_SELECT} WHERE r.id = ?`).get(id) as RequestRow | undefined;
  }

  private sessions(ids: readonly string[], projectId: string): Map<string, OrderedSessionRow> {
    if (!ids.length) return new Map();
    const rows = this.db
      .prepare(
        `SELECT ${sessionColumns("s", ["walk_seq"])} FROM sessions s WHERE s.project_id = ? AND s.id IN (SELECT value FROM json_each(?))`,
      )
      .all(projectId, JSON.stringify([...new Set(ids)])) as OrderedSessionRow[];
    return new Map(rows.map((row) => [row.id, row]));
  }

  private completedAfterRequest<After extends AfterRequestSession>(
    projectId: string,
    requestedAt: string,
    form: CleanupSessionForm<unknown, After>,
  ): NonNullable<CleanupContextOf<never, After>["completedAfterRequest"]> {
    const where =
      "project_id = ? AND voided_at IS NULL AND status = 'finalized' AND execution_status = 'completed' AND completed_at > ? AND completed_at <= ?";
    const parameters = [projectId, requestedAt, nowIso()];
    const { count } = this.db
      .prepare(`SELECT COUNT(*) AS count FROM ${PROJECT_LIVE_SESSIONS} WHERE ${where}`)
      .get(...parameters) as {
      count: number;
    };
    const rows = this.db
      .prepare(
        `SELECT id, title, completed_at, checkout FROM ${PROJECT_LIVE_SESSIONS} WHERE ${where} ORDER BY completed_at DESC, walk_seq DESC LIMIT ${COMPLETED_AFTER_REQUEST_LIMIT}`,
      )
      .all(...parameters) as Array<{ id: string; title: string; completed_at: string; checkout: string | null }>;
    return {
      total: count,
      sessions: rows.map(({ checkout, ...row }) => {
        const title = bounded(row.title, 160);
        const session = {
          id: row.id,
          title: title.text,
          ...(title.truncated ? { titleTruncated: true } : {}),
          completedAt: row.completed_at,
        };
        return form.after(session, checkout);
      }),
    };
  }

  private itemsWithProposals(requestItemIds: readonly string[]): Set<string> {
    const rows = this.db
      .prepare(
        "SELECT DISTINCT request_item_id FROM outstanding_cleanup_proposals WHERE request_item_id IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(requestItemIds)) as Array<{ request_item_id: string }>;
    return new Set(rows.map((row) => row.request_item_id));
  }

  private snapshotsByItem(requestId: string, ids: readonly string[]): SnapshotRow[] {
    return this.db
      .prepare(
        snapshotSelect(`${byIdList("sqlite_autoindex_outstanding_cleanup_request_items_2", "ci")}
          ON ci.request_id = ? AND ci.item_id = ids.value`),
      )
      .all(idListJson(ids), requestId) as SnapshotRow[];
  }

  private proposals(rows: ProposalRow[]): OutstandingCleanupProposal[] {
    if (!rows.length) return [];
    const snapshots = this.db
      .prepare(
        snapshotSelect(
          `${byIdList("sqlite_autoindex_outstanding_cleanup_request_items_1", "ci")} ON ci.id = ids.value`,
        ),
      )
      .all(idListJson(rows.map((row) => row.request_item_id))) as SnapshotRow[];
    const snapshotsById = new Map(snapshots.map((row) => [row.id, row]));
    const evidence = this.db
      .prepare(
        "SELECT * FROM outstanding_cleanup_proposal_evidence WHERE proposal_id IN (SELECT value FROM json_each(?)) ORDER BY session_id",
      )
      .all(JSON.stringify(rows.map((row) => row.id))) as EvidenceRow[];
    const evidenceByProposal = new Map<string, EvidenceRow[]>();
    for (const row of evidence) {
      const group = evidenceByProposal.get(row.proposal_id) ?? [];
      group.push(row);
      evidenceByProposal.set(row.proposal_id, group);
    }
    return rows.map((row) => {
      const snapshot = snapshotsById.get(row.request_item_id);
      return {
        id: row.id,
        requestId: row.request_id,
        itemId: snapshot?.item_id ?? "",
        sourceSessionId: snapshot?.source_session_id ?? "",
        // The item as it is now, not as the Agent was given it: a person opens it again from these words.
        itemText: snapshot?.current_text ?? "",
        itemVersion: snapshot
          ? itemVersion({ text: snapshot.current_text, updatedAt: snapshot.current_updated_at })
          : "",
        status: row.target_status,
        kind: row.kind,
        reason: row.reason,
        evidenceSessionIds: (evidenceByProposal.get(row.id) ?? []).map((proof) => proof.session_id),
        reviewStatus: row.review_status,
        itemStatus: (snapshot?.current_status ?? "pending") as OutstandingItemStatus,
        createdAt: row.created_at,
        ...(row.decided_at ? { decidedAt: row.decided_at } : {}),
      };
    });
  }

  private submissionResult(
    requestId: string,
    submissionId: string,
    duplicate: boolean,
  ): SubmitOutstandingCleanupProposalsResult {
    const request = this.request(requestId);
    if (!request) return { outcome: "not_found", requestId };
    const examined = this.db
      .prepare(
        `SELECT ci.item_id FROM outstanding_cleanup_request_items ci
         WHERE ci.examined_submission_id = ?1
            OR ci.id IN (SELECT request_item_id FROM outstanding_cleanup_proposals WHERE submission_id = ?1)
         ORDER BY ci.item_id`,
      )
      .all(submissionId) as Array<{ item_id: string }>;
    const proposals = this.db
      .prepare("SELECT id FROM outstanding_cleanup_proposals WHERE submission_id = ? ORDER BY id")
      .all(submissionId) as Array<{ id: string }>;
    return {
      outcome: "outstanding_cleanup_proposals_submitted",
      request: toRequest(request),
      examinedItemIds: examined.map((row) => row.item_id),
      proposalIds: proposals.map((row) => row.id),
      duplicate,
    };
  }

  private pullRequests(sessionIds: string[]): Map<string, { values: string[]; total: number }> {
    if (!sessionIds.length) return new Map();
    const rows = this.db
      .prepare(
        `WITH links AS (
      SELECT session_id, reference, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY captured_at DESC, id) AS position,
        COUNT(*) OVER (PARTITION BY session_id) AS total
      FROM evidence WHERE session_id IN (SELECT value FROM json_each(?)) AND voided_at IS NULL AND reference LIKE 'https://%/pull/%'
    ) SELECT * FROM links WHERE position <= 4`,
      )
      .all(JSON.stringify(sessionIds)) as Array<{ session_id: string; reference: string; total: number }>;
    const result = new Map<string, { values: string[]; total: number }>();
    for (const row of rows) {
      const group = result.get(row.session_id) ?? { values: [], total: row.total };
      if (safePullRequest(row.reference) && row.reference.length <= 500 && group.values.length < 3)
        group.values.push(row.reference);
      result.set(row.session_id, group);
    }
    return result;
  }
}
