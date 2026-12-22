import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  CountedSources,
  CancelMetadataBackfillRequestResult,
  CreateMetadataBackfillRequestInput,
  CreateMetadataBackfillRequestResult,
  MetadataBackfillApplyInput,
  MetadataBackfillBatchResult,
  MetadataBackfillFailure,
  MetadataBackfillItem,
  MetadataBackfillPreviewCursorQuery,
  MetadataBackfillPreviewCursorResult,
  MetadataBackfillPreviewResult,
  MetadataBackfillRequest,
  MetadataBackfillRequestContextQuery,
  MetadataBackfillRequestContextQueryResult,
  MetadataBackfillRequestCursorQuery,
  MetadataBackfillRequestCursorResult,
  MetadataBackfillRequestListQueryResult,
  MetadataBackfillRequestQuery,
  MetadataBackfillSkipped,
  PolicyDecision,
  ProjectIdSkippedResult,
  ProjectRecord,
  UpdateSessionMetadataInput,
  UpdateSessionMetadataResult,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { KEYSET_CURSOR_SHAPES } from "@work-intelligence/core";
import { BACKFILL_CONTEXT_PAGE_LIMIT, BACKFILL_PREVIEW_PAGE_LIMIT } from "@work-intelligence/schema";
import { nowIso } from "@work-intelligence/shared";
import { advancedAtSql } from "./version-rank.js";
import { isChangedFilesMetadataConfirmed } from "./changed-files-confirmation.js";
import { DataRevisionCache } from "./data-revision-cache.js";
import { MetadataBackfillRepository } from "./metadata-backfill-repository.js";
import { runImmediateTransaction as runImmediateSqlTransaction } from "./sqlite-transaction.js";
import { sessionColumns, type SessionRow } from "./session-repository.js";
import { throughIndex } from "./database-schema.js";
import { readBackfillPreviewPage } from "./metadata-backfill-preview.js";
import { keysetFilterOf, runKeysetRows, type KeysetSpec } from "./query/keyset.js";
import { OPEN_REQUEST_STATUSES, readRequestPage, type RequestListScope } from "./request-lists.js";
import {
  perTrackedProject,
  PROJECT_COLUMN_SQL,
  PROJECT_NAME_SQL,
  TRACKED_PROJECT_IDS_SQL,
} from "./query/single-candidate.js";
import { refusal } from "./policy-helper.js";
import type { MetadataObservation } from "./session-record-service.js";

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
  source_session_count: number;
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
  verification_missing: number;
  verification_not_run: number;
  scanned_sessions: number;
};

type MetadataBackfillScan = MetadataBackfillTotals & { scannedSessions: number };

/**
 * The live Sessions of the tracked projects (alias `s`), each tracked project id driving a seek of its live-Session
 * index; `given` binds one project's id first (`perTrackedProject`). Cost: the live Sessions of those projects.
 */
function liveTrackedSessionsSql(given: boolean): string {
  return `FROM ${perTrackedProject("idx_sessions_project_voided_completed", "s", given)}
  WHERE s.voided_at IS NULL`;
}

function changedFilesMetadataMissingSql(alias: string): string {
  const json = `${alias}.changed_files_json`;
  const validJsonArray =
    `CASE WHEN json_valid(${json}) THEN CASE WHEN json_type(${json}) = 'array' ` +
    `THEN ${json} ELSE '[]' END ELSE '[]' END`;
  return (
    `CASE WHEN json_valid(${json}) THEN CASE WHEN json_type(${json}) = 'array' ` +
    `AND NOT EXISTS (SELECT 1 FROM json_each(${validJsonArray}) AS changed_file WHERE changed_file.type <> 'text') ` +
    `AND (json_array_length(${json}) > 0 OR ${alias}.changed_files_confirmed = 1) ` +
    `THEN 0 ELSE 1 END ELSE 1 END`
  );
}

function verificationValueFalsySql(alias: string): string {
  const json = `${alias}.verification_json`;
  return (
    `CASE WHEN ${json} IS NULL OR NOT json_valid(${json}) THEN 1 ` +
    `WHEN json_type(${json}) IN ('null', 'false') THEN 1 ` +
    `WHEN json_type(${json}) IN ('integer', 'real') AND json_extract(${json}, '$') = 0 THEN 1 ` +
    `WHEN json_type(${json}) = 'text' AND json_extract(${json}, '$') = '' THEN 1 ELSE 0 END`
  );
}

