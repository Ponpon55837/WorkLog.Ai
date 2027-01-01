import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  AgentMetadataBackfillContextQueryResult,
  AgentMetadataBackfillItem,
  CountedSources,
  CancelMetadataBackfillRequestResult,
  CreateMetadataBackfillRequestInput,
  CreateMetadataBackfillRequestResult,
  MetadataBackfillApplyInput,
  MetadataBackfillBatchResult,
  MetadataBackfillFailure,
  MetadataBackfillItem,
  MetadataBackfillNotice,
  MetadataBackfillPreviewCursorQuery,
  MetadataBackfillPreviewCursorResult,
  MetadataBackfillPreviewResult,
  MetadataBackfillRequest,
  MetadataBackfillRequestContextQuery,
  MetadataBackfillRequestContextQueryResult,
  MetadataBackfillRequestCreatedResult,
  MetadataBackfillRequestNotFoundResult,
  MetadataBackfillRequestCursorQuery,
  MetadataBackfillRequestCursorResult,
  MetadataBackfillRequestListQueryResult,
  MetadataBackfillRequestQuery,
  MetadataBackfillResult,
  MetadataBackfillSkipped,
  PolicyDecision,
  ProjectIdSkippedResult,
  ProjectRecord,
  UpdateSessionMetadataInput,
  UpdatedSessionMetadataResult,
  UpdateSessionMetadataResult,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { KEYSET_CURSOR_SHAPES, isWorkableStatus } from "@work-intelligence/core";
import { BACKFILL_CONTEXT_PAGE_LIMIT, BACKFILL_PREVIEW_PAGE_LIMIT } from "@work-intelligence/schema";
import { nowIso } from "@work-intelligence/shared";
import { OPEN_STATUSES, openStatusSql } from "./request-statuses.js";
import { advancedAtSql } from "./version-rank.js";
import {
  changedFilesConfirmedSql,
  changedFilesUnreadableSql,
  isChangedFilesMetadataConfirmed,
} from "./changed-files-confirmation.js";
import { DataRevisionCache } from "./data-revision-cache.js";
import { REASON_ZH } from "./result-reason-text.js";
import { asMarkedAt, failStalledRequests, markActive, readContext, BACKFILL_REQUESTS } from "./stalled-requests.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { isDatabaseEnvironmentError } from "./sqlite-errors.js";
import { InvalidChangedPathError } from "./session-record-codecs.js";
import { storedSource } from "./session-source.js";
import { sessionColumns, type SessionRow } from "./session-repository.js";
import { throughIndex, type NamedReadIndex } from "./database-schema.js";
import { readBackfillPreviewPage } from "./metadata-backfill-preview.js";
import { firstPageTotal, keysetFilterOf, runKeysetRows, type KeysetSpec } from "./query/keyset.js";
import {
  readAgentRequestPage,
  readRequestPage,
  type RequestListScope,
  storedSourceCount,
  unreadableSourcesNotice,
} from "./request-lists.js";
import {
  perTrackedProject,
  PROJECT_COLUMN_SQL,
  PROJECT_NAME_SQL,
  TRACKED_PROJECT_IDS_SQL,
} from "./query/single-candidate.js";
import { projectAsAsked, refusal, type Refusal } from "./policy-helper.js";
import { EVERY_PROJECT, forProject, UNDER_LOCK, writeFor, type WriteScope } from "./observation-stamp.js";
import type { MetadataObservation } from "./session-record-service.js";
import { marksOf, readFields } from "./stored-fields.js";
import { CELLS } from "./stored-cells.js";
import { storedCellSql } from "./stored-cell-sql.js";

interface MetadataBackfillStoreReader {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  getProjectById(projectId: string): ProjectRecord | undefined;
  observeSessionMetadata(input: UpdateSessionMetadataInput): MetadataObservation;
  updateSessionMetadata(input: UpdateSessionMetadataInput, observed: MetadataObservation): UpdateSessionMetadataResult;
  toSession(row: SessionRow): WorkSessionRecord;
}

/** What each distinct Session of a batch takes from outside its write; `failure` is thrown where its write would be. */
export type MetadataBackfillObservation = ReadonlyMap<string, MetadataObservation | { readonly failure: unknown }>;

type MetadataBackfillRequestRow = {
  id: string;
  walk_seq: number;
  idempotency_key: string;
  scope_type: "all" | "project";
  project_id: string | null;
  project_name: string | null;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  requested_at: string;
  started_at: string | null;
  completed_at: string | null;
  failure_reason: string | null;
  source_session_ids_json: string;
};

/** The Agent's read of a request (`REQUEST_LISTS` counted columns): the count of its source Sessions. */
type CountedMetadataBackfillRequestRow = Omit<MetadataBackfillRequestRow, "source_session_ids_json"> & {
  source_session_count: number | null;
};

type MetadataBackfillRow = SessionRow & {
  walk_seq: number;
  project_root: string;
  raw_snapshot_count: number;
};

/** A Session of a request's saved list that still has a gap, with its position in that list. */
type ContextRow = MetadataBackfillRow & { position: number };

type MetadataBackfillTotals = Extract<MetadataBackfillPreviewResult, { outcome: "backfill_preview" }>["totals"];

type MetadataBackfillCountRow = {
  needs_backfill: number;
  changed_files_missing: number;
  changed_files_unreadable: number;
  verification_missing: number;
  verification_not_run: number;
  verification_unreadable: number;
  scanned_sessions: number;
};

type MetadataBackfillScan = MetadataBackfillTotals & { scannedSessions: number };

/** What an update says beside its Session; undefined when it says nothing (a count of no masked value is nothing). */
function noticeOf(result: UpdatedSessionMetadataResult): MetadataBackfillNotice | undefined {
  const { outcome: _outcome, session, redactions, ...said } = result;
  const masked = redactions && redactions.total > 0 ? { redactions } : {};
  const notice = { ...said, ...masked };
  return Object.keys(notice).length > 0 ? { sessionId: session.id, ...notice } : undefined;
}

/** Why an update of the batch was not written. */
function failureOf(
  sessionId: string,
  result: Exclude<UpdateSessionMetadataResult, { outcome: "updated" | "skipped" }>,
): MetadataBackfillFailure {
  switch (result.outcome) {
    case "rejected":
      return { sessionId, code: "commit_unconfirmed", reason: `${result.reason} ${result.fix}` };
    case "stored_value_unreadable":
      return { sessionId, code: result.outcome, reason: result.reason };
    case "not_found":
      return { sessionId, code: "not_found", reason: "Session was not found." };
  }
}

const VERIFICATION = CELLS.sessions.verification_json;

/**
 * The live Sessions of the tracked projects (alias `s`), each tracked project id driving a seek of its live-Session
 * index; `given` binds one project's id first (`perTrackedProject`). Cost: the live Sessions of those projects.
 */
function liveTrackedSessionsSql(given: boolean): string {
  return `FROM ${perTrackedProject("idx_sessions_project_voided_completed", "s", given)}
  WHERE s.voided_at IS NULL`;
}

function changedFilesMetadataMissingSql(alias: string): string {
  return `NOT (${changedFilesConfirmedSql(`${alias}.changed_files_json`, `${alias}.changed_files_confirmed`)})`;
}

/** No verification: none is stored, or nobody can read it. */
function verificationAbsentSql(alias: string): string {
  return `NOT ${storedCellSql(`${alias}.verification_json`, VERIFICATION).certain}`;
}

/** No verification is stored. One that nobody can read is none of these: it is counted on its own. */
function verificationMissingSql(alias: string): string {
  const json = `${alias}.verification_json`;
  const { certain, unreadable } = storedCellSql(json, VERIFICATION);
  return `CASE WHEN ${certain} THEN json_type(${json}, '$.status') IS NOT 'text' ELSE NOT (${unreadable}) END`;
}

function verificationStatusNotRunSql(alias: string): string {
  const json = `${alias}.verification_json`;
  return `CASE WHEN ${storedCellSql(json, VERIFICATION).certain} THEN json_extract(${json}, '$.status') IS 'not_run' ELSE 0 END`;
}

function metadataBackfillCandidateSql(alias: string): string {
  const changedFilesMissing = changedFilesMetadataMissingSql(alias);
  const verificationAbsent = verificationAbsentSql(alias);
  const verificationNotRun = verificationStatusNotRunSql(alias);
  return `(${changedFilesMissing} = 1 OR ${verificationAbsent} OR ${verificationNotRun} = 1)`;
}

/**
 * A Session with a gap (alias `s`) read from `from`, which binds its own parameters and ends in a condition: its row,
 * its project's name and root and its raw snapshot count, each by key. The preview walk and a request's context read it.
 */
function backfillRowsSql(from: string): string {
  return `SELECT ${sessionColumns("s", ["walk_seq"])}, ${PROJECT_COLUMN_SQL("s", "name")} AS project_name,
      ${PROJECT_COLUMN_SQL("s", "root_path")} AS project_root,
      (SELECT COUNT(*) FROM ${throughIndex("idx_snapshots_session_captured", "rs")} WHERE rs.session_id = s.id)
        AS raw_snapshot_count
    ${from} AND ${metadataBackfillCandidateSql("s")}`;
}

/** The most Sessions one request takes. @internal test-only */
export const METADATA_BACKFILL_SOURCE_LIMIT = 500;

/** The sources of a request (its ids bound as one JSON list) that are not voided and still have a gap, by key. */
function sourceGapsSql(selected: string): string {
  return `SELECT ${selected} FROM json_each(?1) AS source
  CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")}
  WHERE s.id = source.value AND s.voided_at IS NULL AND ${metadataBackfillCandidateSql("s")}`;
}

/** Whether one is left, whatever its project's status. Cost: one key seek per source until the first such one. */
const SOURCE_GAP_SQL = sourceGapsSql("1");

/** How many of them the scan of the request's scope counts too (`followUpScan`): in a tracked project, its own if it has one. */
const COUNTED_SOURCE_GAPS_SQL = `${sourceGapsSql("COUNT(*) AS count")}
  AND ${PROJECT_COLUMN_SQL("s", "status")} = 'tracked' AND (?2 IS NULL OR s.project_id = ?2)`;

/**
 * A request's open gaps, in the order the request saved its Sessions. Mathematical rule: the key is a Session's position
 * in the request's frozen list (`source_session_ids_json`, written once at the insert), unique and never changed, so a
 * read that follows the cursor lists every Session that keeps a gap exactly once while others are filled between its
 * pages. A walk: the Agent must reach every gap. The largest page is L (`BACKFILL_CONTEXT_PAGE_LIMIT`).
 */
const BACKFILL_CONTEXT_BY_POSITION: KeysetSpec<ContextRow> = {
  ...KEYSET_CURSOR_SHAPES.backfillContext,
  class: "walk",
  columns: [{ sql: "position", direction: "asc", kind: "integer", read: (row) => row.position }],
  defaultLimit: BACKFILL_CONTEXT_PAGE_LIMIT,
  maxLimit: BACKFILL_CONTEXT_PAGE_LIMIT,
};