function verificationStatusNotSuppliedSql(alias: string): string {
  const json = `${alias}.verification_json`;
  const falsy = verificationValueFalsySql(alias);
  return (
    `CASE WHEN ${falsy} = 1 THEN 1 ` +
    `WHEN json_type(${json}, '$.status') IS NULL OR json_type(${json}, '$.status') = 'null' ` +
    `THEN 1 ELSE 0 END`
  );
}

function verificationStatusNotRunSql(alias: string): string {
  const json = `${alias}.verification_json`;
  return (
    `CASE WHEN json_valid(${json}) AND json_type(${json}, '$.status') = 'text' ` +
    `AND json_extract(${json}, '$.status') = 'not_run' THEN 1 ELSE 0 END`
  );
}

function metadataBackfillCandidateSql(alias: string): string {
  const changedFilesMissing = changedFilesMetadataMissingSql(alias);
  const verificationFalsy = verificationValueFalsySql(alias);
  const verificationNotRun = verificationStatusNotRunSql(alias);
  return `(${changedFilesMissing} = 1 OR ${verificationFalsy} = 1 OR ${verificationNotRun} = 1)`;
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

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function toMetadataBackfillRequest(row: MetadataBackfillRequestRow): MetadataBackfillRequest {
  return {
    ...metadataBackfillRequestFields(row),
    sourceSessionIds: parseJson<string[]>(row.source_session_ids_json, []),
  };
}

function toCountedMetadataBackfillRequest(
  row: CountedMetadataBackfillRequestRow,
): CountedSources<MetadataBackfillRequest> {
  return { ...metadataBackfillRequestFields(row), sourceSessionCount: row.source_session_count };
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
  const mapped = mapSession(row);
  // Legacy or hand-edited rows may hold JSON `null`, which parseJson returns as-is.
  const session = {
    ...mapped,
    changedFiles: Array.isArray(mapped.changedFiles) ? mapped.changedFiles : [],
    changedFilesProvenance: Array.isArray(mapped.changedFilesProvenance) ? mapped.changedFilesProvenance : [],
    changedFileChanges: Array.isArray(mapped.changedFileChanges) ? mapped.changedFileChanges : [],
    verification: mapped.verification ?? undefined,
  };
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
  };
}