function toMetadataBackfillRequest(row: MetadataBackfillRequestRow): MetadataBackfillRequest {
  const { values, marks } = readFields("metadata_backfill_requests", row, ["sourceSessionIds"]);
  return { ...metadataBackfillRequestFields(row), sourceSessionIds: values.sourceSessionIds ?? [], ...marks };
}

function toCountedMetadataBackfillRequest(
  row: CountedMetadataBackfillRequestRow,
): CountedSources<MetadataBackfillRequest> {
  return { ...metadataBackfillRequestFields(row), ...storedSourceCount(row) };
}

/** The partitions and checks of a request list: the project and status seek, the scope type checked. */
function requestListScope(options: MetadataBackfillRequestQuery): RequestListScope {
  return {
    projectId: options.projectId,
    status: options.status,
    requestId: options.requestId,
    checks: options.scopeType ? ["r.scope_type = ?"] : [],
    checkParameters: options.scopeType ? [options.scopeType] : [],
    checkFilter: keysetFilterOf({ scopeType: options.scopeType }),
  };
}

/** The fields both reads of a request map: every column but its source Sessions. */
function metadataBackfillRequestFields(
  row: Omit<MetadataBackfillRequestRow, "source_session_ids_json">,
): Omit<MetadataBackfillRequest, "sourceSessionIds"> {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    scopeType: row.scope_type,
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.project_name ? { projectName: row.project_name } : {}),
    status: row.status,
    requestedAt: row.requested_at,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    ...(row.failure_reason ? { failureReason: row.failure_reason } : {}),
  };
}

function toMetadataBackfillItem(
  row: MetadataBackfillRow,
  mapSession: (row: SessionRow) => WorkSessionRecord,
): MetadataBackfillItem {
  const session = mapSession(row);
  const gaps = [
    ...(!isChangedFilesMetadataConfirmed(row.changed_files_json, row.changed_files_confirmed)
      ? ["changed_files" as const]
      : []),
    ...(!session.verification || session.verification.status === "not_run" ? ["verification" as const] : []),
  ];
  return {
    sessionId: session.id,
    projectId: session.projectId,
    projectName: session.projectName ?? session.projectId,
    projectRoot: row.project_root,
    title: session.title,
    completedAt: session.completedAt,
    changedFilesCount: session.changedFiles.length,
    changedFilesProvenanceCount: session.changedFilesProvenance.length,
    changedFileChangesCount: session.changedFileChanges.length,
    changedFiles: session.changedFiles,
    changedFilesProvenance: session.changedFilesProvenance,
    changedFileChanges: session.changedFileChanges,
    verificationStatus: session.verification?.status ?? "not_supplied",
    ...(session.verification ? { verification: session.verification } : {}),
    rawSnapshotCount: row.raw_snapshot_count,
    gaps,
    ...marksOf(session, ["changedFiles", "changedFilesProvenance", "changedFileChanges", "verification"]),
  };
}

/** The item as an Agent is given it: with where the Session was made. */
function toAgentBackfillItem(
  row: MetadataBackfillRow,
  mapSession: (row: SessionRow) => WorkSessionRecord,
): AgentMetadataBackfillItem {
  return { ...toMetadataBackfillItem(row, mapSession), checkout: storedSource(row.checkout) };
}

export class MetadataBackfillService {
  private readonly followUpCounts: DataRevisionCache<MetadataBackfillScan>;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly store: MetadataBackfillStoreReader,
  ) {
    this.followUpCounts = new DataRevisionCache(db);
  }

  /** The first request `where` finds through `index`, with its project's name. */
  private readRequest(
    index: NamedReadIndex,
    where: string,
    value: string | null,
  ): MetadataBackfillRequestRow | undefined {
    return this.db
      .prepare(
        `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
         FROM ${throughIndex(index, "r")}
         WHERE ${where} LIMIT 1`,
      )
      .get(value) as MetadataBackfillRequestRow | undefined;
  }

  private toMetadataBackfillItem(row: MetadataBackfillRow): MetadataBackfillItem {
    return toMetadataBackfillItem(row, (sessionRow) => this.store.toSession(sessionRow));
  }

  private toAgentBackfillItem(row: MetadataBackfillRow): AgentMetadataBackfillItem {
    return toAgentBackfillItem(row, (sessionRow) => this.store.toSession(sessionRow));
  }

  /**
   * The Web's preview: the first `limit` Sessions with gaps (`readGapSessions`), `truncated` when more follow, and the
   * totals and Sessions counted from the follow-up aggregate, computed once per data revision and scope and shared with
   * the context block (`followUpScan`). No read here loads every Session.
   */
  public previewMetadataBackfill(
    options: {
      projectRoot?: string;
      limit?: number;
    } = {},
  ): MetadataBackfillPreviewResult {
    let project: ProjectRecord | undefined;
    let projectId: string | undefined;
    if (options.projectRoot) {
      const decision = this.store.checkProjectRoot(options.projectRoot);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      project = projectAsAsked(decision.project, decision);
      projectId = project.id;
    }

    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
    const gaps = this.readGapSessions(projectId, limit);
    const { scannedSessions, ...totals } = this.followUpScan(projectId);
    return {
      outcome: "backfill_preview",
      project,
      scannedSessions,
      truncated: gaps.more,
      items: gaps.items,
      totals,
    };
  }

  /**
   * The first `limit` Sessions with gaps, newest completion first, and whether more follow: the Agent's keyset walk
   * (`readBackfillPreviewPage`) read page by page (each at most L) until `limit` items or the end. Its look-ahead row
   * makes `more` exact. Cost: O(p log N + s) for p projects and s Sessions passed up to the last item's look-ahead,
   * where this read used to load and test every live tracked Session.
   */
  private readGapSessions(
    projectId: string | undefined,
    limit: number,
  ): { items: MetadataBackfillItem[]; more: boolean } {
    const projects = projectId
      ? [projectId]
      : (this.db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map((row) => row.id);
    const filter = keysetFilterOf({ projectId });
    const items: MetadataBackfillItem[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = readBackfillPreviewPage<MetadataBackfillRow>(this.db, projects, backfillRowsSql, filter, {
        cursor,
        limit: Math.min(limit - items.length, BACKFILL_PREVIEW_PAGE_LIMIT),
      });
      // The cursor is this loop's own, read against the same filter, so it is never refused.
      if ("outcome" in page) throw new Error(page.reason);
      items.push(...page.items.map((row) => this.toMetadataBackfillItem(row)));
      if (page.completeness.state === "complete") return { items, more: false };
      if (items.length >= limit || !("nextCursor" in page.completeness)) return { items, more: true };
      cursor = page.completeness.nextCursor;
    }
  }

  /** The follow-up totals and the live tracked Sessions counted, one aggregate per data revision and scope. */
  private followUpScan(projectId: string | undefined): MetadataBackfillScan {
    return { ...this.followUpCounts.get(projectId ?? "", () => this.scanMetadataBackfillFollowUps(projectId)) };
  }

  /**
   * The Agent's preview, by cursor (`readBackfillPreviewPage`): the tracked Sessions with gaps, newest completion first,
   * each page cut by its answer's budget when one is given, and the exact total beside the first: the Web preview's
   * (`followUpScan`), which tests every Session once per data revision. One read is one snapshot.
   */
  public previewMetadataBackfillByCursor(
    options: MetadataBackfillPreviewCursorQuery = {},
  ): MetadataBackfillPreviewCursorResult {
    return runReadTransaction(this.db, () => this.previewPage(options));
  }

  private previewPage(options: MetadataBackfillPreviewCursorQuery): MetadataBackfillPreviewCursorResult {
    let project: { id: string; name: string } | undefined;
    if (options.projectRoot) {
      const decision = this.store.checkProjectRoot(options.projectRoot);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      project = { id: decision.project.id, name: decision.project.name };
    }
    const frame = project ? { project } : {};
    const answer = options.budget;
    const projects = project
      ? [project.id]
      : (this.db.prepare(TRACKED_PROJECT_IDS_SQL).all() as Array<{ id: string }>).map((row) => row.id);
    const page = readBackfillPreviewPage<MetadataBackfillRow>(
      this.db,
      projects,
      backfillRowsSql,
      keysetFilterOf({ projectId: project?.id }),
      {
        cursor: options.cursor,
        limit: options.limit,
        ...(answer
          ? {
              budget: {
                capacity: answer.capacity - answer.frame(frame),
                weigh: (row: MetadataBackfillRow) => answer.weigh(this.toAgentBackfillItem(row)),
              },
            }
          : {}),
      },
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    return {
      outcome: "backfill_preview",
      ...frame,
      items: page.items.map((row) => this.toAgentBackfillItem(row)),
      completeness: page.completeness,
      ...firstPageTotal(options.cursor, page, () => this.followUpScan(project?.id).needsBackfill),
    };
  }

  public countMetadataBackfillFollowUps(options: { projectRoot?: string } = {}): MetadataBackfillTotals | undefined {
    let projectId: string | undefined;
    if (options.projectRoot) {
      const decision = this.store.checkProjectRoot(options.projectRoot);
      if (!decision.allowed || !decision.project) {
        return undefined;
      }
      projectId = decision.project.id;
    }
    // Policy is checked above on every call; only the count is reused.
    const { scannedSessions: _scanned, ...totals } = this.followUpScan(projectId);
    return totals;
  }

  /** The request this key opened before, or a conflict when it is another scope's; undefined for a new key. */
  private requestOfKey(
    idempotencyKey: string,
    projectId: string | null,
  ): CreateMetadataBackfillRequestResult | undefined {
    const named = this.readRequest(
      "sqlite_autoindex_metadata_backfill_requests_2",
      "r.idempotency_key = ?",
      idempotencyKey,
    );
    if (!named) return undefined;
    // A key names a request of one scope; another scope's request is neither returned nor treated as a duplicate.
    if (named.project_id !== projectId) {
      return {
        outcome: "idempotency_conflict",
        idempotencyKey: named.idempotency_key,
        reason: REASON_ZH.backfillKeyTaken,
      };
    }
    return this.requestCreated(asMarkedAt(this.db, BACKFILL_REQUESTS).row(named), true);
  }

  private requestCreated(row: MetadataBackfillRequestRow, duplicate: boolean): MetadataBackfillRequestCreatedResult {
    const request = toMetadataBackfillRequest(row);
    return { outcome: "metadata_backfill_request", duplicate, request, notCollected: this.notCollected(request) };
  }

  /**
   * The gaps of a request's scope that are not of the request, in the caller's snapshot:
   *
   *   notCollected = |gaps open now| − |gaps open now among its sources|
   *
   * Both count live Sessions of tracked projects, so the second set is part of the first. Cost: the follow-up scan and a
   * key seek per source.
   */
  private notCollected({ projectId, sourceSessionIds }: MetadataBackfillRequest): number {
    const { count } = this.db
      .prepare(COUNTED_SOURCE_GAPS_SQL)
      .get(JSON.stringify(sourceSessionIds), projectId ?? null) as { count: number };
    return this.followUpScan(projectId).needsBackfill - count;
  }

  public createMetadataBackfillRequest(input: CreateMetadataBackfillRequestInput): CreateMetadataBackfillRequestResult {
    const scope = this.writeScope(input.projectId);
    if ("outcome" in scope) return scope;
    return this.createRequestFor(scope, input.idempotencyKey);
  }

  /** A request for a scope the caller has decided. */
  public createRequestFor<Identity extends object>(
    scope: WriteScope<Identity>,
    key: string | undefined,
  ): CreateMetadataBackfillRequestResult | Refusal<Identity> {
    const project = "decision" in scope ? scope.decision.project : undefined;
    const projectId = project?.id ?? null;
    const givenKey = key?.trim();
    // Before the replay, which writes nothing and so tells a request as it is stored.
    const gaveUp = failStalledRequests(this.db, BACKFILL_REQUESTS);
    const replay = () => (givenKey ? this.requestOfKey(givenKey, projectId) : undefined);
    // A resent key, then the scope's open request, then a new one, under one write lock: one open request per scope.
    return writeFor(this.db, scope, replay, (): CreateMetadataBackfillRequestResult => {
      // A stalled request is not open: one that another writer kept from being failed above is failed here.
      if (gaveUp) failStalledRequests(this.db, BACKFILL_REQUESTS);
      const open = this.readRequest(
        "idx_metadata_backfill_requests_scope",
        `r.project_id IS ? AND r.status IN ${openStatusSql("metadata_backfill_requests")} ORDER BY r.requested_at DESC, r.walk_seq DESC`,
        projectId,
      );
      if (open) return this.requestCreated(open, true);
      const gaps = this.readGapSessions(project?.id, METADATA_BACKFILL_SOURCE_LIMIT);
      if (gaps.items.length === 0) {
        return {
          outcome: "metadata_backfill_not_needed",
          scannedSessions: this.followUpScan(project?.id).scannedSessions,
          reason: REASON_ZH.backfillNotNeeded,
        };
      }
      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO metadata_backfill_requests (
             id, idempotency_key, scope_type, project_id, status, requested_at, source_session_ids_json
           ) VALUES (@id, @idempotencyKey, @scopeType, @projectId, 'pending', @requestedAt, @sourceSessionIds)`,
        )
        .run({
          id,
          idempotencyKey: givenKey || `metadata-backfill-${randomUUID()}`,
          scopeType: project ? "project" : "all",
          projectId,
          requestedAt: nowIso(),
          sourceSessionIds: JSON.stringify(gaps.items.map((item) => item.sessionId)),
        });
      const row = this.requestById(id);
      if (!row) {
        throw new Error("Metadata backfill request was inserted but could not be loaded.");
      }
      return this.requestCreated(row, false);
    });
  }

  /** The newest requests with their source Session IDs (a first page of the list, without a budget), for the Web. */
  public listMetadataBackfillRequests(
    options: MetadataBackfillRequestQuery = {},
  ): MetadataBackfillRequestListQueryResult {
    failStalledRequests(this.db, BACKFILL_REQUESTS, { projectId: options.projectId });
    const skipped = this.skippedScope(options.projectId);
    if (skipped) return skipped;
    const page = readRequestPage<MetadataBackfillRequestRow>(
      this.db,
      "metadata_backfill_requests",
      requestListScope(options),
      { limit: options.limit ?? 20 },
    );
    if ("outcome" in page) throw new Error("A first page has no cursor to refuse.");
    return { outcome: "metadata_backfill_requests", requests: page.items.map(toMetadataBackfillRequest) };
  }

  /**
   * The newest open (pending or processing) requests a context block shows: those of the project (which the context checked) and of no project, or
   * every tracked project's and no project's when none is given (`readRequestPage`, two partitions per project).
   */
  public listOpenMetadataBackfillRequests(projectId: string | undefined, limit: number): MetadataBackfillRequest[] {
    failStalledRequests(this.db, BACKFILL_REQUESTS);
    const page = readRequestPage<MetadataBackfillRequestRow>(
      this.db,
      "metadata_backfill_requests",
      {
        projectId,
        withNoProject: true,
        statuses: OPEN_STATUSES.metadata_backfill_requests,
        checks: [],
        checkParameters: [],
        checkFilter: {},
      },
      { limit },
    );
    if ("outcome" in page) throw new Error("A first page has no cursor to refuse.");
    return page.items.map(toMetadataBackfillRequest);
  }

  /**
   * The requests newest first, by cursor (`readAgentRequestPage`): each page cut by its answer's budget when one is
   * given, the exact total beside the first. A project is checked first; the scope type is a check on each request the
   * walk finds. A request carries the count of its source Sessions, not their IDs, so a page's read is bounded by the
   * read budget `backfill.requests`.
   */
  public listMetadataBackfillRequestsByCursor(
    options: MetadataBackfillRequestCursorQuery = {},
  ): MetadataBackfillRequestCursorResult {
    failStalledRequests(this.db, BACKFILL_REQUESTS, { projectId: options.projectId });
    const skipped = this.skippedScope(options.projectId);
    if (skipped) return skipped;
    const page = readAgentRequestPage(this.db, "metadata_backfill_requests", requestListScope(options), {
      ...options,
      toRequest: toCountedMetadataBackfillRequest,
    });
    return "outcome" in page ? page : { outcome: "metadata_backfill_requests", ...page };
  }

  /** A list's project scope refused (unregistered, or not tracked for recording), or undefined when it may be read. */
  private skippedScope(projectId: string | undefined): ProjectIdSkippedResult | undefined {
    const scope = this.writeScope(projectId);
    return "outcome" in scope ? scope : undefined;
  }

  /** What a write of a backfill is for: its project or every one, or the answer that refuses the project. */
  private writeScope(
    projectId: string | null | undefined,
  ): WriteScope<{ projectId: string }> | Refusal<{ projectId: string }> {
    if (!projectId) return EVERY_PROJECT;
    const decision = this.store.checkProjectById(projectId);
    return decision.allowed ? forProject(decision) : refusal(decision, { projectId });
  }

  /** The scope of a stored request. Its project alone is read: its row holds every source id. */
  private requestScope(
    requestId: string,
  ): WriteScope<{ projectId: string }> | Refusal<{ projectId: string }> | MetadataBackfillRequestNotFoundResult {
    const row = this.db
      .prepare(
        `SELECT r.project_id FROM ${throughIndex("sqlite_autoindex_metadata_backfill_requests_1", "r")} WHERE r.id = ?`,
      )
      .get(requestId) as { project_id: string | null } | undefined;
    return row ? this.writeScope(row.project_id) : { outcome: "not_found", requestId };
  }

  private requestById(requestId: string): MetadataBackfillRequestRow | undefined {
    return this.readRequest("sqlite_autoindex_metadata_backfill_requests_1", "r.id = ?", requestId);
  }

  /** The one way a stored request is written: under the lock, its project asked again and stale requests recovered. */
  private writeRequest<Answer>(
    requestId: string,
    write: (row: MetadataBackfillRequestRow) => Answer,
  ): Answer | Refusal<{ projectId: string }> | MetadataBackfillRequestNotFoundResult {
    const scope = this.requestScope(requestId);
    if ("outcome" in scope) return scope;
    return writeFor(this.db, scope, UNDER_LOCK, () => {
      failStalledRequests(this.db, BACKFILL_REQUESTS);
      const row = this.requestById(requestId);
      return row ? write(row) : { outcome: "not_found" as const, requestId };
    });
  }

  public cancelMetadataBackfillRequest(requestId: string): CancelMetadataBackfillRequestResult {
    return this.writeRequest(requestId, (row): CancelMetadataBackfillRequestResult => {
      const request = toMetadataBackfillRequest(row);
      if (request.status === "cancelled") {
        return { outcome: "metadata_backfill_request_cancelled", duplicate: true, request };
      }
      if (!isWorkableStatus("metadata_backfill_requests", request.status)) {
        return {
          outcome: "metadata_backfill_cancel_rejected",
          requestId,
          status: request.status,
          reason: REASON_ZH.backfillNotCancellable,
        };
      }

      this.db
        .prepare(
          `UPDATE metadata_backfill_requests
         SET status = 'cancelled', failure_reason = ?,
           completed_at = ${advancedAtSql("metadata_backfill_requests", "@now")}
         WHERE id = ? AND status IN ${openStatusSql("metadata_backfill_requests")}`,
        )
        .run({ now: nowIso() }, "使用者取消這次 metadata 回補；Session 原有資料保留。", requestId);
      return {
        outcome: "metadata_backfill_request_cancelled",
        duplicate: false,
        request: toMetadataBackfillRequest(this.requestById(requestId)!),
      };
    });
  }

  /** What REST answers: the Agent's context without where each Session was made. */
  public getMetadataBackfillContext(
    options: Omit<MetadataBackfillRequestContextQuery, "budget">,
  ): MetadataBackfillRequestContextQueryResult {
    const context = this.getMetadataBackfillContextForAgent(options);
    if (context.outcome !== "metadata_backfill_context") return context;
    return { ...context, items: context.items.map(({ checkout: _checkout, ...item }) => item) };
  }

  /**
   * A request's open gaps, by cursor (`BACKFILL_CONTEXT_BY_POSITION`): its saved Sessions, from the cursor's position on,
   * each looked up by key and kept while it is live, in a tracked project (the request's, for a project request) and
   * still has a gap; each page cut by its answer's budget when one is given (its frame is the request, as this read
   * leaves it). Known algorithm: keyset paging on the position, next-fit: a page parses the frozen list once and seeks
   * the Sessions from its cursor to its look-ahead row, O(n + s log N) for a list of n and s Sessions passed.
   *
   * A read moves a pending request to processing, so it times out even with nothing to fill. A read from the start
   * completes it when no source keeps a gap (`SOURCE_GAP_SQL`); a cursor page completes nothing.
   */
  public getMetadataBackfillContextForAgent(
    options: MetadataBackfillRequestContextQuery,
  ): AgentMetadataBackfillContextQueryResult {
    const { requestId } = options;
    const scope = this.requestScope(requestId);
    if ("outcome" in scope) return scope;
    return readContext(
      this.db,
      BACKFILL_REQUESTS,
      scope,
      requestId,
      (now) => {
        this.startRequest(requestId, now);
        if (options.cursor === undefined) this.completeFilled(requestId);
      },
      () => this.contextOf(options),
    );
  }

  /** Undefined when the lock is needed first: a request still pending, or one this read from the start completes. */
  private contextOf(options: MetadataBackfillRequestContextQuery): AgentMetadataBackfillContextQueryResult | undefined {
    const row = this.requestById(options.requestId);
    if (!row) return { outcome: "not_found", requestId: options.requestId };
    const request = toMetadataBackfillRequest(row);
    if (request.status === "cancelled" || request.status === "failed") {
      return {
        outcome: "metadata_backfill_request_not_ready",
        request,
        reason:
          request.status === "cancelled"
            ? REASON_ZH.backfillCancelledBeforeRead
            : (request.failureReason ?? BACKFILL_REQUESTS.failureReason),
      };
    }
    const page = this.contextPage(request, options);
    if (page.outcome !== "metadata_backfill_context") return page;
    if (request.status === "pending") return undefined;
    // A page lists only what can be filled now, so an empty one does not complete: a paused project's gap is still open.
    const nothingListed = options.cursor === undefined && page.items.length === 0;
    if (request.status === "processing" && nothingListed && !this.hasGap(request)) return undefined;
    return options.cursor === undefined ? { ...page, ...this.leftOutOf(request) } : page;
  }

  /** Reads each Session once, in the order the batch is applied. A cancelled or unknown request asks Git nothing. */
  public observeMetadataBackfill(input: MetadataBackfillApplyInput): MetadataBackfillObservation {
    const observed = new Map<string, MetadataObservation | { failure: unknown }>();
    if (input.requestId) {
      const row = this.db
        .prepare(
          `SELECT r.status FROM ${throughIndex("sqlite_autoindex_metadata_backfill_requests_1", "r")} WHERE r.id = ?`,
        )
        .get(input.requestId) as { status: string } | undefined;
      if (!row || row.status === "cancelled") return observed;
    }
    for (const update of input.updates) {
      if (observed.has(update.sessionId)) continue;
      try {
        observed.set(update.sessionId, this.store.observeSessionMetadata(update));
      } catch (failure) {
        observed.set(update.sessionId, { failure });
      }
    }
    return observed;
  }

  /**
   * The default observation is read before the write transaction opens. Everything else (the recovery of stale
   * requests, the claim, every item, the read of what is left) is one transaction: a call that throws stored nothing.
   */
  public applyMetadataBackfill(
    input: MetadataBackfillApplyInput,
    observed: MetadataBackfillObservation = this.observeMetadataBackfill(input),
  ): MetadataBackfillBatchResult {
    if (!input.requestId)
      return writeFor(this.db, EVERY_PROJECT, UNDER_LOCK, () => this.applyObservedBackfill(input, observed));
    const applied = this.writeRequest(input.requestId, (row): MetadataBackfillBatchResult => {
      const request = toMetadataBackfillRequest(row);
      if (request.status === "cancelled") {
        return {
          outcome: "metadata_backfill_request_not_ready",
          request,
          reason: REASON_ZH.backfillCancelledBeforeWrite,
        };
      }
      const now = nowIso();
      this.startRequest(request.id, now);
      markActive(this.db, BACKFILL_REQUESTS, request.id, now);
      return this.applyObservedBackfill(input, observed, request);
    });
    if (applied.outcome === "not_found") {
      throw new Error(`Metadata backfill request was not found: ${input.requestId}`);
    }
    return applied;
  }

  /** Moves a pending request to processing, in the caller's write transaction. */
  private startRequest(requestId: string, now: string): void {
    this.db
      .prepare(
        "UPDATE metadata_backfill_requests SET status = 'processing', started_at = ? WHERE id = ? AND status = 'pending'",
      )
      .run(now, requestId);
  }

  /** The batch, one Session at a time, in the caller's write transaction; `request` is the one it was asked for. */
  private applyObservedBackfill(
    input: MetadataBackfillApplyInput,
    observed: MetadataBackfillObservation,
    request?: MetadataBackfillRequest,
  ): MetadataBackfillBatchResult {
    const updated: WorkSessionRecord[] = [];
    const skipped: MetadataBackfillSkipped[] = [];
    const failures: MetadataBackfillFailure[] = [];
    const notices: MetadataBackfillNotice[] = [];
    const seenSessionIds = new Set<string>();

    for (const update of input.updates) {
      if (seenSessionIds.has(update.sessionId)) {
        failures.push({
          sessionId: update.sessionId,
          code: "duplicate_session",
          reason: "The same sessionId was provided more than once in this batch.",
        });
        continue;
      }
      seenSessionIds.add(update.sessionId);
      // A request of one project writes only that project's Sessions; another's is not found under it.
      if (request?.projectId && !this.inProject(update.sessionId, request.projectId)) {
        failures.push({ sessionId: update.sessionId, code: "not_found", reason: "Session was not found." });
        continue;
      }

      try {
        // Every distinct Session of a batch that reaches here was observed.
        const observation = observed.get(update.sessionId)!;
        if ("failure" in observation) throw observation.failure;
        const result = this.store.updateSessionMetadata(update, observation);
        if (result.outcome === "updated") {
          updated.push(result.session);
          const notice = noticeOf(result);
          if (notice) notices.push(notice);
        } else if (result.outcome === "skipped") {
          skipped.push({
            sessionId: result.sessionId,
            projectStatus: result.projectStatus,
            reason: result.reason,
            ...(result.cause ? { cause: result.cause } : {}),
          });
        } else failures.push(failureOf(update.sessionId, result));
      } catch (error) {
        // The environment's error is the batch's, not this Session's.
        if (isDatabaseEnvironmentError(error)) throw error;
        failures.push({
          sessionId: update.sessionId,
          code: error instanceof InvalidChangedPathError ? "invalid_path" : "failed",
          reason: error instanceof Error ? error.message : "Session metadata update failed.",
        });
      }
    }

    const left = request && this.leftOf(request.id);
    return {
      outcome: "backfill_applied",
      requestedCount: input.updates.length,
      updated,
      skipped,
      failures,
      notices,
      ...(left ?? {}),
    };
  }

  /** One page of the request's open gaps from the cursor. */
  private contextPage(
    request: MetadataBackfillRequest,
    options: MetadataBackfillRequestContextQuery,
  ): AgentMetadataBackfillContextQueryResult {
    const answer = options.budget;
    const lookup = this.db.prepare(
      backfillRowsSql(`FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
        WHERE s.id = ? AND s.voided_at IS NULL AND ${PROJECT_COLUMN_SQL("s", "status")} = 'tracked'
        ${request.projectId ? "AND s.project_id = ?" : ""}`),
    );
    const projectParameter = request.projectId ? [request.projectId] : [];
    const sourceSessionIds = request.sourceSessionIds;
    const page = runKeysetRows<ContextRow>(
      this.db,
      BACKFILL_CONTEXT_BY_POSITION,
      {
        cursor: options.cursor,
        limit: options.limit,
        filter: keysetFilterOf({ requestId: request.id }),
        ...(answer
          ? {
              budget: {
                capacity: answer.capacity - answer.frame({ request, ...unreadableSourcesNotice(request) }),
                weigh: (gap: ContextRow) => answer.weigh(this.toAgentBackfillItem(gap)),
              },
            }
          : {}),
      },
      function* (plan) {
        const after = plan.from?.[0];
        for (
          let position = typeof after === "number" ? after + 1 : 0;
          position < sourceSessionIds.length;
          position += 1
        ) {
          const gap = lookup.get(sourceSessionIds[position]!, ...projectParameter) as MetadataBackfillRow | undefined;
          if (gap) yield { ...gap, position };
        }
      },
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };

    return {
      outcome: "metadata_backfill_context",
      request,
      ...unreadableSourcesNotice(request),
      items: page.items.map((gap) => this.toAgentBackfillItem(gap)),
      completeness: page.completeness,
    };
  }

  /** A list nobody can read may hold one. */
  private hasGap({ sourceSessionIds, unreadable }: MetadataBackfillRequest): boolean {
    if (unreadable) return true;
    return this.db.prepare(SOURCE_GAP_SQL).get(JSON.stringify(sourceSessionIds)) !== undefined;
  }

  /**
   * Completes a request being processed whose sources all have what they need, in the caller's write transaction; the
   * request when it stays as it is.
   */
  private completeFilled(requestId: string): MetadataBackfillRequest | undefined {
    const request = toMetadataBackfillRequest(this.requestById(requestId)!);
    if (request.status !== "processing" || this.hasGap(request)) return request;
    this.db
      .prepare(
        "UPDATE metadata_backfill_requests SET status = 'completed', completed_at = ?, failure_reason = NULL WHERE id = ?",
      )
      .run(nowIso(), requestId);
    return undefined;
  }

  /** What a completed request says beside its own gaps: only then could its end be taken for the end of every gap. */
  private leftOutOf(request: MetadataBackfillRequest): { notCollected?: number } {
    return request.status === "completed" && !request.unreadable ? { notCollected: this.notCollected(request) } : {};
  }

  /**
   * The request after a batch, completed when nothing is left, and every gap it still has, page after page. How many a
   * request has whose Sessions nobody can read is not known, so it says none.
   */
  private leftOf(
    requestId: string,
  ): { request: MetadataBackfillRequest } & Pick<MetadataBackfillResult, "remainingItems" | "notCollected"> {
    const request = this.completeFilled(requestId) ?? toMetadataBackfillRequest(this.requestById(requestId)!);
    if (request.unreadable) return { request };
    const remainingItems: MetadataBackfillItem[] = [];
    let cursor: string | undefined;
    do {
      const page = this.contextPage(request, { requestId, ...(cursor ? { cursor } : {}) });
      if (page.outcome !== "metadata_backfill_context") break;
      remainingItems.push(...page.items);
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    } while (cursor !== undefined);
    return { request, remainingItems, ...this.leftOutOf(request) };
  }

  private inProject(sessionId: string, projectId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM sessions WHERE id = ? AND project_id = ?").get(sessionId, projectId));
  }

  private scanMetadataBackfillFollowUps(projectId: string | undefined): MetadataBackfillScan {
    const parameters = projectId ? [projectId] : [];
    const changedFilesAbsent = changedFilesMetadataMissingSql("s");
    const changedFilesUnreadable = changedFilesUnreadableSql("s.changed_files_json");
    const verificationAbsent = verificationAbsentSql("s");
    const verificationMissing = verificationMissingSql("s");
    const verificationNotRun = verificationStatusNotRunSql("s");
    const verificationUnreadable = storedCellSql("s.verification_json", VERIFICATION).unreadable;
    const needsBackfill = `(${changedFilesAbsent} = 1 OR ${verificationAbsent} OR ${verificationNotRun} = 1)`;
    const row = this.db
      .prepare(
        "SELECT " +
          `COALESCE(SUM(CASE WHEN ${needsBackfill} THEN 1 ELSE 0 END), 0) AS needs_backfill, ` +
          `COALESCE(SUM(${changedFilesAbsent} AND NOT (${changedFilesUnreadable})), 0) AS changed_files_missing, ` +
          `COALESCE(SUM(${changedFilesUnreadable}), 0) AS changed_files_unreadable, ` +
          `COALESCE(SUM(CASE WHEN ${needsBackfill} AND ${verificationMissing} = 1 THEN 1 ELSE 0 END), 0) AS verification_missing, ` +
          `COALESCE(SUM(CASE WHEN ${needsBackfill} AND ${verificationNotRun} = 1 THEN 1 ELSE 0 END), 0) AS verification_not_run, ` +
          `COALESCE(SUM(${verificationUnreadable}), 0) AS verification_unreadable, ` +
          "COUNT(*) AS scanned_sessions " +
          liveTrackedSessionsSql(projectId !== undefined),
      )
      .get(...parameters) as MetadataBackfillCountRow;
    return {
      needsBackfill: row.needs_backfill,
      changedFilesMissing: row.changed_files_missing,
      verificationMissing: row.verification_missing,
      verificationNotRun: row.verification_not_run,
      ...(row.changed_files_unreadable > 0 ? { changedFilesUnreadable: row.changed_files_unreadable } : {}),
      ...(row.verification_unreadable > 0 ? { verificationUnreadable: row.verification_unreadable } : {}),
      scannedSessions: row.scanned_sessions,
    };
  }
}