export class MetadataBackfillService {
  private readonly followUpCounts: DataRevisionCache<MetadataBackfillScan>;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly store: MetadataBackfillStoreReader,
    private readonly repository: MetadataBackfillRepository,
  ) {
    this.followUpCounts = new DataRevisionCache(db);
  }

  private toMetadataBackfillItem(row: MetadataBackfillRow): MetadataBackfillItem {
    return toMetadataBackfillItem(row, (sessionRow) => this.store.toSession(sessionRow));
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
      project = decision.project;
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
   * each page cut by its answer's budget when one is given. No totals: they count a test of every Session, on every
   * page, and go stale while the pages are read; `completeness` says whether more follow.
   */
  public previewMetadataBackfillByCursor(
    options: MetadataBackfillPreviewCursorQuery = {},
  ): MetadataBackfillPreviewCursorResult {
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
                weigh: (row: MetadataBackfillRow) => answer.weigh(this.toMetadataBackfillItem(row)),
              },
            }
          : {}),
      },
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    return {
      outcome: "backfill_preview",
      ...frame,
      items: page.items.map((row) => this.toMetadataBackfillItem(row)),
      completeness: page.completeness,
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
    const scan = this.followUpScan(projectId);
    return {
      needsBackfill: scan.needsBackfill,
      changedFilesMissing: scan.changedFilesMissing,
      verificationMissing: scan.verificationMissing,
      verificationNotRun: scan.verificationNotRun,
    };
  }

  public createMetadataBackfillRequest(input: CreateMetadataBackfillRequestInput): CreateMetadataBackfillRequestResult {
    this.repository.recoverStale();
    let project: ProjectRecord | undefined;
    if (input.projectId) {
      project = this.store.getProjectById(input.projectId);
      if (!project) {
        return refusal(
          undefined,
          { projectId: input.projectId },
          "Project is not registered.",
        ) satisfies ProjectIdSkippedResult;
      }
      const decision = this.store.checkProjectById(project.id);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectId: project.id }) satisfies ProjectIdSkippedResult;
      }
    }

    const preview = this.previewMetadataBackfill({ projectRoot: project?.rootPath, limit: 500 });
    if (preview.outcome !== "backfill_preview") {
      return preview;
    }
    const sourceSessionIds = preview.items.map((item) => item.sessionId);
    if (sourceSessionIds.length === 0) {
      return {
        outcome: "metadata_backfill_not_needed",
        scannedSessions: preview.scannedSessions,
        reason: "目前沒有需要回補的 metadata。",
      };
    }

    const scopeType = project ? "project" : "all";
    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      `metadata-backfill-${createHash("sha256")
        .update(`${scopeType}:${project?.id ?? "all"}:${sourceSessionIds.join(",")}`)
        .digest("hex")}`;
    return runImmediateSqlTransaction(this.db, () => {
      const existingRow = this.db
        .prepare(
          `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
           FROM ${throughIndex("sqlite_autoindex_metadata_backfill_requests_2", "r")}
           WHERE r.idempotency_key = ?`,
        )
        .get(idempotencyKey) as MetadataBackfillRequestRow | undefined;
      if (existingRow) {
        // A key names a request of one scope; another scope's request is neither returned nor treated as a duplicate.
        if (existingRow.project_id !== (project?.id ?? null)) {
          return {
            outcome: "idempotency_conflict",
            idempotencyKey,
            reason: "這個 idempotencyKey 已被其他範圍的請求使用，這次沒有建立請求；請改用新的 idempotencyKey。",
          };
        }
        if (existingRow.status === "cancelled") {
          // A cancelled request must not block a later scan with the same deterministic source set.
          const retryIdempotencyKey = `${idempotencyKey}:retry:${randomUUID()}`;
          const requestedAt = nowIso();
          const id = randomUUID();
          this.db
            .prepare(
              `INSERT INTO metadata_backfill_requests (
                 id, idempotency_key, scope_type, project_id, status, requested_at, source_session_ids_json
               ) VALUES (@id, @idempotencyKey, @scopeType, @projectId, 'pending', @requestedAt, @sourceSessionIds)`,
            )
            .run({
              id,
              idempotencyKey: retryIdempotencyKey,
              scopeType,
              projectId: project?.id ?? null,
              requestedAt,
              sourceSessionIds: JSON.stringify(sourceSessionIds),
            });
          const retryRow = this.db
            .prepare(
              `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
               FROM ${throughIndex("sqlite_autoindex_metadata_backfill_requests_1", "r")}
               WHERE r.id = ?`,
            )
            .get(id) as MetadataBackfillRequestRow | undefined;
          if (!retryRow) {
            throw new Error("Metadata backfill retry request was inserted but could not be loaded.");
          }
          return {
            outcome: "metadata_backfill_request",
            duplicate: false,
            request: toMetadataBackfillRequest(retryRow),
          };
        }
        return {
          outcome: "metadata_backfill_request",
          duplicate: true,
          request: toMetadataBackfillRequest(existingRow),
        };
      }

      const requestedAt = nowIso();
      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO metadata_backfill_requests (
             id, idempotency_key, scope_type, project_id, status, requested_at, source_session_ids_json
           ) VALUES (@id, @idempotencyKey, @scopeType, @projectId, 'pending', @requestedAt, @sourceSessionIds)`,
        )
        .run({
          id,
          idempotencyKey,
          scopeType,
          projectId: project?.id ?? null,
          requestedAt,
          sourceSessionIds: JSON.stringify(sourceSessionIds),
        });
      const row = this.db
        .prepare(
          `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
           FROM ${throughIndex("sqlite_autoindex_metadata_backfill_requests_1", "r")}
           WHERE r.id = ?`,
        )
        .get(id) as MetadataBackfillRequestRow | undefined;
      if (!row) {
        throw new Error("Metadata backfill request was inserted but could not be loaded.");
      }
      return {
        outcome: "metadata_backfill_request",
        duplicate: false,
        request: toMetadataBackfillRequest(row),
      };
    });
  }

  /** The newest requests with their source Session IDs (a first page of the list, without a budget), for the Web. */
  public listMetadataBackfillRequests(
    options: MetadataBackfillRequestQuery = {},
  ): MetadataBackfillRequestListQueryResult {
    this.repository.recoverStale();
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

  /** Puts requests whose Agent went silent back to pending (also before the attention list reads the table). */
  public recoverStaleRequests(): void {
    this.repository.recoverStale();
  }

  /**
   * The newest open (pending or processing) requests a context block shows: those of the project (which the context checked) and of no project, or
   * every tracked project's and no project's when none is given (`readRequestPage`, two partitions per project).
   */
  public listOpenMetadataBackfillRequests(projectId: string | undefined, limit: number): MetadataBackfillRequest[] {
    this.repository.recoverStale();
    const page = readRequestPage<MetadataBackfillRequestRow>(
      this.db,
      "metadata_backfill_requests",
      {
        projectId,
        withNoProject: true,
        statuses: OPEN_REQUEST_STATUSES,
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
   * The requests newest first, by cursor (`readRequestPage`): each page cut by its answer's budget when one is given,
   * no total. A project is checked first; the scope type is a check on each request the walk finds. A request carries
   * the count of its source Sessions, not their IDs, so a page's read is bounded by the read budget `backfill.requests`.
   */
  public listMetadataBackfillRequestsByCursor(
    options: MetadataBackfillRequestCursorQuery = {},
  ): MetadataBackfillRequestCursorResult {
    this.repository.recoverStale();
    const skipped = this.skippedScope(options.projectId);
    if (skipped) return skipped;
    const answer = options.budget;
    const page = readRequestPage<CountedMetadataBackfillRequestRow>(
      this.db,
      "metadata_backfill_requests",
      { ...requestListScope(options), counted: true },
      {
        cursor: options.cursor,
        limit: options.limit,
        ...(answer
          ? {
              budget: {
                capacity: answer.capacity - answer.frame({}),
                weigh: (row: CountedMetadataBackfillRequestRow) => answer.weigh(toCountedMetadataBackfillRequest(row)),
              },
            }
          : {}),
      },
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    return {
      outcome: "metadata_backfill_requests",
      items: page.items.map(toCountedMetadataBackfillRequest),
      completeness: page.completeness,
    };
  }

  /** A list's project scope refused (unregistered, or not tracked for recording), or undefined when it may be read. */
  private skippedScope(projectId: string | undefined): ProjectIdSkippedResult | undefined {
    if (!projectId) return undefined;
    const project = this.store.getProjectById(projectId);
    if (!project) {
      return refusal(undefined, { projectId }, "Project is not registered.");
    }
    const decision = this.store.checkProjectById(project.id);
    if (decision.allowed && decision.project) return undefined;
    return refusal(decision, { projectId: project.id });
  }

  public cancelMetadataBackfillRequest(requestId: string): CancelMetadataBackfillRequestResult {
    this.repository.recoverStale();
    const row = this.db
      .prepare(
        `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_metadata_backfill_requests_1", "r")}
         WHERE r.id = ?`,
      )
      .get(requestId) as MetadataBackfillRequestRow | undefined;
    if (!row) {
      return { outcome: "not_found", requestId };
    }

    if (row.project_id) {
      const decision = this.store.checkProjectById(row.project_id);
      if (!decision?.allowed || !decision.project) {
        return refusal(decision, { projectId: row.project_id }) satisfies ProjectIdSkippedResult;
      }
    }

    const request = toMetadataBackfillRequest(row);
    if (request.status === "cancelled") {
      return { outcome: "metadata_backfill_request_cancelled", duplicate: true, request };
    }
    if (request.status !== "pending" && request.status !== "processing") {
      return {
        outcome: "metadata_backfill_cancel_rejected",
        requestId,
        status: request.status,
        reason: "只有等待 Agent 處理或 Agent 處理中的 metadata 回補可以取消。",
      };
    }

    runImmediateSqlTransaction(this.db, () =>
      this.db
        .prepare(
          `UPDATE metadata_backfill_requests
         SET status = 'cancelled', failure_reason = ?,
           completed_at = ${advancedAtSql("metadata_backfill_requests", "@now")}
         WHERE id = ? AND status IN ('pending', 'processing')`,
        )
        .run({ now: nowIso() }, "使用者取消這次 metadata 回補；Session 原有資料保留。", requestId),
    );
    const nextRow = this.db
      .prepare(
        `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_metadata_backfill_requests_1", "r")}
         WHERE r.id = ?`,
      )
      .get(requestId) as MetadataBackfillRequestRow | undefined;
    if (!nextRow) {
      return { outcome: "not_found", requestId };
    }
    const nextRequest = toMetadataBackfillRequest(nextRow);
    if (nextRequest.status !== "cancelled") {
      return {
        outcome: "metadata_backfill_cancel_rejected",
        requestId,
        status: nextRequest.status,
        reason: "這次 metadata 回補已在取消前被其他流程更新，請重新整理狀態。",
      };
    }
    return { outcome: "metadata_backfill_request_cancelled", duplicate: false, request: nextRequest };
  }

  /**
   * A request's open gaps, by cursor (`BACKFILL_CONTEXT_BY_POSITION`): its saved Sessions, from the cursor's position on,
   * each looked up by key and kept while it is live, in a tracked project (the request's, for a project request) and
   * still has a gap; each page cut by its answer's budget when one is given (its frame is the request, as this read
   * leaves it). Known algorithm: keyset paging on the position, next-fit: a page parses the frozen list once and seeks
   * the Sessions from its cursor to its look-ahead row, O(n + s log N) for a list of n and s Sessions passed.
   *
   * A page with a gap moves a pending request to processing. A read from the start that finds none completes the
   * request: a cursor page sees only what follows its position, so it completes nothing.
   */
  public getMetadataBackfillContext(
    options: MetadataBackfillRequestContextQuery,
  ): MetadataBackfillRequestContextQueryResult {
    this.repository.recoverStale();
    const row = this.db
      .prepare(
        `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_metadata_backfill_requests_1", "r")}
         WHERE r.id = ?`,
      )
      .get(options.requestId) as MetadataBackfillRequestRow | undefined;
    if (!row) {
      return { outcome: "not_found", requestId: options.requestId };
    }

    if (row.project_id) {
      const decision = this.store.checkProjectById(row.project_id);
      if (!decision?.allowed || !decision.project) {
        return refusal(decision, { projectId: row.project_id }) satisfies ProjectIdSkippedResult;
      }
    }

    const request = toMetadataBackfillRequest(row);
    if (request.status === "cancelled") {
      return {
        outcome: "metadata_backfill_request_not_ready",
        request,
        reason: "這筆 metadata 回補請求已取消；請由使用者重新建立請求後再處理。",
      };
    }

    const now = nowIso();
    // The frame holds the request as this read leaves it: a pending one may become processing, with its start time.
    const framed: MetadataBackfillRequest =
      request.status === "pending" ? { ...request, status: "processing", startedAt: now } : request;
    const answer = options.budget;
    const lookup = this.db.prepare(
      backfillRowsSql(`FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
        WHERE s.id = ? AND s.voided_at IS NULL AND ${PROJECT_COLUMN_SQL("s", "status")} = 'tracked'
        ${row.project_id ? "AND s.project_id = ?" : ""}`),
    );
    const projectParameter = row.project_id ? [row.project_id] : [];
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
                capacity: answer.capacity - answer.frame({ request: framed }),
                weigh: (gap: ContextRow) => answer.weigh(this.toMetadataBackfillItem(gap)),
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

    if (request.status === "pending" && page.items.length > 0) {
      runImmediateSqlTransaction(this.db, () =>
        this.db
          .prepare(
            "UPDATE metadata_backfill_requests SET status = 'processing', started_at = ? WHERE id = ? AND status = 'pending'",
          )
          .run(now, request.id),
      );
      request.status = "processing";
      request.startedAt = now;
    }
    if (
      (request.status === "pending" || request.status === "processing") &&
      options.cursor === undefined &&
      page.items.length === 0
    ) {
      runImmediateSqlTransaction(this.db, () =>
        this.db
          .prepare(
            "UPDATE metadata_backfill_requests SET status = 'completed', completed_at = ?, failure_reason = NULL WHERE id = ?",
          )
          .run(now, request.id),
      );
      request.status = "completed";
      request.completedAt = now;
    }

    return {
      outcome: "metadata_backfill_context",
      request,
      items: page.items.map((gap) => this.toMetadataBackfillItem(gap)),
      completeness: page.completeness,
    };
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

  public applyMetadataBackfill(
    input: MetadataBackfillApplyInput,
    observed: MetadataBackfillObservation = this.observeMetadataBackfill(input),
  ): MetadataBackfillBatchResult {
    this.repository.recoverStale();
    let request: MetadataBackfillRequest | undefined;
    if (input.requestId) {
      const requestRow = this.db
        .prepare(
          `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
           FROM ${throughIndex("sqlite_autoindex_metadata_backfill_requests_1", "r")}
           WHERE r.id = ?`,
        )
        .get(input.requestId) as MetadataBackfillRequestRow | undefined;
      if (!requestRow) {
        throw new Error(`Metadata backfill request was not found: ${input.requestId}`);
      }
      request = toMetadataBackfillRequest(requestRow);
      if (request.status === "cancelled") {
        return {
          outcome: "metadata_backfill_request_not_ready",
          request,
          reason: "這筆 metadata 回補請求已取消；不允許再寫入 Session。",
        };
      }
      if (request.status === "pending") {
        const startedAt = nowIso();
        this.db
          .prepare(
            "UPDATE metadata_backfill_requests SET status = 'processing', started_at = ? WHERE id = ? AND status = 'pending'",
          )
          .run(startedAt, request.id);
        request.status = "processing";
        request.startedAt = startedAt;
      }
    }
    const updated: WorkSessionRecord[] = [];
    const skipped: MetadataBackfillSkipped[] = [];
    const failures: MetadataBackfillFailure[] = [];
    const seenSessionIds = new Set<string>();

    for (const update of input.updates) {
      if (seenSessionIds.has(update.sessionId)) {
        failures.push({
          sessionId: update.sessionId,
          reason: "The same sessionId was provided more than once in this batch.",
        });
        continue;
      }
      seenSessionIds.add(update.sessionId);

      try {
        // Every distinct Session of a batch that reaches here was observed.
        const observation = observed.get(update.sessionId)!;
        if ("failure" in observation) throw observation.failure;
        const result = this.store.updateSessionMetadata(update, observation);
        if (result.outcome === "updated") {
          updated.push(result.session);
        } else if (result.outcome === "skipped") {
          skipped.push({
            sessionId: result.sessionId,
            projectStatus: result.projectStatus,
            reason: result.reason,
          });
        } else if (result.outcome === "rejected") {
          failures.push({ sessionId: update.sessionId, reason: `${result.reason} ${result.fix}` });
        } else {
          failures.push({
            sessionId: result.sessionId,
            reason: "Session was not found.",
          });
        }
      } catch (error) {
        failures.push({
          sessionId: update.sessionId,
          reason: error instanceof Error ? error.message : "Session metadata update failed.",
        });
      }
    }

    let remainingItems: MetadataBackfillItem[] | undefined;
    if (request) {
      // Every open gap of the request, page after page; the first page, from the start, completes a request with none.
      let context = this.getMetadataBackfillContext({ requestId: request.id });
      if (context.outcome === "metadata_backfill_context") {
        request = context.request;
        remainingItems = [...context.items];
        while (context.outcome === "metadata_backfill_context" && context.completeness.state === "partial") {
          const cursor = "nextCursor" in context.completeness ? context.completeness.nextCursor : undefined;
          if (cursor === undefined) break;
          context = this.getMetadataBackfillContext({ requestId: request.id, cursor });
          if (context.outcome === "metadata_backfill_context") remainingItems.push(...context.items);
        }
      }
    }

    return {
      outcome: "backfill_applied",
      requestedCount: input.updates.length,
      updated,
      skipped,
      failures,
      ...(request ? { request } : {}),
      ...(remainingItems ? { remainingItems } : {}),
    };
  }

  private scanMetadataBackfillFollowUps(projectId: string | undefined): MetadataBackfillScan {
    const parameters = projectId ? [projectId] : [];
    const changedFilesMissing = changedFilesMetadataMissingSql("s");
    const verificationFalsy = verificationValueFalsySql("s");
    const verificationMissing = verificationStatusNotSuppliedSql("s");
    const verificationNotRun = verificationStatusNotRunSql("s");
    const needsBackfill = `(${changedFilesMissing} = 1 OR ${verificationFalsy} = 1 OR ${verificationNotRun} = 1)`;
    const row = this.db
      .prepare(
        "SELECT " +
          `COALESCE(SUM(CASE WHEN ${needsBackfill} THEN 1 ELSE 0 END), 0) AS needs_backfill, ` +
          `COALESCE(SUM(CASE WHEN ${changedFilesMissing} = 1 THEN 1 ELSE 0 END), 0) AS changed_files_missing, ` +
          `COALESCE(SUM(CASE WHEN ${needsBackfill} AND ${verificationMissing} = 1 THEN 1 ELSE 0 END), 0) AS verification_missing, ` +
          `COALESCE(SUM(CASE WHEN ${needsBackfill} AND ${verificationNotRun} = 1 THEN 1 ELSE 0 END), 0) AS verification_not_run, ` +
          "COUNT(*) AS scanned_sessions " +
          liveTrackedSessionsSql(projectId !== undefined),
      )
      .get(...parameters) as MetadataBackfillCountRow;
    return {
      needsBackfill: row.needs_backfill,
      changedFilesMissing: row.changed_files_missing,
      verificationMissing: row.verification_missing,
      verificationNotRun: row.verification_not_run,
      scannedSessions: row.scanned_sessions,
    };
  }
}
