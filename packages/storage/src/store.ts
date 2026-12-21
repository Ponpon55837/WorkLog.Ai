import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  listTextOf,
  CALENDAR_RANGE_RULES,
  isCalendarRangeIssue,
  NoopInsightProvider,
  readingZone,
  resolveCalendarRange,
  type CalendarRangeIssue,
} from "@work-intelligence/core";
import type {
  CompactKnowledgeItem,
  MatchingProject,
  ReportPresentation,
  ReportPresentationExport,
  ReportPresentationHistoryResult,
  ReportPresentationState,
  AttachEvidenceInput,
  RedactionSummary,
  AttachEvidenceResult,
  ContextQueryResult,
  DecideKnowledgeCandidateInput,
  DecideKnowledgeCandidateResult,
  KnowledgeCandidateContextResult,
  KnowledgeCandidateInput,
  KnowledgeCandidateListResult,
  KnowledgeCandidateListInput,
  AgentReviewContextQuery,
  AgentReviewContextResult,
  AgentReviewedKnowledgeListResult,
  AgentReviewPendingListResult,
  AgentReviewedKnowledgeQuery,
  AgentReviewRequestListResult,
  AgentReviewRequestQuery,
  CancelAgentReviewRequestResult,
  CreateAgentReviewRequestInput,
  CreateAgentReviewRequestResult,
  OverturnAgentReviewInput,
  OverturnAgentReviewResult,
  RequestAgentReviewInput,
  RequestAgentReviewResult,
  SubmitAgentReviewVerdictsInput,
  SubmitAgentReviewVerdictsResult,
  CancelKnowledgeCandidateRequestResult,
  RequestKnowledgeCandidatesResult,
  RequestOutstandingCleanupResult,
  SubmitKnowledgeCandidatesResult,
  LinkSessionsInput,
  LinkSessionsResult,
  SessionLinkPageResult,
  SessionLinkRelation,
  SetEvidenceVoidInput,
  SetEvidenceVoidResult,
  SetSessionVoidInput,
  SetSessionVoidResult,
  SessionVoidedFilter,
  VerificationUpdateSource,
  DateRange,
  RecallInput,
  RecallQueryResult,
  CancelMetadataBackfillRequestResult,
  CancelOutstandingCleanupRequestResult,
  CreateOutstandingCleanupRequestInput,
  CreateOutstandingCleanupRequestResult,
  OutstandingCleanupRequestCursorQuery,
  OutstandingCleanupRequestCursorResult,
  OutstandingCleanupRequestQuery,
  OutstandingCleanupRequestListResult,
  OutstandingCleanupContextQuery,
  OutstandingCleanupContextResult,
  SubmitOutstandingCleanupProposalsInput,
  SubmitOutstandingCleanupProposalsResult,
  OutstandingCleanupProposalQuery,
  OutstandingCleanupProposalListResult,
  CancelReportSynthesisRequestResult,
  CreateMetadataBackfillRequestInput,
  CreateMetadataBackfillRequestResult,
  UpdateAttentionPreference,
  AttentionPreferenceResult,
  AttentionQuery,
  AttentionResult,
  DashboardSummary,
  EvidenceRecord,
  GraphQuery,
  AttachDiagramInput,
  AttachDiagramResult,
  SetDiagramVoidInput,
  SetDiagramVoidResult,
  GraphPathQuery,
  GraphPathResult,
  GraphQueryResult,
  ActivityQuery,
  ActivityResult,
  HotspotQuery,
  TimelineQuery,
  TimelineResult,
  HotspotResult,
  HandoffImportApplyInput,
  HandoffImportBatchResult,
  HandoffImportOptions,
  HandoffImportPreview,
  HandoffImportPreviewItem,
  HandoffImportPreviewResult,
  HandoffImportFailure,
  InsightProvider,
  KnowledgeHistoryQuery,
  KnowledgeConventionActor,
  KnowledgeHistoryResult,
  KnowledgeQuery,
  KnowledgeQueryResult,
  AgentKnowledgeQueryAnswer,
  KnowledgeCursorQuery,
  KnowledgeRecord,
  KnowledgeSkippedResult,
  MetadataBackfillApplyInput,
  MetadataBackfillBatchResult,
  MetadataBackfillPreviewResult,
  MetadataBackfillRequestContextQuery,
  MetadataBackfillPreviewCursorQuery,
  MetadataBackfillPreviewCursorResult,
  MetadataBackfillRequestCursorQuery,
  MetadataBackfillRequestCursorResult,
  ReportSynthesisRequestCursorQuery,
  ReportSynthesisRequestCursorResult,
  MetadataBackfillRequestContextQueryResult,
  MetadataBackfillRequestListQueryResult,
  MetadataBackfillRequestQuery,
  PolicyDecision,
  ProjectIdSkippedResult,
  FinalizeSessionInput,
  FinalizeSessionResult,
  GitSummary,
  ProjectRecord,
  RecordKnowledgeInput,
  RecordKnowledgeResult,
  SetKnowledgeConventionResult,
  ReportExportFormat,
  ReportExportResult,
  ReportPeriod,
  ReportEvidenceKind,
  ReportInsight,
  ReportQueryResult,
  WorkReport,
  ReportPageFrame,
  ReportSource,
  ReportSourcesQueryResult,
  ReportSynthesisContextQuery,
  ReportSynthesisContextQueryResult,
  ReportSynthesisRequestQuery,
  ReportSynthesisRequestListQueryResult,
  RetryReportSynthesisRequestResult,
  ReportSummaryQuery,
  ReportSummaryQueryResult,
  ReportSynthesisStateQuery,
  ReportSynthesisStateQueryResult,
  DeleteReportSummaryResult,
  SaveReportSummaryInput,
  SaveReportSummaryResult,
  CreateReportSynthesisRequestInput,
  CreateReportSynthesisRequestResult,
  DeleteProjectResult,
  DeleteKnowledgePageResult,
  DeleteSessionResult,
  ProjectDeletionAuditRecord,
  ReportSynthesisRequestLookupResult,
  SearchQueryResult,
  SearchResult,
  SessionCursorListResult,
  SessionListResult,
  SessionDetail,
  ListSessionDecisionsInput,
  SessionDecisionListQueryResult,
  ReviewSessionDecisionInput,
  ReviewSessionDecisionResult,
  OutstandingItem,
  BatchUpdateOutstandingItemStatusInput,
  BatchUpdateOutstandingItemStatusResult,
  ListOutstandingItemIdsInput,
  ListOutstandingItemWalkInput,
  ListOutstandingItemsInput,
  OutstandingItemEventSource,
  OutstandingItemIdsResult,
  OutstandingItemWalkResult,
  OutstandingItemListQueryResult,
  OutstandingItemStatus,
  UpdateOutstandingItemStatusResult,
  ResolveOutstandingItemsInput,
  ResolveOutstandingItemsResult,
  KnowledgePageContextQuery,
  KnowledgePageContextResult,
  KnowledgePageListQuery,
  KnowledgePageListResult,
  KnowledgePageVersionCountResult,
  KnowledgePageVersionListResult,
  KnowledgePageVersionResult,
  MarkKnowledgePageCheckedInput,
  MarkKnowledgePageCheckedResult,
  RequestKnowledgePageUpdateInput,
  RequestKnowledgePageUpdateResult,
  SaveKnowledgePageInput,
  SaveKnowledgePageResult,
  UpdateKnowledgePageInput,
  UpdateKnowledgePageResult,
  SkippedResult,
  UpdateSessionMetadataInput,
  UpdateSessionMetadataResult,
  UpdateSessionSummaryInput,
  UpdateSessionSummaryResult,
  UpdateSessionTitleInput,
  UpdateSessionTitleResult,
  UpdateSessionWorkSummaryInput,
  UpdateSessionWorkSummaryResult,
  UpdateSessionVerificationResult,
  UpdateKnowledgeInput,
  UpdateKnowledgeResult,
  VerificationSummary,
  WorkSessionRecord,
  WorkSummarySections,
  PrivateSelectionField,
  SaveSessionEditsInput,
  SaveSessionEditsResult,
  DatabaseBackupDeleteResult,
  DatabaseBackupCreated,
  DatabaseBackupList,
  DatabaseBackupUnavailable,
  ProjectDataExport,
  ProjectDataExportScope,
  ProjectDataImportInput,
  ProjectDataImportPreview,
  ProjectDataImportResult,
  ProjectStatusResult,
  SessionDetailQueryResult,
  SessionAgentReadQuery,
  SessionAgentReadResult,
  AmbiguousCommitShaResult,
  SessionCursorListQueryResult,
  SessionListFrame,
  AnswerBudget,
  SessionNotFoundResult,
} from "@work-intelligence/core";
import { nowIso, serverClock, truncateText } from "@work-intelligence/shared";
import { createProjectPathResolver, ProjectPolicyGate, safeProjectPath } from "@work-intelligence/project-policy";
import { isValidBranchName, sessionDetailQuerySchema } from "@work-intelligence/schema";
import {
  backupDatabase,
  databaseBackupList,
  deleteDatabaseBackup,
  defaultBackupDirectory,
  exportDatabase,
  isBackupDue,
  type BackupRetentionOptions,
  type BackupWriteOptions,
  type ExportOptions,
} from "./backup.js";
import { segmentLengthWarnings, startedAfterCompletedWarning, suppliedCompletedAtWarnings } from "./work-timestamps.js";
import {
  HandoffImportService,
  MAX_HANDOFF_FILE_BYTES,
  type HandoffDiscoveryResult,
  type HandoffImportCandidate,
} from "./handoff-importer.js";
import { readRegularFileUtf8 } from "./regular-file-read.js";
import { safeExistingProjectPath } from "./path-safety.js";
import { createDatabaseFile, tightenDatabaseFiles } from "./database-file-permissions.js";
import {
  checkTrackedProjectById,
  checkTrackedProjectByRoot,
  skippedByProjectId,
  skippedByRoot,
} from "./policy-helper.js";
import { createPageInfo } from "./pagination.js";
import { GraphBuilder } from "./graph-builder.js";
import { KnowledgeRepository } from "./knowledge-repository.js";
import { registerListSearchFunctions } from "./list-search-scan.js";
import { ProjectRepository, type ProjectUpdate } from "./project-repository.js";
import { ProjectLocationService } from "./project-location-service.js";
import { MetadataBackfillService } from "./metadata-backfill-service.js";
import { MetadataBackfillRepository } from "./metadata-backfill-repository.js";
import { ReportReadService, type ReportReadOptions } from "./report-service.js";
import { reportSources } from "./report-source-evidence.js";
import { ReportSynthesisService } from "./report-synthesis-service.js";
import { ReportSynthesisRequestRepository } from "./report-synthesis-request-repository.js";
import {
  SessionRepository,
  sessionColumns,
  type SessionListOptions,
  type SessionListQuery,
  type SessionRow,
} from "./session-repository.js";
import { walkSessionIds, type SessionWalkOptions } from "./session-walk.js";
import {
  assertDatabaseSchemaVersion,
  assertNodeSqliteSupported,
  DatabaseInitializationError,
  DEFAULT_BUSY_TIMEOUT_MS,
  DEFAULT_CACHE_SIZE_KIB,
  openDatabaseConnection,
} from "./database-connection.js";
import { initializeWorkIntelligenceDatabase, type UpgradeFenceVerdict } from "./database-initialization.js";
import {
  runAfterImmediateTransaction,
  runImmediateTransaction as runImmediateSqlTransaction,
  runReadTransaction,
  setImmediateTransactionGate,
} from "./sqlite-transaction.js";
import { isDatabaseSchemaChangedError, SchemaWriteGate } from "./schema-write-gate.js";
import { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";
import { KnowledgeCandidateService } from "./knowledge-candidates.js";
import { DiagramService } from "./diagram-service.js";
import { ActivityRepository } from "./activity-repository.js";
import { HotspotRepository, type HotspotOptions } from "./hotspot-repository.js";
import { TimelineRepository } from "./timeline-repository.js";
import { SearchRepository } from "./search-repository.js";
import { ContextRecallService, type ContextFocus } from "./context-recall-service.js";
import { ProjectDataTransferService, ValidatedProjectDataImport } from "./project-data-transfer.js";
import {
  SessionAgentReadService,
  sameSessionRevision,
  sessionUnchanged,
  toAgentSessionDetail,
} from "./session-agent-read-service.js";
import { SessionRecordService } from "./session-record-service.js";
import { SessionDecisionService } from "./session-decision-service.js";
import { nextStepsRewrite, OutstandingItemService } from "./outstanding-item-service.js";
import { AgentReviewService } from "./agent-review-service.js";
import { OutstandingCleanupService } from "./outstanding-cleanup-service.js";
import { ReportPresentationService } from "./report-presentation-service.js";
import { RelatedWorkService } from "./related-work-service.js";
import type { FileHistoryQuery, FileHistoryQueryResult, RelatedWorkResult } from "@work-intelligence/core";
import { AttentionService } from "./attention-service.js";
import { KnowledgePageService } from "./knowledge-page-service.js";
import { KnowledgePageDeletionService } from "./knowledge-page-deletion-service.js";
import { findKnowledgeToReview } from "./knowledge-review-hint.js";
import { findUnreportedKnowledge } from "./unreported-knowledge.js";
import { KnowledgeSearchService } from "./knowledge-search-service.js";
import { FileHistoryService } from "./file-history-service.js";
import { findFinalizeRequestContradiction } from "./finalize-request-checks.js";
import { KnowledgeService, type KnowledgeFeedbackResult } from "./knowledge-service.js";
import { AgentReadAuditService } from "./agent-read-audit-service.js";
import type {
  AgentReadAuditPage,
  AgentReadRecordType,
  AgentReadReferences,
  AgentReadStats,
  ListAgentReadsOptions,
  RecordAgentReadInput,
  SummarizeAgentReadsOptions,
} from "./agent-read-audit-service.js";
import { ProjectDeletionService } from "./project-deletion-service.js";
import { SessionDeletionService } from "./session-deletion-service.js";
import {
  combineRedactionSummaries,
  redactCallerName,
  redactFields,
  redactNewText,
  redactNewValue,
  redactText,
  redactUpdatedText,
  redactUpdatedValue,
  redactValue,
  type UnpairedTags,
} from "./secret-redaction.js";
import { storedShape } from "./stored-json-shapes.js";
import {
  hiddenBlocks,
  leavesTagsAsText,
  privateSelectionRejected,
  selectedBlocks,
  selectedUnder,
  type SelectedByField,
} from "./session-text-writes.js";
import { hideSessionCopies } from "./database-redaction.js";
import type { EvidenceRow, KnowledgeRow } from "./session-record-codecs.js";
import {
  normalizeWorkSummarySections,
  normalizeWorkSummaryDecisions,
  changedFileIdentity,
  normalizeChangedFileChanges,
  changedFilePathsFromChanges,
  normalizeChangedFilePath,
  normalizeChangedFiles,
  excludeBaselineChangedFiles,
  excludeBaselineChangedFileChanges,
  toSession,
  toEvidence,
  resolveStartedAtWithSource,
  earliestObservedStart,
  type ObservedStart,
  type StartedAtSource,
  toKnowledge,
  getVerificationFollowUp,
  getChangedFilesFollowUp,
  knowledgeColumns,
  getChangedFileChangesFollowUp,
  getWorkSummaryFollowUp,
  isCommitSha,
  sameVerification,
} from "./session-record-codecs.js";
import { gitScope, readGitHeadWithGit, type GitObservedChanges } from "./git-change-observation.js";
import { observedGit, resolveCommit, toCommitOid, type GitRejection, type ObservedGit } from "./git-facts.js";
import {
  applyObservedChangedFileChanges,
  observedChangedFileChangesNote,
  planChangedFileObservation,
  type ChangedFileObservationPlan,
} from "./changed-file-observation.js";
import { replaceSessionDecisions, type SessionDecisionDraft } from "./session-decision-service.js";
import { findTransientNextSteps } from "./transient-next-steps.js";
import { findVerificationGapsHint } from "./verification-gaps-hint.js";
import { NEXT_RECEIPT_REVISION_SQL } from "./session-receipt.js";
import { privateTagWarningsOf, unclosedPrivateTags } from "./private-tag-warnings.js";
import type { BaselineFingerprint, BaselineFingerprintPlan } from "./baseline-fingerprint.js";
import {
  baselineFingerprintNote,
  baselineOutcomeNote,
  BASELINE_FINGERPRINT_FIELD,
  readBaselineFingerprint,
  resolveBaselineReattribution,
  type BaselineReattribution,
  sanitizeBaselineFingerprint,
} from "./baseline-reattribution.js";
import { readSegmentBase, SEGMENT_BASE_FIELD, segmentBaseNote, type SegmentBase } from "./segment-base.js";
import { readConnectionDatabaseId } from "./data-revision-cache.js";
import { locate, type CheckoutLocation } from "./checkout-location.js";
import { readStartSource, START_SOURCE_FIELD, startSourceNote } from "./start-source.js";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson, perTrackedProject, PROJECT_NAME_SQL, SESSION_BY_KEY } from "./query/single-candidate.js";

export type { ContextFocus } from "./context-recall-service.js";

export type FinalizeSessionContext = {
  agentClient?: string;
  connectionId?: string;
  previousSaveAt?: string;
  observedStartedAt?: ObservedStart;
  /** The segment start a first-written start record claims, so a later start record cannot inherit it. */
  segmentBase?: SegmentBase;
  observedChangedFileChanges?: GitObservedChanges;
  /** Captured by the caller outside the write lock: the start state for a start record, the current state for a completion. */
  baselineFingerprint?: BaselineFingerprint;
};

export type TrackedScopeInput = { projectRoot?: string; projectId?: string };

type AgentSessionListInput = {
  q?: string;
  from?: string;
  to?: string;
  voided?: SessionVoidedFilter;
  commitSha?: string;
} & TrackedScopeInput;

type HandoffImportPlan = {
  project: ProjectRecord;
  /** ω: the folder the plan reads and the import writes from, carried here so no step takes it from the project. */
  root: string;
  discovery: HandoffDiscoveryResult;
  candidates: HandoffImportCandidate[];
  items: HandoffImportPreviewItem[];
  preview: HandoffImportPreview;
};

/** The Git facts a finalize stores: the values, where they were observed (`checkout`), or why nothing is stored. */
type GitFacts = {
  /** Only an observation has one: `main` or `linked:<name>`. A claim is stored without. */
  checkout?: string;
  commitSha?: ObservedGit["commitSha"];
  branch?: string;
  omitted?: "backfill" | "multiple_worktrees" | "unreadable";
};

/**
 * confirmed(q) ⟺ kind(ω) = linked ∨ (kind(ω) = main ∧ census(G) = sole). A request in a linked worktree names it: the
 * folder is that worktree. The registered root of a repository with other checkouts does not say which of them the
 * Agent works in, so what its HEAD shows is not taken for the Agent's; and a census that could not be read is not
 * "there is none".
 */
function isConfirmedLocation(location: CheckoutLocation): boolean {
  return location.kind === "linked" || (location.kind === "main" && location.census === "sole");
}

/** local(ω) = sha256(database, real(D(ω)), real(ω)): the same checkout of the same database, and no other. */
function localIdentityOf(db: DatabaseSync, location: CheckoutLocation): string {
  return createHash("sha256")
    .update(`${readConnectionDatabaseId(db)}\n${location.gitDir ?? ""}\n${location.root}`)
    .digest("hex");
}

function handoffImportIdempotencyKey(projectId: string, sourcePath: string): string {
  const digest = createHash("sha256").update(`${projectId}\n${sourcePath}`).digest("hex");
  return `handoff-import:v1:${digest}`;
}

function normalizeHandoffSelectionPath(projectRoot: string, value: string): string {
  const absolutePath = safeProjectPath(projectRoot, value);
  if (!absolutePath) {
    throw new Error(`Handoff path must remain inside the tracked project root: ${value}`);
  }
  const normalized = relative(projectRoot, absolutePath).replaceAll("\\", "/");
  if (!normalized || normalized === ".") {
    throw new Error(`Handoff path must identify a file inside the tracked project root: ${value}`);
  }
  return normalized;
}

// A loose Git file sits in the project folder, so anything but a small regular file is ignored instead of read.
const MAX_GIT_METADATA_FILE_BYTES = 4_096;

function readGitMetadataFile(path: string): string | undefined {
  const file = readRegularFileUtf8(path, MAX_GIT_METADATA_FILE_BYTES);
  return file.kind === "read" ? file.text.trim() : undefined;
}

function toHandoffPreviewItem(
  candidate: HandoffImportCandidate,
  existingSession?: WorkSessionRecord,
): HandoffImportPreviewItem {
  if (existingSession) {
    return {
      sourcePath: candidate.sourcePath,
      title: candidate.title,
      summaryPreview: candidate.summary ? truncateText(candidate.summary, 360) : undefined,
      recordedDate: candidate.recordedDate,
      decision: "already_imported",
      reason: "already_imported",
      detail: "This handoff already has an idempotent imported Session.",
      verificationStatus: candidate.verification?.status,
      changedFiles: candidate.changedFiles,
      changedFilesStatus: candidate.changedFilesStatus,
      existingSessionId: existingSession.id,
    };
  }

  return {
    sourcePath: candidate.sourcePath,
    title: candidate.title,
    summaryPreview: candidate.summary ? truncateText(candidate.summary, 360) : undefined,
    recordedDate: candidate.recordedDate,
    decision: candidate.decision,
    reason: candidate.reason,
    detail: candidate.detail,
    verificationStatus: candidate.verification?.status,
    changedFiles: candidate.changedFiles,
    changedFilesStatus: candidate.changedFilesStatus,
  };
}

function changedFileChangesFollowUpEntry(session: WorkSessionRecord) {
  const followUp = getChangedFileChangesFollowUp(session);
  return followUp ? { changedFileChangesFollowUp: followUp } : {};
}

function countHandoffPreviewItems(items: HandoffImportPreviewItem[]): HandoffImportPreview["totals"] {
  return {
    discovered: items.length,
    eligible: items.filter((item) => item.decision === "eligible").length,
    excluded: items.filter((item) => item.decision === "excluded").length,
    alreadyImported: items.filter((item) => item.decision === "already_imported").length,
    errors: items.filter((item) => item.decision === "error").length,
  };
}

export interface WorkIntelligenceStoreOptions {
  insightProvider?: InsightProvider;
  backup?: BackupRetentionOptions;
  /**
   * `read-only` opens an already initialized database without write access. `existing` opens one for writing but,
   * like `read-only`, never migrates it: the background worker imports through it while the API owns the schema.
   */
  mode?: "initialize" | "read-only" | "existing";
  expectedSchemaVersion?: number;
  /** So a file swapped away after verification is reported instead of silently replaced by a new empty database. */
  requireExistingDatabase?: boolean;
  /** How long a pending migration waits for another process's write lock before failing with `DATABASE_BUSY`. */
  migrationLockTimeoutMs?: number;
  /** Asked under the write lock before an upgrade changes anything (`DatabaseInitializationOptions.upgradeFence`). */
  upgradeFence?: () => UpgradeFenceVerdict;
}

const REPORT_HOTSPOT_LIMIT = 5;
const REPORT_HOTSPOT_MIN_SESSIONS = 2;

type UndatedSessionListQuery = Omit<SessionListQuery, "from" | "to"> & { from?: undefined; to?: undefined };
type InvalidCursorResult = { outcome: "invalid_cursor"; reason: string };

/** A Sessions list's calendar dates resolved into the range its reader takes: an open range, either end optional. */
function sessionListOptions<Q extends SessionListQuery>(
  query: Q,
): (Omit<Q, "from" | "to" | "timeZone"> & SessionListOptions) | CalendarRangeIssue {
  const { from, to, timeZone, ...options } = query;
  if (from === undefined && to === undefined) return options;
  const range = resolveCalendarRange({ from, to }, readingZone(timeZone), CALENDAR_RANGE_RULES.open);
  return isCalendarRangeIssue(range) ? range : { ...options, completedIn: range };
}

export class WorkIntelligenceStore {
  private readonly db: DatabaseSync;
  private readonly schemaWriteGate: SchemaWriteGate;
  private readonly backupOptions: BackupWriteOptions;
  private readonly projects: ProjectRepository;
  private readonly sessions: SessionRepository;
  private readonly sessionRecords: SessionRecordService;
  private readonly sessionAgentReads: SessionAgentReadService;
  private readonly diagrams: DiagramService;
  private readonly sessionDecisions: SessionDecisionService;
  private readonly outstandingItems: OutstandingItemService;
  private readonly outstandingCleanup: OutstandingCleanupService;
  private readonly knowledgePages: KnowledgePageService;
  private readonly knowledgePageDeletion: KnowledgePageDeletionService;
  private readonly attention: AttentionService;
  private readonly knowledge: KnowledgeRepository;
  private readonly knowledgeService: KnowledgeService;
  private readonly knowledgeSearch: KnowledgeSearchService;
  private readonly graphBuilder: GraphBuilder;
  private readonly handoffImportService = new HandoffImportService();
  private readonly projectDataTransfer: ProjectDataTransferService;
  private readonly reportReader: ReportReadService;
  private readonly reportSynthesis: ReportSynthesisService;
  private readonly metadataBackfillService: MetadataBackfillService;
  private readonly contextRecallService: ContextRecallService;
  private readonly searchIndex: SearchRepository;
  private readonly hotspots: HotspotRepository;
  private readonly fileHistory: FileHistoryService;
  private readonly timelines: TimelineRepository;
  private readonly activity: ActivityRepository;
  private readonly projectDeletionService: ProjectDeletionService;
  private readonly sessionDeletionService: SessionDeletionService;
  private readonly agentReadAudit: AgentReadAuditService;
  private readonly projectLocationService: ProjectLocationService;
  private readonly knowledgeCandidates: KnowledgeCandidateService;
  private readonly agentReviews: AgentReviewService;
  private readonly policyGate: ProjectPolicyGate;
  public readonly insightProvider: InsightProvider;

  public constructor(
    public readonly databasePath: string,
    options: WorkIntelligenceStoreOptions = {},
  ) {
    // First, before the path is checked or anything is created: a refused Node.js leaves the disk as it was.
    assertNodeSqliteSupported();
    this.insightProvider = options.insightProvider ?? new NoopInsightProvider();
    const backup = options.backup ?? {};
    const readOnly = options.mode === "read-only";
    const existingOnly = readOnly || options.mode === "existing";
    if (
      existingOnly &&
      (!Number.isSafeInteger(options.expectedSchemaVersion) || (options.expectedSchemaVersion ?? 0) < 1)
    ) {
      throw new Error("A read-only or existing-database WorkIntelligenceStore requires an expected schema version.");
    }
    // Opening a missing file for writing would create an empty database the schema check then rejects.
    if (existingOnly && (databasePath === ":memory:" || (!readOnly && !existsSync(databasePath)))) {
      throw new Error("A read-only or existing-database WorkIntelligenceStore requires an existing database file.");
    }
    if (options.requireExistingDatabase && !existingOnly && databasePath !== ":memory:" && !existsSync(databasePath)) {
      throw new DatabaseInitializationError(
        "DATABASE_FILE_MISSING",
        "找不到先前確認的資料庫檔案；Work Intelligence 不會建立新的資料庫。",
      );
    }
    const initialization = {
      ...(options.migrationLockTimeoutMs !== undefined ? { lockTimeoutMs: options.migrationLockTimeoutMs } : {}),
      ...(options.upgradeFence ? { upgradeFence: options.upgradeFence } : {}),
    };
    // A missing file is built aside and published whole; then it is opened below like any existing file.
    if (!existingOnly && databasePath !== ":memory:") {
      createDatabaseFile(databasePath, initialization, backup.directory);
    }

    // A read-only store waits and caches as a writable one does; a read-only open gets only what it names.
    this.db = openDatabaseConnection(
      databasePath,
      readOnly
        ? { readOnly, busyTimeoutMs: DEFAULT_BUSY_TIMEOUT_MS, cacheSizeKib: DEFAULT_CACHE_SIZE_KIB }
        : { backupDirectory: backup.directory },
    );
    try {
      if (existingOnly) {
        assertDatabaseSchemaVersion(this.db, options.expectedSchemaVersion!);
      } else {
        initializeWorkIntelligenceDatabase(this.db, databasePath, backup, initialization);
      }
      if (!readOnly) tightenDatabaseFiles(databasePath);
    } catch (error) {
      this.db.close();
      throw error;
    }
    // Every write transaction checks, under the write lock, that no newer process migrated the file.
    const expectedSchemaVersion = options.expectedSchemaVersion ?? LATEST_SCHEMA_VERSION;
    this.schemaWriteGate = new SchemaWriteGate(this.db, expectedSchemaVersion);
    this.backupOptions = { ...backup, expectedSchemaVersion };
    if (!readOnly) setImmediateTransactionGate(this.db, () => this.schemaWriteGate.assertCompatible());
    // Before any statement runs: SQLite refuses to define a function while a statement is active.
    registerListSearchFunctions(this.db);
    this.projectDataTransfer = new ProjectDataTransferService(this.db, databasePath, this.backupOptions);
    this.projects = new ProjectRepository(this.db);
    this.projectLocationService = new ProjectLocationService(this.db, this.projects);
    this.sessions = new SessionRepository(this.db, toSession, createPageInfo);
    this.diagrams = new DiagramService(this.db, {
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      touchSession: (sessionId, at) => this.sessionRecords.touchSession(sessionId, at, { content: false }),
    });
    this.outstandingItems = new OutstandingItemService(this.db, {
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
    });
    this.outstandingCleanup = new OutstandingCleanupService(this.db, {
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
    });
    this.sessionRecords = new SessionRecordService(this.db, {
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      getSessionById: (sessionId) => this.getSessionById(sessionId),
      getProjectById: (projectId) => this.getProjectById(projectId),
      withKnowledgeTrustMany: (knowledge) => this.knowledgeService.withKnowledgeTrustMany(knowledge),
      applyKnowledgeFeedback: (projectId, sessionId, completedAt, input) =>
        this.applyKnowledgeFeedback(projectId, sessionId, completedAt, input),
      listDiagrams: (sessionId) => this.diagrams.listForSession(sessionId),
      syncOutstandingItems: (sessionId, projectId, nextSteps, source, actorSessionId, updatedAt, asSent) =>
        this.outstandingItems.syncForSessionInTransaction(
          sessionId,
          projectId,
          nextSteps,
          source,
          actorSessionId,
          updatedAt,
          asSent,
        ),
    });
    this.sessionAgentReads = new SessionAgentReadService(this.db, {
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      withKnowledgeTrustMany: (knowledge) => this.knowledgeService.withKnowledgeTrustMany(knowledge),
      listDiagrams: (sessionId) => this.diagrams.listForSession(sessionId),
      getSessionLinks: (sessionId) => this.sessionRecords.getSessionLinks(sessionId),
      agentSessionDetail: (sessionId) => {
        const detail = this.getSessionDetail(sessionId);
        return detail ? toAgentSessionDetail(detail) : undefined;
      },
    });
    this.reportReader = new ReportReadService(this.db, this);
    this.knowledge = new KnowledgeRepository(this.db, toKnowledge, createPageInfo, {
      listTrackedProjects: () => this.projects.listTracked(),
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
    });
    this.knowledgeService = new KnowledgeService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      getProjectById: (projectId) => this.getProjectById(projectId),
      searchKnowledge: (query) => this.knowledge.search(query),
      searchKnowledgeByCursor: (query) => this.knowledge.searchByCursor(query),
    });
    this.sessionDecisions = new SessionDecisionService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
    });
    this.knowledgePages = new KnowledgePageService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
    });
    this.graphBuilder = new GraphBuilder(this.db, {
      listTrackedProjects: () => this.projects.listTracked(),
      getProjectById: (projectId) => this.getProjectById(projectId),
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
    });
    this.reportSynthesis = new ReportSynthesisService(
      this.db,
      {
        getProjectById: (projectId) => this.getProjectById(projectId),
        checkProjectById: (projectId) => this.checkProjectById(projectId),
        getReport: (options) => this.getReport(options),
        listReportIds: (options) => this.sessions.listReportIds(options),
        walkReportSources: (requestId, ids, options, request) =>
          this.sessions.walkReportSources(requestId, ids, options, request),
        countReportSources: (ids, options) => this.sessions.countReportSources(ids, options),
      },
      new ReportSynthesisRequestRepository(this.db),
    );
    this.metadataBackfillService = new MetadataBackfillService(
      this.db,
      {
        checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
        checkProjectById: (projectId) => this.checkProjectById(projectId),
        getProjectById: (projectId) => this.getProjectById(projectId),
        updateSessionMetadata: (input) => this.updateSessionMetadata(input),
        toSession: (row) => toSession(row),
      },
      new MetadataBackfillRepository(this.db),
    );
    this.searchIndex = new SearchRepository(this.db);
    this.knowledgeSearch = new KnowledgeSearchService({
      searchKnowledgeByCursor: (query) => this.knowledgeService.searchKnowledgeByCursor(query),
      searchKnowledgeCompactByCursor: (query) => this.knowledge.searchCompactByCursor(query),
      countKnowledge: (query) => this.knowledge.count(query),
      rankKnowledge: (options) => this.searchIndex.rankKnowledge(options),
      getKnowledgeWithTrustMany: (knowledgeIds) => this.trackedKnowledgeWithTrust(knowledgeIds),
    });
    this.agentReadAudit = new AgentReadAuditService(this.db);
    this.hotspots = new HotspotRepository(this.db);
    this.fileHistory = new FileHistoryService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      syncIndex: () => this.searchIndex.syncIndexForRead(),
    });
    this.timelines = new TimelineRepository(this.db);
    this.activity = new ActivityRepository(this.db);
    this.projectDeletionService = new ProjectDeletionService(
      this.db,
      this.databasePath,
      this.backupOptions,
      this.searchIndex,
    );
    this.sessionDeletionService = new SessionDeletionService(
      this.db,
      this.databasePath,
      this.backupOptions,
      this.searchIndex,
    );
    this.knowledgePageDeletion = new KnowledgePageDeletionService(this.db, (projectId) =>
      this.checkProjectById(projectId),
    );
    this.knowledgeCandidates = new KnowledgeCandidateService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      recordKnowledge: (input) => this.recordKnowledge(input),
    });
    this.agentReviews = new AgentReviewService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      recordKnowledge: (input) => this.recordKnowledge(input),
      updateKnowledge: (input, actor) => this.updateKnowledge(input, actor),
      pagesCitingSessions: (projectId, sessionIds) => this.knowledgePages.pagesCitingSessions(projectId, sessionIds),
      pendingPages: (projectId) => this.knowledgePages.pendingForProject(projectId),
      withKnowledgeTrustMany: (items) => this.knowledgeService.withKnowledgeTrustMany(items),
      knowledgeInDoubt: (projectId) => this.knowledgeService.inDoubt(projectId),
      laterSessionsOf: (items, limit) => this.knowledgeService.laterSessionsOf(items, limit),
      withdrawConfirmation: (projectId, knowledgeId, confirmedSince) =>
        this.knowledgeService.withdrawConfirmation(projectId, knowledgeId, confirmedSince),
    });
    this.policyGate = new ProjectPolicyGate(this);
    this.attention = new AttentionService(this.db, {
      checkProjectById: (id) => this.checkProjectById(id),
      refreshRequests: (kind) => {
        if (kind === "synthesis") this.reportSynthesis.recoverStaleReportSynthesisRequests();
        else this.metadataBackfillService.recoverStaleRequests();
      },
      knowledgeInDoubt: (projectId) => this.knowledgeService.inDoubt(projectId),
      knowledgeInDoubtOf: (projectId, id) => this.knowledgeService.inDoubtOf(projectId, id),
      pages: (projectId) => this.knowledgePages.attentionPages(projectId),
    });
    this.contextRecallService = new ContextRecallService(this.db, this.searchIndex, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      listTrackedProjects: () => this.projects.listTracked(),
      listSessions: (sessionOptions) => this.listSessions(sessionOptions),
      getSessionById: (sessionId) => this.getSessionById(sessionId),
      getProjectById: (projectId) => this.getProjectById(projectId),
      appliedKnowledgeIdsBySessions: (sessionIds) => this.knowledgeService.appliedKnowledgeIdsBySessions(sessionIds),
      getKnowledgeWithTrustMany: (knowledgeIds) => {
        if (knowledgeIds.length === 0) return new Map();
        const rows = this.db
          .prepare(
            `SELECT ${knowledgeColumns("k")}, NULL AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`,
          )
          .all(idListJson(knowledgeIds)) as unknown as KnowledgeRow[];
        const trusted = this.knowledgeService.withKnowledgeTrustMany(rows.map(toKnowledge));
        return new Map(trusted.map((knowledge) => [knowledge.id, knowledge]));
      },
      searchKnowledge: (query) => this.searchKnowledge(query),
      listOpenReportSynthesisRequests: (projectId, limit) =>
        this.reportSynthesis.listOpenReportSynthesisRequests(projectId, limit),
      listOpenMetadataBackfillRequests: (projectId, limit) =>
        this.metadataBackfillService.listOpenMetadataBackfillRequests(projectId, limit),
      previewMetadataBackfill: (previewOptions) => this.previewMetadataBackfill(previewOptions),
      countMetadataBackfillFollowUps: (countOptions) => this.countMetadataBackfillFollowUps(countOptions),
      openKnowledgeCandidateRequests: (projectId) => this.knowledgeCandidates.openRequests(projectId),
      knowledgeCandidateBacklog: (projectId) => this.knowledgeCandidates.contextBacklog(projectId),
      countPendingAgentDecisions: (projectId) => this.sessionDecisions.countPending(projectId),
      listOutstandingItems: (input) => this.outstandingItems.list(input),
      listOutstandingCleanupRequests: (input) => this.outstandingCleanup.listRequests(input),
      pendingOutstandingItemsForSessions: (sessionIds) => this.outstandingItems.pendingForSessions(sessionIds),
      hasPendingOutstandingItems: (projectId, excluded) => this.outstandingItems.hasPending(projectId, excluded),
      relatedPendingOutstandingItems: (input) => this.outstandingItems.relatedPending(input),
      projectConventions: (projectId) => this.knowledgeService.listConventionPointers(projectId),
      knowledgePageDigests: (projectId) => this.knowledgePages.digestsForProject(projectId),
      knowledgePagesForContext: (projectId) => {
        const result = this.knowledgePages.listPages(projectId ? { projectId } : {});
        return result.outcome === "knowledge_pages" ? result.items.filter((page) => page.version > 0) : [];
      },
      pendingKnowledgePages: (projectId) => this.knowledgePages.pendingForProject(projectId),
      hotspotHints: (projectId, paths) => {
        this.searchIndex.syncIndexForRead();
        return this.hotspots.hints(projectId, paths);
      },
      withSharedReads: (read) => this.knowledgePages.withSharedReads(read),
    });
  }

  private checkProjectRoot(projectRoot: string): PolicyDecision {
    return checkTrackedProjectByRoot(this.policyGate, projectRoot);
  }

  private checkProjectById(projectId: string): PolicyDecision {
    return checkTrackedProjectById(this.policyGate, this, projectId);
  }

  public getChangeToken(): { databaseId: string; dataRevision: number; auditRevision: number } {
    const row = this.db
      .prepare(
        `SELECT database_id AS databaseId, data_revision AS dataRevision, audit_revision AS auditRevision
         FROM change_revisions WHERE singleton = 1`,
      )
      .get() as { databaseId?: string; dataRevision?: number; auditRevision?: number } | undefined;
    if (!row?.databaseId) {
      throw new Error("The database change revision row is missing.");
    }
    return {
      databaseId: row.databaseId,
      dataRevision: Number(row.dataRevision ?? 0),
      auditRevision: Number(row.auditRevision ?? 0),
    };
  }

  public withCompatibleSchema<T>(schemaVersion: number, operation: () => T): T {
    try {
      return runImmediateSqlTransaction(this.db, () => {
        // The registered gate already checked this process's own version right after BEGIN IMMEDIATE.
        if (schemaVersion !== this.schemaWriteGate.expectedVersion)
          this.schemaWriteGate.assertCompatible(schemaVersion);
        return operation();
      });
    } catch (error) {
      if (!isDatabaseSchemaChangedError(error)) throw error;
      throw Object.assign(new Error("資料庫 schema 已更新，請重新連線 Work Intelligence MCP。"), {
        code: "MCP_RESTART_REQUIRED",
      });
    }
  }

  public close(): void {
    this.db.close();
  }

  private backupUnavailable(): DatabaseBackupUnavailable | null {
    return this.databasePath === ":memory:"
      ? { outcome: "backup_unavailable", reason: "An in-memory database cannot be backed up." }
      : null;
  }

  public createBackup(): DatabaseBackupCreated | DatabaseBackupUnavailable {
    return this.backupUnavailable() ?? backupDatabase(this.db, this.databasePath, this.backupOptions);
  }

  public get backupDirectory(): string | undefined {
    if (this.databasePath === ":memory:") return undefined;
    return this.backupOptions.directory ?? defaultBackupDirectory(this.databasePath);
  }

  public listBackups(): DatabaseBackupList | DatabaseBackupUnavailable {
    const unavailable = this.backupUnavailable();
    if (unavailable) {
      return unavailable;
    }
    return databaseBackupList(this.databasePath, this.backupOptions);
  }

  public deleteBackup(fileName: string): DatabaseBackupDeleteResult {
    return this.backupUnavailable() ?? deleteDatabaseBackup(this.databasePath, fileName, this.backupOptions);
  }

  public exportTo(target: string, options: ExportOptions = {}): { bytes: number } {
    if (this.backupUnavailable()) {
      throw new Error("An in-memory database cannot be exported.");
    }
    return exportDatabase(this.db, target, options);
  }

  public exportProjectData(scope: ProjectDataExportScope): ProjectDataExport {
    return this.projectDataTransfer.export(scope);
  }

  public writeProjectDataExport(scope: ProjectDataExportScope, target: string, maxBytes?: number): { bytes: number } {
    return this.projectDataTransfer.writeExport(scope, target, maxBytes);
  }

  public previewProjectDataImport(
    input: ProjectDataImportInput | ValidatedProjectDataImport,
  ): ProjectDataImportPreview {
    return this.projectDataTransfer.preview(ValidatedProjectDataImport.from(input));
  }

  public importProjectData(input: ProjectDataImportInput | ValidatedProjectDataImport): ProjectDataImportResult {
    const result = this.projectDataTransfer.import(ValidatedProjectDataImport.from(input));
    runAfterImmediateTransaction(this.db, () => {
      try {
        this.searchIndex.syncIndex();
      } catch {
        // The next read re-indexes.
      }
    });
    return result;
  }

  public syncSearchIndex(): void {
    this.searchIndex.syncIndex();
  }

  public backupIfDue(now = new Date()): DatabaseBackupCreated | null {
    if (this.backupUnavailable() || !isBackupDue(this.databasePath, this.backupOptions.directory, now)) {
      return null;
    }
    return backupDatabase(this.db, this.databasePath, { ...this.backupOptions, kind: "automatic", now });
  }

  public pruneWorkSummaryUpdateHistory(now = new Date()): number {
    return this.sessionRecords.pruneWorkSummaryUpdateHistory(now);
  }

  public getProjectByRootPath(rootPath: string): ProjectRecord | undefined {
    return this.projects.getByRootPath(rootPath);
  }

  public getProjectById(projectId: string): ProjectRecord | undefined {
    return this.projects.getById(projectId);
  }

  public listProjects(): ProjectRecord[] {
    return this.projects.list();
  }

  public matchingProjects(projectRoot: string): MatchingProject[] {
    return this.projects.matching(projectRoot);
  }

  public countProjects(): number {
    return this.projects.count();
  }

  public addProject(name: string, rootPath: string): ProjectRecord {
    return this.projects.add(name, rootPath);
  }

  public updateProject(projectId: string, update: ProjectUpdate): ProjectRecord | undefined {
    return this.projects.update(projectId, update);
  }

  public updateProjectLocation(projectId: string, rootPath: string, confirmedTrackedScope = false): ProjectRecord {
    return this.projectLocationService.updateLocation(projectId, rootPath, confirmedTrackedScope);
  }

  public recordAgentRead(input: RecordAgentReadInput): void {
    this.agentReadAudit.record(input);
  }

  public listAgentReads(options: ListAgentReadsOptions = {}): AgentReadAuditPage {
    return this.agentReadAudit.listRecent(options);
  }

  public summarizeAgentReads(options: SummarizeAgentReadsOptions = {}): AgentReadStats {
    return this.agentReadAudit.summarize(options);
  }

  public getAgentReadsForRecord(type: AgentReadRecordType, recordId: string, limit?: number): AgentReadReferences {
    return this.agentReadAudit.forRecord(type, recordId, limit);
  }

  public deleteProject(projectId: string, confirmationName: string): DeleteProjectResult {
    return this.projectDeletionService.deleteProject(projectId, confirmationName);
  }

  public deleteSession(sessionId: string): DeleteSessionResult {
    return this.sessionDeletionService.deleteSession(sessionId);
  }

  public listProjectDeletionAudits(): ProjectDeletionAuditRecord[] {
    return this.projectDeletionService.listProjectDeletionAudits();
  }

  public previewMetadataBackfill(
    options: {
      projectRoot?: string;
      limit?: number;
    } = {},
  ): MetadataBackfillPreviewResult {
    return this.metadataBackfillService.previewMetadataBackfill(options);
  }

  /** The Sessions with gaps, newest completion first, each page cut by `budget` when given; `nextCursor` continues it. */
  public previewMetadataBackfillByCursor(
    options: MetadataBackfillPreviewCursorQuery = {},
  ): MetadataBackfillPreviewCursorResult {
    return this.metadataBackfillService.previewMetadataBackfillByCursor(options);
  }

  public countMetadataBackfillFollowUps(
    options: { projectRoot?: string } = {},
  ): ReturnType<MetadataBackfillService["countMetadataBackfillFollowUps"]> {
    return this.metadataBackfillService.countMetadataBackfillFollowUps(options);
  }

  public createMetadataBackfillRequest(input: CreateMetadataBackfillRequestInput): CreateMetadataBackfillRequestResult {
    return this.metadataBackfillService.createMetadataBackfillRequest(input);
  }

  public listMetadataBackfillRequests(
    options: MetadataBackfillRequestQuery = {},
  ): MetadataBackfillRequestListQueryResult {
    return this.metadataBackfillService.listMetadataBackfillRequests(options);
  }

  /** The requests newest first, each page cut by `budget` when given; `completeness.nextCursor` continues it. */
  public listMetadataBackfillRequestsByCursor(
    options: MetadataBackfillRequestCursorQuery = {},
  ): MetadataBackfillRequestCursorResult {
    return this.metadataBackfillService.listMetadataBackfillRequestsByCursor(options);
  }

  public cancelMetadataBackfillRequest(requestId: string): CancelMetadataBackfillRequestResult {
    return this.metadataBackfillService.cancelMetadataBackfillRequest(requestId);
  }

  public getMetadataBackfillContext(
    options: MetadataBackfillRequestContextQuery,
  ): MetadataBackfillRequestContextQueryResult {
    return this.metadataBackfillService.getMetadataBackfillContext(options);
  }

  public applyMetadataBackfill(input: MetadataBackfillApplyInput): MetadataBackfillBatchResult {
    return this.metadataBackfillService.applyMetadataBackfill(input);
  }

  private buildHandoffImportPlan(options: HandoffImportOptions): HandoffImportPlan | SkippedResult {
    const decision = this.checkProjectRoot(options.projectRoot);
    if (!decision.allowed || !decision.project) {
      return {
        outcome: "skipped",
        projectRoot: decision.canonicalRoot,
        projectStatus: decision.projectStatus,
        reason: decision.reason ?? "Project recording is not enabled.",
      };
    }

    const project = decision.project;
    const root = locate(decision).root;
    const discovery = this.handoffImportService.discover(root, {
      handoffDirectory: options.handoffDirectory,
      excludePaths: options.excludePaths,
      maxFiles: options.maxFiles,
    });
    // The lookup comes before the date decision: a handoff imported before its date stopped reading (an upgrade
    // given a reading for it) stays "already imported" rather than skipped.
    const items = discovery.candidates.map((candidate) => {
      const existing =
        candidate.decision === "eligible" || candidate.reason === "invalid_date"
          ? this.getSessionByIdempotencyKey(handoffImportIdempotencyKey(project.id, candidate.sourcePath), project.id)
          : undefined;
      return toHandoffPreviewItem(candidate, existing);
    });
    const preview: HandoffImportPreview = {
      outcome: "preview",
      project,
      projectStatus: "tracked",
      handoffDirectory: discovery.handoffDirectory,
      directoryFound: discovery.directoryFound,
      truncated: discovery.truncated,
      items,
      totals: countHandoffPreviewItems(items),
    };
    return { project, root, discovery, candidates: discovery.candidates, items, preview };
  }

  public previewHandoffImport(options: HandoffImportOptions): HandoffImportPreviewResult {
    const plan = this.buildHandoffImportPlan(options);
    return "preview" in plan ? plan.preview : plan;
  }

  public importHandoffs(input: HandoffImportApplyInput): HandoffImportBatchResult {
    const plan = this.buildHandoffImportPlan(input);
    if (!("preview" in plan)) {
      return plan;
    }

    const candidateByPath = new Map(
      plan.candidates.map((candidate) => [changedFileIdentity(candidate.sourcePath), candidate]),
    );
    const itemByPath = new Map(plan.items.map((item) => [changedFileIdentity(item.sourcePath), item]));
    const selectedPaths = new Set<string>();
    const failures: HandoffImportFailure[] = [];
    for (const sourcePath of input.sourcePaths) {
      try {
        const normalized = normalizeHandoffSelectionPath(plan.root, sourcePath);
        selectedPaths.add(changedFileIdentity(normalized));
      } catch (error) {
        failures.push({
          sourcePath,
          reason: "invalid_path",
          detail: error instanceof Error ? error.message : "The selected handoff path is invalid.",
        });
      }
    }

    const imported: WorkSessionRecord[] = [];
    const skipped: HandoffImportPreviewItem[] = [];
    for (const selectedPath of selectedPaths) {
      const candidate = candidateByPath.get(selectedPath);
      const item = itemByPath.get(selectedPath);
      if (!candidate || !item) {
        failures.push({
          sourcePath: selectedPath,
          reason: "source_not_found",
          detail: "The selected handoff was not found in the preview result.",
        });
        continue;
      }
      if (item.decision !== "eligible") {
        skipped.push(item);
        continue;
      }

      try {
        const result = this.finalizeSession({
          projectRoot: plan.root,
          idempotencyKey: handoffImportIdempotencyKey(plan.project.id, candidate.sourcePath),
          externalSessionId: `handoff:${candidate.sourcePath}`.slice(0, 300),
          title: candidate.title,
          summary: candidate.summary,
          handoffPath: candidate.sourcePath,
          handoffContent: candidate.content,
          completedAt: candidate.completedAt,
          changedFiles: candidate.changedFiles.length > 0 ? candidate.changedFiles : undefined,
          changedFilesProvenance:
            candidate.changedFiles.length > 0
              ? candidate.changedFiles.map((path) => ({
                  path,
                  sources: ["handoff" as const],
                  references: [candidate.sourcePath],
                }))
              : undefined,
          verification: candidate.verification,
          events: [
            {
              type: "closing",
              summary: `Historical handoff imported from ${candidate.sourcePath}.`,
              details: { source: "handoff-import", sourcePath: candidate.sourcePath },
            },
          ],
        });
        if (result.outcome !== "finalized") {
          failures.push({
            sourcePath: candidate.sourcePath,
            reason: "import_failed",
            detail: result.reason,
          });
        } else if (result.duplicate) {
          skipped.push({
            ...item,
            decision: "already_imported",
            reason: "already_imported",
            existingSessionId: result.session.id,
            detail: "This handoff was imported by another retry while the batch was running.",
          });
        } else {
          imported.push(result.session);
        }
      } catch (error) {
        failures.push({
          sourcePath: candidate.sourcePath,
          reason: "import_failed",
          detail: error instanceof Error ? error.message : "The handoff could not be imported.",
        });
      }
    }

    return {
      outcome: "imported",
      project: plan.project,
      selectedCount: input.sourcePaths.length,
      imported,
      skipped,
      failures,
    };
  }

  public getReportPresentation(summaryId: string): ReportPresentation {
    return new ReportPresentationService(this.db, (id) => this.reportSynthesis.getReportSummaryById(id)).get(summaryId);
  }

  public listReportPresentationHistory(input: {
    summaryId: string;
    cursor?: string;
    limit?: number;
  }): ReportPresentationHistoryResult {
    return new ReportPresentationService(this.db, (id) => this.reportSynthesis.getReportSummaryById(id)).history(input);
  }

  public exportReportPresentation(input: {
    summaryId: string;
    revision: number;
    locale: "zh-TW" | "en-US";
  }): ReportPresentationExport {
    return new ReportPresentationService(this.db, (id) => this.reportSynthesis.getReportSummaryById(id)).export(input);
  }

  public updateReportPresentation(input: {
    summaryId: string;
    expectedRevision: number;
    state: ReportPresentationState;
  }): ReportPresentation {
    return new ReportPresentationService(this.db, (id) => this.reportSynthesis.getReportSummaryById(id)).update(input);
  }

  public getRelatedWork(sessionId: string): RelatedWorkResult {
    return new RelatedWorkService(this.db).get(sessionId);
  }

  public updateAttentionPreference(input: UpdateAttentionPreference): AttentionPreferenceResult {
    return this.attention.updatePreference(input);
  }

  public getAttention(query: AttentionQuery = {}): AttentionResult {
    return this.attention.list(query);
  }

  public getDashboardSummary(): DashboardSummary {
    const trackedProjects = this.db
      .prepare("SELECT COUNT(*) AS count FROM projects WHERE status = 'tracked'")
      .get() as { count: number };
    const activeProjects = trackedProjects;
    const liveSessions = perTrackedProject("idx_sessions_project_voided_completed", "s");
    const finalizedSessions = this.db
      .prepare(`SELECT COUNT(*) AS count FROM ${liveSessions} WHERE s.voided_at IS NULL`)
      .get() as { count: number };
    const recordedEvents = this.db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM ${liveSessions} CROSS JOIN ${throughIndex("idx_events_session_occurred", "e")} ON e.session_id = s.id
         WHERE s.voided_at IS NULL`,
      )
      .get() as { count: number };

    return {
      trackedProjects: trackedProjects.count,
      activeProjects: activeProjects.count,
      finalizedSessions: finalizedSessions.count,
      recordedEvents: recordedEvents.count,
      recentSessions: this.listSessions({ limit: 6, trackedOnly: true }),
    };
  }

  public getReport(options: ReportReadOptions): ReportQueryResult {
    const { report, range } = this.reportReader.readReport(options);
    if (report.outcome !== "report") {
      return report;
    }
    this.searchIndex.syncIndexForRead();
    return this.withHotspotRisks(report, range);
  }

  /**
   * `report` with the period's hotspots among its risks, read from the search index as it is: the caller syncs it first
   * (`getReport`, `getReportSources`). The sync opens an immediate transaction of its own, which cannot be opened inside
   * a read transaction, so a read transaction cannot sync. Hotspots are therefore as fresh as the sync before the read:
   * a write that lands after it and before the snapshot begins is in the rows, and in the hotspots at the next read.
   */
  private withHotspotRisks(report: WorkReport, range: HotspotOptions["range"]): WorkReport {
    const hotspotRisks = this.hotspots
      .hotspots({
        projectId: report.project?.id,
        range,
        limit: REPORT_HOTSPOT_LIMIT,
        groupBy: "file",
      })
      .filter((hotspot) => hotspot.sessionCount >= REPORT_HOTSPOT_MIN_SESSIONS)
      .map((hotspot): ReportInsight => ({
        kind: "hotspot",
        label: `熱點：${hotspot.path}`,
        detail:
          `本期 ${hotspot.sessionCount} 筆 Session 修改` +
          (hotspot.failedCount > 0 ? `，其中 ${hotspot.failedCount} 筆驗證失敗` : "") +
          (hotspot.notRunCount > 0 ? `，${hotspot.notRunCount} 筆未執行驗證` : "") +
          "。",
        sourceSessionIds: hotspot.recentSessions.map((session) => session.id),
      }));
    return hotspotRisks.length > 0 ? { ...report, risks: [...report.risks, ...hotspotRisks] } : report;
  }

  /**
   * The Agent's report read: one page of the period's source Sessions with their evidence, newest completion first
   * (keyset on `(completed_at, walk_seq)`, the `sessions.list` order the report lists them in), each page the longest
   * prefix of sources that fits `budget`. The first page (no cursor) also carries the period's report; a cursor page
   * reads only its own sources, so its cost does not grow with its depth.
   */
  public getReportSources(
    options: ReportReadOptions & {
      cursor?: string;
      limit?: number;
      budget?: AnswerBudget<ReportSource, ReportPageFrame>;
    },
  ): ReportSourcesQueryResult {
    // One answer is one snapshot: the scope, the period's report, the page and every name read in one read transaction.
    // The search index is brought up to date first: the sync opens an immediate transaction of its own, which cannot be
    // opened inside a read transaction (the first page's report reads the index's hotspots). A write that lands between
    // the sync and the snapshot is in the rows; its hotspot shows at the next read.
    if (options.cursor === undefined) this.searchIndex.syncIndexForRead();
    return runReadTransaction(this.db, () => this.readReportSources(options));
  }

  private readReportSources(
    options: ReportReadOptions & {
      cursor?: string;
      limit?: number;
      budget?: AnswerBudget<ReportSource, ReportPageFrame>;
    },
  ): ReportSourcesQueryResult {
    const scope = this.reportReader.reportScope(options);
    if ("outcome" in scope) return scope;
    let report: WorkReport | undefined;
    if (options.cursor === undefined) {
      const period = this.reportReader.readReport(options);
      if (period.report.outcome !== "report") return period.report;
      report = this.withHotspotRisks(period.report, period.range);
    }
    const filter = { evidenceKind: options.evidenceKind, evidenceQuery: options.evidenceQuery };
    // Each Session's sources are read once, whether a weight or the page reads them first.
    const sources = new Map<string, ReportSource>();
    const sourcesOf = (sessions: readonly WorkSessionRecord[]): ReportSource[] => {
      const missing = sessions.filter((session) => !sources.has(session.id));
      for (const source of reportSources(this.db, missing, filter)) sources.set(source.session.id, source);
      return sessions.map((session) => sources.get(session.id)!);
    };
    const { budget } = options;
    const page = this.sessions.listByCursor(
      { completedIn: scope.range, projectId: scope.project?.id, trackedOnly: true, inProgress: "exclude" },
      {
        cursor: options.cursor,
        limit: options.limit,
        ...(budget
          ? {
              budget: {
                capacity: budget.capacity,
                frame: () => budget.frame(report ? { report } : {}),
                // A Session's own size is a lower bound of its source's: its evidence is read for the page only. A source's
                // preview holds no project name, so this weight does not ask for it (listByCursor reads the page's names in
                // one statement before `exact`).
                weigh: (session: Omit<WorkSessionRecord, "projectName">) => budget.weigh({ session, evidence: [] }),
                exact: (sessions: readonly WorkSessionRecord[]) =>
                  sourcesOf(sessions).map((source) => budget.weigh(source)),
              },
            }
          : {}),
      },
    );
    if (page.outcome !== "sessions") return page;
    return {
      outcome: "report_sources" as const,
      ...(report ? { report } : {}),
      sources: sourcesOf(page.items),
      completeness: page.completeness,
    };
  }

  public exportReport(options: {
    period: ReportPeriod;
    date?: string;
    from?: string;
    to?: string;
    projectId?: string;
    timeZone?: string;
    format: ReportExportFormat;
    evidencePage?: number;
    evidencePageSize?: number;
    evidenceKind?: ReportEvidenceKind;
    evidenceQuery?: string;
  }): ReportExportResult {
    return this.reportReader.exportReport(options);
  }

  public createReportSynthesisRequest(input: CreateReportSynthesisRequestInput): CreateReportSynthesisRequestResult {
    return this.reportSynthesis.createReportSynthesisRequest(input);
  }

  public listReportSynthesisRequests(options: ReportSynthesisRequestQuery = {}): ReportSynthesisRequestListQueryResult {
    return this.reportSynthesis.listReportSynthesisRequests(options);
  }

  /** The requests newest first, each page cut by `budget` when given; `completeness.nextCursor` continues it. */
  public listReportSynthesisRequestsByCursor(
    options: ReportSynthesisRequestCursorQuery = {},
  ): ReportSynthesisRequestCursorResult {
    return this.reportSynthesis.listReportSynthesisRequestsByCursor(options);
  }

  public getReportSynthesisRequest(requestId: string): ReportSynthesisRequestLookupResult {
    return this.reportSynthesis.getReportSynthesisRequest(requestId);
  }

  public retryReportSynthesisRequest(
    requestId: string,
    options: { timeZone?: string } = {},
  ): RetryReportSynthesisRequestResult {
    return this.reportSynthesis.retryReportSynthesisRequest(requestId, options);
  }

  public cancelReportSynthesisRequest(requestId: string): CancelReportSynthesisRequestResult {
    return this.reportSynthesis.cancelReportSynthesisRequest(requestId);
  }

  public getReportSynthesisContext(options: ReportSynthesisContextQuery): ReportSynthesisContextQueryResult {
    return this.reportSynthesis.getReportSynthesisContext(options);
  }

  public saveReportSummary(input: SaveReportSummaryInput): SaveReportSummaryResult {
    return this.reportSynthesis.saveReportSummary(input);
  }

  public listReportSummaries(options: ReportSummaryQuery = {}): ReportSummaryQueryResult {
    return this.reportSynthesis.listReportSummaries(options);
  }

  public getReportSynthesisState(query: ReportSynthesisStateQuery): ReportSynthesisStateQueryResult {
    return this.reportSynthesis.getReportSynthesisState(query);
  }

  public deleteReportSummary(summaryId: string): DeleteReportSummaryResult {
    return this.reportSynthesis.deleteReportSummary(summaryId);
  }

  /** @internal test-only */
  public get databaseHandle(): DatabaseSync {
    return this.db;
  }

  public listSessions(options: SessionListOptions = {}): WorkSessionRecord[] {
    // The rows and the names of the list are one snapshot (see `listSessionsForAgent`).
    return runReadTransaction(this.db, () => this.sessions.list(options));
  }

  /** A list without dates has no range to refuse. */
  public listSessionsPage(query?: UndatedSessionListQuery): SessionListResult;
  public listSessionsPage(query: SessionListQuery): SessionListResult | CalendarRangeIssue;
  public listSessionsPage(query: SessionListQuery = {}): SessionListResult | CalendarRangeIssue {
    const options = sessionListOptions(query);
    // The total, the rows and the names of the page are one snapshot (see `listSessionsForAgent`).
    return isCalendarRangeIssue(options) ? options : runReadTransaction(this.db, () => this.sessions.listPage(options));
  }

  /** The same rows and order as `listSessionsPage` by cursor: `completeness.nextCursor` continues it, and there is no total. */
  public listSessionsByCursor(
    query?: Omit<UndatedSessionListQuery, "page" | "pageSize" | "limit">,
    request?: { cursor?: string; limit?: number },
  ): SessionCursorListResult | InvalidCursorResult;
  public listSessionsByCursor(
    query: Omit<SessionListQuery, "page" | "pageSize" | "limit">,
    request?: { cursor?: string; limit?: number },
  ): SessionCursorListResult | InvalidCursorResult | CalendarRangeIssue;
  public listSessionsByCursor(
    query: Omit<SessionListQuery, "page" | "pageSize" | "limit"> = {},
    request: { cursor?: string; limit?: number } = {},
  ): SessionCursorListResult | InvalidCursorResult | CalendarRangeIssue {
    const options = sessionListOptions(query);
    // The rows and the names of the page are one snapshot (see `listSessionsForAgent`).
    return isCalendarRangeIssue(options)
      ? options
      : runReadTransaction(this.db, () => this.sessions.listByCursor(options, request));
  }

  /** Session IDs for an exhaustive walk (creation order, which no write changes); `completeness.nextCursor` continues it. */
  public walkSessionIds(options: SessionWalkOptions = {}, request: { cursor?: string; limit?: number } = {}) {
    return walkSessionIds(this.db, this.sessions.filterFor(options), options, request);
  }

  public listSessionAgentClients(): string[] {
    return this.sessions.listAgentClients();
  }

  public pendingOutstandingItemsForSessions(sessionIds: readonly string[]): OutstandingItem[] {
    return this.outstandingItems.pendingForSessions(sessionIds);
  }

  /** Every caller in the product passes the project; omitting it (tests, diagnostics) matches the key across projects. */
  public getSessionByIdempotencyKey(idempotencyKey: string, projectId?: string): WorkSessionRecord | undefined {
    return this.sessions.getByIdempotencyKey(idempotencyKey, projectId);
  }

  public getSessionById(sessionId: string): WorkSessionRecord | undefined {
    return this.sessions.getById(sessionId);
  }

  public updateSessionVerification(
    sessionId: string,
    verification: VerificationSummary,
    source: VerificationUpdateSource = "agent",
  ): UpdateSessionVerificationResult {
    return this.sessionRecords.updateSessionVerification(sessionId, verification, source);
  }

  private applyKnowledgeFeedback(
    projectId: string,
    sessionId: string,
    completedAt: string,
    input: Pick<FinalizeSessionInput, "appliedKnowledgeIds" | "contradictedKnowledgeIds">,
  ): KnowledgeFeedbackResult {
    return this.knowledgeService.applyKnowledgeFeedback(projectId, sessionId, completedAt, input);
  }

  public requestKnowledgeCandidates(projectRoot: string): RequestKnowledgeCandidatesResult {
    return this.knowledgeCandidates.request(projectRoot);
  }

  public cancelKnowledgeCandidateRequest(requestId: string): CancelKnowledgeCandidateRequestResult {
    return this.knowledgeCandidates.cancel(requestId);
  }

  public getKnowledgeCandidateContext(input: {
    requestId?: string;
    projectRoot?: string;
  }): KnowledgeCandidateContextResult {
    return this.knowledgeCandidates.context(input);
  }

  public submitKnowledgeCandidates(input: {
    requestId: string;
    candidates: KnowledgeCandidateInput[];
  }): SubmitKnowledgeCandidatesResult {
    return this.knowledgeCandidates.submit(input);
  }

  public listKnowledgeCandidates(input: KnowledgeCandidateListInput = {}): KnowledgeCandidateListResult {
    return this.knowledgeCandidates.list(input);
  }

  public listAgentReviewRequests(input: AgentReviewRequestQuery = {}): AgentReviewRequestListResult {
    return this.agentReviews.listRequests(input);
  }

  public listAgentReviewPending(): AgentReviewPendingListResult {
    return this.agentReviews.listPending();
  }

  public createAgentReviewRequest(input: CreateAgentReviewRequestInput): CreateAgentReviewRequestResult {
    return this.agentReviews.create(input);
  }

  public requestAgentReview(input: RequestAgentReviewInput): RequestAgentReviewResult {
    return this.agentReviews.requestForRoot(input);
  }

  public getAgentReviewContext(input: AgentReviewContextQuery): AgentReviewContextResult {
    return this.agentReviews.context(input);
  }

  public submitAgentReviewVerdicts(input: SubmitAgentReviewVerdictsInput): SubmitAgentReviewVerdictsResult {
    return this.agentReviews.submit(input);
  }

  public cancelAgentReviewRequest(requestId: string): CancelAgentReviewRequestResult {
    return this.agentReviews.cancel(requestId);
  }

  public listAgentReviewedKnowledge(input: AgentReviewedKnowledgeQuery = {}): AgentReviewedKnowledgeListResult {
    return this.agentReviews.listReviewedKnowledge(input);
  }

  public overturnAgentReview(input: OverturnAgentReviewInput): OverturnAgentReviewResult {
    return this.agentReviews.overturn(input);
  }

  public decideKnowledgeCandidate(input: DecideKnowledgeCandidateInput): DecideKnowledgeCandidateResult {
    return this.knowledgeCandidates.decide(input);
  }

  public linkSessions(input: LinkSessionsInput, source: VerificationUpdateSource = "agent"): LinkSessionsResult {
    return this.sessionRecords.linkSessions(input, source);
  }

  private linkProblem(sessionId: string, relatedSessionId: string): string | undefined {
    return this.sessionRecords.linkProblem(sessionId, relatedSessionId);
  }

  private writeSessionLink(
    sessionId: string,
    relatedSessionId: string,
    relation: SessionLinkRelation,
    source: VerificationUpdateSource,
    createdAt: string,
  ): void {
    this.sessionRecords.writeSessionLink(sessionId, relatedSessionId, relation, source, createdAt);
  }

  public listSessionLinks(input: { sessionId: string; cursor?: string; limit?: number }): SessionLinkPageResult {
    return this.sessionRecords.listSessionLinks(input);
  }

  private hasConfirmedChangedFilesForSession(sessionId: string): boolean {
    return this.sessionRecords.hasConfirmedChangedFilesForSession(sessionId);
  }

  public updateSessionMetadata(input: UpdateSessionMetadataInput): UpdateSessionMetadataResult {
    return this.sessionRecords.updateSessionMetadata(input);
  }

  public updateSessionSummary(input: UpdateSessionSummaryInput): UpdateSessionSummaryResult {
    return this.sessionRecords.updateSessionSummary(input);
  }

  public updateSessionTitle(input: UpdateSessionTitleInput): UpdateSessionTitleResult {
    return this.sessionRecords.updateSessionTitle(input);
  }

  /** One save of a Session's text from an editor: every part given is stored, or none is. */
  public saveSessionEdits(
    input: SaveSessionEditsInput,
    source: Exclude<OutstandingItemEventSource, "migration"> = "web",
  ): SaveSessionEditsResult {
    return this.sessionRecords.saveSessionEdits(input, source);
  }

  public updateSessionWorkSummary(
    input: UpdateSessionWorkSummaryInput,
    source: Exclude<OutstandingItemEventSource, "migration"> = "web",
  ): UpdateSessionWorkSummaryResult {
    return this.sessionRecords.updateSessionWorkSummary(input, source);
  }

  public getSessionDetail(sessionId: string): SessionDetail | undefined {
    return this.sessionRecords.getSessionDetail(sessionId);
  }

  public listSessionDecisions(input: ListSessionDecisionsInput = {}): SessionDecisionListQueryResult {
    return this.sessionDecisions.list(input);
  }

  public reviewSessionDecision(input: ReviewSessionDecisionInput): ReviewSessionDecisionResult {
    return this.sessionDecisions.review(input);
  }

  public listOutstandingCleanupRequests(
    input: OutstandingCleanupRequestQuery = {},
  ): OutstandingCleanupRequestListResult {
    return this.outstandingCleanup.listRequests(input);
  }

  /** The requests newest first, each page cut by `budget` when given; `completeness.nextCursor` continues it. */
  public listOutstandingCleanupRequestsForAgent(
    input: OutstandingCleanupRequestCursorQuery = {},
  ): OutstandingCleanupRequestCursorResult {
    return this.outstandingCleanup.listRequestsByCursor(input);
  }

  public getOutstandingCleanupContext(input: OutstandingCleanupContextQuery): OutstandingCleanupContextResult {
    return this.outstandingCleanup.context(input);
  }

  public listOutstandingCleanupProposals(input: OutstandingCleanupProposalQuery): OutstandingCleanupProposalListResult {
    return this.outstandingCleanup.listProposals(input);
  }

  public createOutstandingCleanupRequest(
    input: CreateOutstandingCleanupRequestInput,
  ): CreateOutstandingCleanupRequestResult {
    return this.outstandingCleanup.create(input);
  }

  public requestOutstandingCleanup(input: {
    projectRoot: string;
    idempotencyKey?: string;
  }): RequestOutstandingCleanupResult {
    return this.outstandingCleanup.requestForRoot(input);
  }

  public submitOutstandingCleanupProposals(
    input: SubmitOutstandingCleanupProposalsInput,
  ): SubmitOutstandingCleanupProposalsResult {
    return this.outstandingCleanup.submit(input);
  }

  public cancelOutstandingCleanupRequest(requestId: string): CancelOutstandingCleanupRequestResult {
    return this.outstandingCleanup.cancel(requestId);
  }

  public listOutstandingItems(input: ListOutstandingItemsInput = {}): OutstandingItemListQueryResult {
    return this.outstandingItems.list(input);
  }

  /** Item IDs in walk order for a select-all; `completeness.nextCursor` continues it. */
  public listOutstandingItemIds(input: ListOutstandingItemIdsInput = {}): OutstandingItemIdsResult {
    return this.outstandingItems.walk(input, "ids");
  }

  /** The items in walk order, each page cut by `budget` when given; `completeness.nextCursor` continues it. */
  public walkOutstandingItems(input: ListOutstandingItemWalkInput = {}): OutstandingItemWalkResult {
    return this.outstandingItems.walk(input, "items");
  }

  public batchUpdateOutstandingItemStatus(
    input: BatchUpdateOutstandingItemStatusInput,
  ): BatchUpdateOutstandingItemStatusResult {
    return this.outstandingItems.batchUpdateStatus(input);
  }

  public resolveOutstandingItems(input: ResolveOutstandingItemsInput): ResolveOutstandingItemsResult {
    return this.outstandingItems.resolveForSession(input);
  }

  public updateOutstandingItemStatus(
    itemId: string,
    status: OutstandingItemStatus,
    source: Exclude<OutstandingItemEventSource, "migration"> = "web",
  ): UpdateOutstandingItemStatusResult {
    return this.outstandingItems.updateStatus(itemId, status, source);
  }

  public listKnowledgePages(query: KnowledgePageListQuery = {}): KnowledgePageListResult {
    return this.knowledgePages.listPages(query);
  }

  public requestKnowledgePageUpdate(input: RequestKnowledgePageUpdateInput): RequestKnowledgePageUpdateResult {
    return this.knowledgePages.requestUpdate(input);
  }

  public getKnowledgePageContext(query: KnowledgePageContextQuery): KnowledgePageContextResult {
    return this.knowledgePages.getContext(query);
  }

  public saveKnowledgePage(input: SaveKnowledgePageInput): SaveKnowledgePageResult {
    return this.knowledgePages.savePage(input);
  }

  public markKnowledgePageChecked(input: MarkKnowledgePageCheckedInput): MarkKnowledgePageCheckedResult {
    return this.knowledgePages.markChecked(input);
  }

  public updateKnowledgePage(input: UpdateKnowledgePageInput): UpdateKnowledgePageResult {
    return this.knowledgePages.updatePage(input);
  }

  public listKnowledgePageVersions(
    pageId: string,
    options?: { cursor?: string; limit?: number },
  ): KnowledgePageVersionListResult {
    return this.knowledgePages.listVersions(pageId, options);
  }

  public countKnowledgePageVersions(pageId: string): KnowledgePageVersionCountResult {
    return this.knowledgePages.countVersions(pageId);
  }

  public getKnowledgePageVersion(input: { pageId: string; versionId: string }): KnowledgePageVersionResult {
    return this.knowledgePages.getVersion(input);
  }

  public deleteKnowledgePage(pageId: string, expected: { versionCount?: number } = {}): DeleteKnowledgePageResult {
    return this.knowledgePageDeletion.deletePage(pageId, expected);
  }

  public setSessionVoid(input: SetSessionVoidInput): SetSessionVoidResult {
    return this.sessionRecords.setSessionVoid(input);
  }

  public setEvidenceVoid(input: SetEvidenceVoidInput): SetEvidenceVoidResult {
    return this.sessionRecords.setEvidenceVoid(input);
  }

  public recordKnowledge(input: RecordKnowledgeInput): RecordKnowledgeResult {
    return this.knowledgeService.recordKnowledge(input);
  }

  public updateKnowledge(
    input: UpdateKnowledgeInput,
    actor: KnowledgeConventionActor = "agent",
  ): UpdateKnowledgeResult {
    return this.knowledgeService.updateKnowledge(input, actor);
  }

  public setKnowledgeConvention(input: {
    projectRoot: string;
    knowledgeId: string;
    confirmed: boolean;
  }): SetKnowledgeConventionResult {
    return this.knowledgeService.setKnowledgeConvention(input);
  }

  public getKnowledgeHistory(input: KnowledgeHistoryQuery): KnowledgeHistoryResult {
    return this.knowledgeService.getKnowledgeHistory(input);
  }

  public searchKnowledge(options: KnowledgeQuery = {}): KnowledgeQueryResult | KnowledgeSkippedResult {
    return this.knowledgeService.searchKnowledge(options);
  }

  /** The Agent's Knowledge list by cursor; with `budget`, each page is the longest prefix that fits the answer. */
  public searchKnowledgeForAgent(options: KnowledgeCursorQuery = {}): AgentKnowledgeQueryAnswer {
    return this.knowledgeSearch.search(options);
  }

  public searchKnowledgeCompactForAgent(
    options: KnowledgeCursorQuery<CompactKnowledgeItem> = {},
  ): AgentKnowledgeQueryAnswer<CompactKnowledgeItem> {
    return this.knowledgeSearch.searchCompact(options);
  }

  private trackedKnowledgeWithTrust(knowledgeIds: string[]): Map<string, KnowledgeRecord> {
    if (knowledgeIds.length === 0) return new Map();
    const rows = this.db
      .prepare(
        `SELECT ${knowledgeColumns("k")}, p.name AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = k.project_id
         WHERE p.status = 'tracked'`,
      )
      .all(idListJson(knowledgeIds)) as unknown as KnowledgeRow[];
    const trusted = this.knowledgeService.withKnowledgeTrustMany(rows.map(toKnowledge));
    return new Map(trusted.map((knowledge) => [knowledge.id, knowledge]));
  }

  public getGraph(options: GraphQuery = {}): GraphQueryResult {
    return this.graphBuilder.build(options);
  }

  public attachDiagram(input: AttachDiagramInput): AttachDiagramResult {
    return this.diagrams.attach(input);
  }

  public setDiagramVoid(input: SetDiagramVoidInput): SetDiagramVoidResult {
    return this.diagrams.setVoid(input);
  }

  public getGraphPath(query: GraphPathQuery): GraphPathResult {
    return this.graphBuilder.findPath(query);
  }

  /**
   * Knowledge whose source is one of `sessionIds`, by Session ID, whenever it was created; Sessions with none are left
   * out. One seek per ID on the `session_id` prefix of `idx_knowledge_session_updated`, so the cost follows the IDs
   * and their Knowledge, not a date range.
   */
  public countKnowledgeBySession(sessionIds: readonly string[]): Record<string, number> {
    if (sessionIds.length === 0) return {};
    const rows = this.db
      .prepare(
        `SELECT k.session_id, COUNT(*) AS created FROM knowledge k
         WHERE k.session_id IN (SELECT value FROM json_each(?)) GROUP BY k.session_id`,
      )
      .all(JSON.stringify(sessionIds)) as Array<{ session_id: string; created: number }>;
    return Object.fromEntries(rows.map((row) => [row.session_id, row.created]));
  }

  public getTimeline(query: TimelineQuery = {}): TimelineResult {
    // One project read: the scoped project from its policy check, otherwise the tracked set.
    let projects: ProjectRecord[];
    if (query.projectRoot || query.projectId) {
      const decision = query.projectRoot
        ? this.checkProjectRoot(query.projectRoot)
        : this.checkProjectById(query.projectId!);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project recording is not enabled.",
        };
      }
      projects = [decision.project];
    } else {
      projects = this.projects.listTracked();
    }
    // A continued page has no clock: it reads the range its first page resolved, which the caller sends back.
    const range = resolveCalendarRange(
      query,
      readingZone(query.timeZone),
      CALENDAR_RANGE_RULES.timeline,
      query.cursor ? undefined : Date.now(),
    );
    if (isCalendarRangeIssue(range)) return range;
    const rows = this.timelines.timeline({
      projectIds: projects.map((project) => project.id),
      scope: query.projectRoot || query.projectId ? (projects[0]?.id ?? "") : "",
      range,
      cursor: query.cursor,
      limit: query.limit,
    });
    if ("outcome" in rows) return { outcome: "invalid_cursor", reason: rows.reason };
    return {
      outcome: "timeline",
      from: range.from,
      to: range.to,
      timeZone: range.timeZone,
      projects: projects.map((project) => ({ id: project.id, name: project.name })),
      ...rows,
    };
  }

  public getActivity(query: ActivityQuery): ActivityResult {
    // One project read: the scoped project from its policy check, otherwise the tracked set.
    let projects: ProjectRecord[];
    if (query.projectRoot || query.projectId) {
      const decision = query.projectRoot
        ? this.checkProjectRoot(query.projectRoot)
        : this.checkProjectById(query.projectId!);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project recording is not enabled.",
        };
      }
      projects = [decision.project];
    } else {
      projects = this.projects.listTracked();
    }
    const range = resolveCalendarRange(query, readingZone(query.timeZone), CALENDAR_RANGE_RULES.activity);
    if (isCalendarRangeIssue(range)) return range;
    const days = this.activity.dailySessions({ projectIds: projects.map((project) => project.id), range });
    return { outcome: "activity", from: range.from, to: range.to, timeZone: range.timeZone, days };
  }

  public getHotspots(query: HotspotQuery = {}): HotspotResult {
    let projectId: string | undefined;
    if (query.projectRoot || query.projectId) {
      const decision = query.projectRoot
        ? this.checkProjectRoot(query.projectRoot)
        : this.checkProjectById(query.projectId!);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project recording is not enabled.",
        };
      }
      projectId = decision.project.id;
    }
    const range = resolveCalendarRange(query, readingZone(query.timeZone), CALENDAR_RANGE_RULES.open);
    if (isCalendarRangeIssue(range)) return range;
    this.searchIndex.syncIndexForRead();
    const groupBy = query.groupBy ?? "file";
    return {
      outcome: "hotspots",
      groupBy,
      ...(range.from ? { from: range.from } : {}),
      ...(range.to ? { to: range.to } : {}),
      timeZone: range.timeZone,
      items: this.hotspots.hotspots({
        projectId,
        range,
        limit: Math.min(Math.max(query.limit ?? 20, 1), 100),
        groupBy,
      }),
    };
  }

  public getFileHistory(query: FileHistoryQuery): FileHistoryQueryResult | SkippedResult {
    return this.fileHistory.get(query);
  }

  public attachEvidence(input: AttachEvidenceInput): AttachEvidenceResult {
    const row = this.db
      .prepare(
        `SELECT ${sessionColumns("s")}, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
         WHERE s.id = ?`,
      )
      .get(input.sessionId) as SessionRow | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }

    const decision = this.checkProjectById(row.project_id);
    if (!decision?.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId: input.sessionId,
        projectStatus: decision?.projectStatus ?? "unregistered",
        reason: decision?.reason ?? "Project recording is not enabled.",
      };
    }

    const project = decision.project;
    const kindResult = redactText(input.kind.trim());
    const referenceResult = redactText(input.reference.trim());
    const summaryResult = input.summary?.trim() ? redactText(input.summary.trim()) : undefined;
    const redactions = combineRedactionSummaries(
      kindResult.redactions,
      referenceResult.redactions,
      summaryResult?.redactions ?? { total: 0, byKind: {} },
    );
    const kind = kindResult.value;
    const reference = referenceResult.value;
    return runImmediateSqlTransaction(this.db, () => {
      const existing = this.db
        .prepare("SELECT * FROM evidence WHERE session_id = ? AND kind = ? AND reference = ?")
        .get(input.sessionId, kind, reference) as EvidenceRow | undefined;
      if (existing) {
        return { outcome: "evidence_attached", duplicate: true, evidence: toEvidence(existing), redactions };
      }

      const evidence: EvidenceRecord = {
        id: randomUUID(),
        sessionId: input.sessionId,
        projectId: project.id,
        kind,
        reference,
        summary: summaryResult?.value || undefined,
        capturedAt: nowIso(),
      };
      this.db
        .prepare(
          `INSERT INTO evidence (id, session_id, project_id, kind, reference, summary, captured_at, state_changed_at)
           VALUES (@id, @sessionId, @projectId, @kind, @reference, @summary, @capturedAt, @capturedAt)`,
        )
        .run({
          id: evidence.id,
          sessionId: evidence.sessionId,
          projectId: evidence.projectId,
          kind: evidence.kind,
          reference: evidence.reference,
          summary: evidence.summary ?? null,
          capturedAt: evidence.capturedAt,
        });
      this.sessionRecords.touchSession(evidence.sessionId, evidence.capturedAt, { content: false });
      this.db
        .prepare("UPDATE sessions SET redaction_count = redaction_count + ? WHERE id = ?")
        .run(redactions.total, evidence.sessionId);
      this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(evidence.capturedAt, project.id);

      return { outcome: "evidence_attached", duplicate: false, evidence, redactions };
    });
  }

  /** Cheap and synchronous; the caller runs Git outside any write lock. */
  public prepareChangedFileObservation(
    input: FinalizeSessionInput,
    context: { baseCommit?: string } = {},
  ): ChangedFileObservationPlan | undefined {
    if (input.completedAt) return undefined;
    const decision = this.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) return undefined;
    const location = locate(decision);
    // Git is asked only in a checkout the request is confirmed to name, and only its own git dir is believed.
    const scope = isConfirmedLocation(location) ? gitScope(location) : undefined;
    if (!scope) return undefined;
    const existing = this.db
      .prepare(
        `SELECT s.id, s.checkout, COALESCE(json_extract(s.verification_json, '$.status'), '') AS status FROM ${SESSION_BY_KEY}
         WHERE s.idempotency_key = ? AND s.project_id = ?`,
      )
      .get(input.idempotencyKey, decision.project.id) as
      { id: string; checkout: string | null; status: string } | undefined;
    if (existing && existing.status !== "in_progress") return undefined;
    // The start's base is lent only to the checkout it was taken in, on this machine and this database.
    const lent = existing && this.lendsSegmentBase(existing.id, existing.checkout, location);
    const baseCommit = (lent ? readSegmentBase(this.db, existing.id)?.headCommit : undefined) ?? context.baseCommit;
    return planChangedFileObservation(scope, input, baseCommit);
  }

  /**
   * lend(s, q) ⟺ confirmed(q) ∧ stored(s) ≠ NULL ∧ stored(s) = kind(ω) ∧ segmentBase(s).local = local(ω): the start's
   * HEAD is a base for this request only when it was observed in the checkout the request names, which no record of an
   * older version, of an import, of another checkout, of an unconfirmed start or of another database can say.
   */
  private lendsSegmentBase(sessionId: string, stored: string | null, location: CheckoutLocation): boolean {
    if (!isConfirmedLocation(location) || stored === null || stored !== location.label) return false;
    const local = readSegmentBase(this.db, sessionId)?.local;
    return local !== undefined && local === localIdentityOf(this.db, location);
  }

  /** Cheap and synchronous; the caller reads Git and files outside any write lock. */
  public prepareBaselineFingerprint(input: FinalizeSessionInput): BaselineFingerprintPlan | undefined {
    if (input.completedAt || !input.baselineChangedFiles?.length) return undefined;
    const decision = this.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) return undefined;
    const location = locate(decision);
    const scope = isConfirmedLocation(location) ? gitScope(location) : undefined;
    if (!scope) return undefined;
    const rootPath = scope.root;
    const startRecord = input.verification?.status === "in_progress";
    if (!startRecord && !input.baselineReEditedFiles?.length) return undefined;
    const existing = this.db
      .prepare(
        `SELECT s.id, json_extract(s.verification_json, '$.status') AS status FROM ${SESSION_BY_KEY}
         WHERE s.idempotency_key = ? AND s.project_id = ?`,
      )
      .get(input.idempotencyKey, decision.project.id) as { id: string; status: string | null } | undefined;
    if (existing && existing.status !== "in_progress") return undefined;
    const stored = existing ? readBaselineFingerprint(this.db, existing.id) : undefined;
    if (startRecord ? stored : !stored) return undefined;

    const pathResolver = createProjectPathResolver(rootPath);
    const normalize = (values: string[] | undefined): string[] =>
      (values ?? []).flatMap((value) => {
        try {
          return [normalizeChangedFilePath(rootPath, value, pathResolver)];
        } catch {
          return [];
        }
      });
    const baseline = normalize(input.baselineChangedFiles);
    const claimed = startRecord ? undefined : new Set(normalize(input.baselineReEditedFiles).map(changedFileIdentity));
    const storedIdentities = stored ? new Set(stored.paths.map((entry) => changedFileIdentity(entry.path))) : undefined;
    const paths = baseline.filter((path) => {
      const identity = changedFileIdentity(path);
      return (!claimed || claimed.has(identity)) && (!storedIdentities || storedIdentities.has(identity));
    });
    return paths.length > 0 ? { scope, paths } : undefined;
  }

  public observeHeadCommit(projectRoot: string): string | undefined {
    const decision = this.checkProjectRoot(projectRoot);
    if (!decision.allowed || !decision.project) return undefined;
    const location = locate(decision);
    // A start no record can be made of (an unconfirmed checkout) is not a base for anything.
    return isConfirmedLocation(location) ? this.readGitMetadata(location)?.commitSha : undefined;
  }

  public finalizeSession(input: FinalizeSessionInput, context: FinalizeSessionContext = {}): FinalizeSessionResult {
    const decision = this.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return {
        outcome: "skipped",
        projectRoot: decision.canonicalRoot,
        projectStatus: decision.projectStatus,
        reason: decision.reason ?? "Project recording is not enabled.",
      };
    }

    const project = decision.project;
    // ω: every observation below reads the folder the request names, and where it stands in its repository.
    const location = locate(decision);
    const root = location.root;
    const pathResolver = createProjectPathResolver(root);
    const normalizedBaselineChangedFiles = normalizeChangedFiles(
      root,
      input.baselineChangedFiles,
      undefined,
      pathResolver,
    ).files;
    const baselineChangedFileIdentities = new Set(normalizedBaselineChangedFiles.map(changedFileIdentity));
    const claimedBaselineIdentities = new Set(
      (input.baselineReEditedFiles ?? []).flatMap((value) => {
        try {
          const identity = changedFileIdentity(normalizeChangedFilePath(root, value, pathResolver));
          return baselineChangedFileIdentities.has(identity) ? [identity] : [];
        } catch {
          return [];
        }
      }),
    );
    const rawChangedFileChanges = normalizeChangedFileChanges(root, input.changedFileChanges, pathResolver);
    // Rejects invalid paths before the write transaction; the stored list is built inside it.
    normalizeChangedFiles(
      root,
      [...(input.changedFiles ?? []), ...changedFilePathsFromChanges(rawChangedFileChanges)],
      input.changedFilesProvenance,
      pathResolver,
    );
    const startRecordInput = !input.completedAt && input.verification?.status === "in_progress";
    const completingInput = !input.completedAt && !startRecordInput;
    const normalizedDecisionInputs = normalizeWorkSummaryDecisions(input.workSummary?.decisions);
    const normalizedWorkSummary = normalizeWorkSummarySections(input.workSummary);
    // The text each field the call sends will hold is the text sent, so whether each selected range is one whole
    // block is read off the request alone; the revision it was made against is read inside the transaction.
    const selectionTexts = new Map<PrivateSelectionField, string>([
      ["title", input.title],
      ["summary", input.summary],
      ...(normalizedWorkSummary
        ? (Object.entries(normalizedWorkSummary) as Array<[keyof WorkSummarySections, string[]]>).map(
            ([key, items]) => [`workSummary.${key}`, listTextOf(items)] as [PrivateSelectionField, string],
          )
        : []),
      ...(input.verification?.summary !== undefined
        ? ([["verification.summary", input.verification.summary]] as Array<[PrivateSelectionField, string]>)
        : []),
      ...(input.verification?.gaps !== undefined
        ? ([["verification.gaps", listTextOf(input.verification.gaps)]] as Array<[PrivateSelectionField, string]>)
        : []),
    ]);
    const selection = selectedBlocks(input.privateSelection, selectionTexts);
    if ("reason" in selection) {
      return privateSelectionRejected("", input.idempotencyKey, selection.reason, "");
    }
    const verificationShape = storedShape("sessions", "verification_json");
    /**
     * The Session's own text as this call stores it. A record the call makes is new text: every field, and every list
     * as one text, is authorised whole. A start record the call completes in place is sent whole in place of what it
     * held: nothing is authorised but the blocks selected. Which of the two the call is, the transaction below reads.
     */
    const maskSessionText = (write: "new" | { selected: SelectedByField }) => {
      if (write === "new") {
        return {
          title: redactNewText(input.title),
          summary: redactNewText(input.summary),
          workSummary: redactNewValue(normalizedWorkSummary ?? {}),
          verification: input.verification ? redactNewValue(input.verification, verificationShape) : undefined,
          tags: undefined,
        };
      }
      const { selected } = write;
      const title = redactUpdatedText(input.title, selected.get("title"));
      const summary = redactUpdatedText(input.summary, selected.get("summary"));
      const workSummary = redactUpdatedValue(
        normalizedWorkSummary ?? {},
        undefined,
        selectedUnder(selected, "workSummary."),
      );
      const verification = input.verification
        ? redactUpdatedValue(input.verification, verificationShape, selectedUnder(selected, "verification."))
        : undefined;
      const tags: UnpairedTags[] = [
        { path: "title", unclosed: title.unclosed, stray: title.stray },
        { path: "summary", unclosed: summary.unclosed, stray: summary.stray },
        ...workSummary.tags.map((tag) => ({ ...tag, path: `workSummary.${tag.path}` })),
        ...(verification?.tags ?? []).map((tag) => ({ ...tag, path: `verification.${tag.path}` })),
      ];
      return { title, summary, workSummary, verification, tags };
    };
    let sanitizedTitle!: ReturnType<typeof maskSessionText>["title"];
    let sanitizedSummary!: ReturnType<typeof maskSessionText>["summary"];
    let sanitizedWorkSummary!: ReturnType<typeof maskSessionText>["workSummary"];
    let sanitizedVerification: ReturnType<typeof maskSessionText>["verification"];
    // Each event's summary and details are stored apart, so each is masked apart.
    const eventResults = (input.events ?? []).map((event) => redactFields(event));
    const sanitizedEvents = {
      value: eventResults.map((event) => event.value),
      redactions: combineRedactionSummaries(...eventResults.map((event) => event.redactions)),
    };
    const capturedHandoff = this.captureHandoff(root, input);
    const sanitizedHandoff = capturedHandoff ? redactText(capturedHandoff.content) : undefined;
    const agentClient = redactCallerName(context.agentClient);
    const agentModel = redactCallerName(input.agentModel);
    let redactions!: ReturnType<typeof combineRedactionSummaries>;
    let privateTagWarnings: ReturnType<typeof privateTagWarningsOf>;
    const useSessionText = (masked: ReturnType<typeof maskSessionText>) => {
      sanitizedTitle = masked.title;
      sanitizedSummary = masked.summary;
      sanitizedWorkSummary = masked.workSummary;
      sanitizedVerification = masked.verification;
      redactions = combineRedactionSummaries(
        masked.title.redactions,
        masked.summary.redactions,
        masked.workSummary.redactions,
        masked.verification?.redactions ?? { total: 0, byKind: {} },
        sanitizedEvents.redactions,
        sanitizedHandoff?.redactions ?? { total: 0, byKind: {} },
        capturedHandoff?.redactions ?? { total: 0, byKind: {} },
        agentClient?.redactions ?? { total: 0, byKind: {} },
        agentModel?.redactions ?? { total: 0, byKind: {} },
      );
      // The events, the handoff and the diagrams are new text in either case; the Session's own fields are new text or
      // fields sent whole.
      const made = {
        events: sanitizedEvents.value,
        handoffContent: sanitizedHandoff?.value,
        diagrams: input.diagrams ? redactValue(input.diagrams).value : undefined,
      };
      privateTagWarnings = masked.tags
        ? privateTagWarningsOf(
            [...masked.tags, ...unclosedPrivateTags(made)],
            masked.tags.some((tag) => tag.unclosed + tag.stray > 0) ? "update" : "new",
          )
        : privateTagWarningsOf(
            unclosedPrivateTags({
              title: masked.title.value,
              summary: masked.summary.value,
              workSummary: masked.workSummary.value,
              verification: masked.verification?.value,
              ...made,
            }),
          );
    };
    // The call is one of three operations: it makes a new record, it completes a start record in place, or it repeats
    // a call already made. Only the first two store Git facts, and resolving a commit prefix asks the repository, whose
    // state today is not the state when the record was made. So a repeat is told before anything asks the repository
    // (outcome = replay ?? reject(request) ?? resolve(prefix) ?? write): a record that exists must answer as it did.
    // A key another project holds is a refusal by the store, which the transaction below decides; it costs no read here.
    const storedAsNew = (existing: { summary: string }) =>
      existing.summary === maskSessionText("new").summary.value.trim();
    const completesInPlace = (existing: { summary: string; verification?: { status?: unknown } } | undefined) => {
      if (existing?.verification?.status !== "in_progress") return false;
      if (input.verification?.status !== "in_progress") return true;
      return !(
        storedAsNew(existing) ||
        existing.summary === maskSessionText({ selected: selection.blocks }).summary.value.trim()
      );
    };
    const before = this.sessions.storedCallOf(input.idempotencyKey, project.id);
    const answeredFromStore = before !== undefined && !completesInPlace(before);
    const gitFacts = answeredFromStore ? undefined : this.gitFactsOf(location, input.git, Boolean(input.completedAt));
    // What the repository said is carried into the transaction, not answered here: the read above is only a way to
    // spare a replay the question, so the answer is decided where the record is read for good (outcome = replay ??
    // idempotency_conflict ?? reject(request) ?? reject(git) ?? write). A call that raced a same-key call, or that
    // names a key another project holds, is answered as such even when git fails.
    const gitRejection =
      gitFacts && !gitFacts.ok
        ? ({
            outcome: "rejected",
            code: gitFacts.rejection.code,
            field: "git.commitSha",
            reason: gitFacts.rejection.reason,
            fix: gitFacts.rejection.fix,
          } as const)
        : undefined;
    const facts = gitFacts?.ok ? gitFacts.facts : undefined;
    // What the receipt says of where this request stands: the kind of checkout it names, and whether the record is
    // stored as having been made in another one (a record of `linked:a` answered to a request in `linked:b`).
    const standing = (stored: string | undefined) => ({
      position: location.kind ?? ("none" as const),
      ...(stored !== undefined && location.label !== undefined && stored !== location.label
        ? { elsewhere: true as const }
        : {}),
    });
    let sessionId: string = randomUUID();
    const createdAt = nowIso();
    const completedAt = input.completedAt ?? createdAt;
    const events = [
      ...sanitizedEvents.value,
      {
        type: "finalized" as const,
        summary: "Session finalized after closing handoff.",
      },
    ];

    let linkedIds: string[] = [];
    const result = runImmediateSqlTransaction<FinalizeSessionResult>(this.db, () => {
      const existing = this.getSessionByIdempotencyKey(input.idempotencyKey, project.id);
      if (!existing && this.sessions.keyHeldByOtherProject(input.idempotencyKey, project.id)) {
        // The column is unique across projects: say the key is taken, and nothing about whose it is.
        return {
          outcome: "idempotency_conflict",
          idempotencyKey: input.idempotencyKey,
          reason: "這個 idempotencyKey 已被其他紀錄使用，這次沒有寫入任何內容；請改用新的 idempotencyKey 再結案。",
        };
      }
      // The call is one of three operations, told apart here before anything is masked for storing: it makes a new
      // record, it completes a start record in place, or it repeats a call already made. A stored summary is that of
      // this call when it is what one of the two writes would have stored of it.
      const asNew = maskSessionText("new");
      const asUpdate = existing ? maskSessionText({ selected: selection.blocks }) : undefined;
      const storedAs = !existing
        ? undefined
        : existing.summary === asNew.summary.value.trim()
          ? asNew
          : existing.summary === asUpdate!.summary.value.trim()
            ? asUpdate
            : undefined;
      // Only a start record is rewritten in place; a completed Session is never downgraded by a late retry.
      const rewritten = completesInPlace(existing) ? existing : undefined;
      useSessionText(rewritten ? asUpdate! : (storedAs ?? asNew));
      const startRecordStart =
        rewritten && rewritten.startedAt === undefined && !input.completedAt && !input.startedAt
          ? {
              at: rewritten.completedAt < rewritten.createdAt ? rewritten.completedAt : rewritten.createdAt,
              tool: "start_record",
            }
          : undefined;
      const observedCandidate =
        input.completedAt || input.startedAt
          ? undefined
          : earliestObservedStart(completedAt, context.observedStartedAt, startRecordStart);
      const resolvedStart = resolveStartedAtWithSource(input.startedAt, input.events, completedAt, observedCandidate);
      if (existing && !rewritten) {
        if (!storedAs) {
          return {
            outcome: "idempotency_conflict",
            idempotencyKey: input.idempotencyKey,
            sessionId: existing.id,
            existingSummary: existing.summary,
            reason:
              "同一 idempotencyKey 已經完成過，但這次 summary 不同；請使用 work_update_session_summary 明確更新同一筆 Session。",
            suggestedTool: "work_update_session_summary",
          };
        }
        const notNeeded = this.outstandingItems.notNeededByActorSession(existing.id);
        return {
          outcome: "finalized",
          duplicate: true,
          session: existing,
          ...standing(existing.checkout),
          redactions,
          verificationFollowUp: getVerificationFollowUp(existing),
          ...(this.hasConfirmedChangedFilesForSession(existing.id)
            ? {}
            : { changedFilesFollowUp: getChangedFilesFollowUp(existing) }),
          ...changedFileChangesFollowUpEntry(existing),
          workSummaryFollowUp: getWorkSummaryFollowUp(existing),
          resolvedOutstandingItemIds: this.outstandingItems.resolvedByActorSession(existing.id),
          supersededOutstandingItemIds: notNeeded.supersededIds,
          ...(notNeeded.rewrittenIds.length > 0 ? { nextStepsRewrite: nextStepsRewrite(notNeeded.rewrittenIds) } : {}),
        };
      }

      const contradiction = findFinalizeRequestContradiction(input, (normalizedWorkSummary?.nextSteps.length ?? 0) > 0);
      if (contradiction) return contradiction;
      // A selection is made against a revision of the start record it completes. A new record has none to match.
      if (input.privateSelection) {
        const revision = rewritten?.writeRevision ?? "";
        if (input.privateSelection.baseVersion !== revision) {
          return privateSelectionRejected(rewritten?.id ?? "", input.idempotencyKey, "stale_version", revision);
        }
      }
      // The fields of a start record completed in place are sent whole: one that would keep a tag as text names a revision.
      if (rewritten && leavesTagsAsText(input.privateSelection, asUpdate!.tags ?? [])) {
        return privateSelectionRejected(rewritten.id, input.idempotencyKey, "version_required", "");
      }
      // The commit the repository could not confirm is refused here, after every answer the record's own state gives.
      if (gitRejection) return gitRejection;

      const storedStartFingerprint = rewritten ? readBaselineFingerprint(this.db, rewritten.id) : undefined;
      const baselineReattribution: BaselineReattribution = completingInput
        ? resolveBaselineReattribution(this.db, {
            projectId: project.id,
            sessionId: rewritten?.id,
            baselineIdentities: baselineChangedFileIdentities,
            claimedIdentities: claimedBaselineIdentities,
            start: storedStartFingerprint,
            current: sanitizeBaselineFingerprint(context.baselineFingerprint, baselineChangedFileIdentities),
            now: createdAt,
            checkout: facts?.checkout ?? null,
          })
        : { reattributed: new Map(), vetoed: [] };
      const reattributedIdentities = new Set(baselineReattribution.reattributed.keys());
      const excludedIdentities = new Set(
        [...baselineChangedFileIdentities].filter((identity) => !reattributedIdentities.has(identity)),
      );
      const suppliedChangedFileChanges = excludeBaselineChangedFileChanges(rawChangedFileChanges, excludedIdentities, {
        reattributed: reattributedIdentities,
        renameSources: baselineChangedFileIdentities,
      });
      const coveredIdentities = new Set(
        changedFilePathsFromChanges(suppliedChangedFileChanges).map(changedFileIdentity),
      );
      const normalizedChangedFileChanges = [
        ...suppliedChangedFileChanges,
        ...[...baselineReattribution.reattributed.entries()].flatMap(([identity, { path, status }]) =>
          coveredIdentities.has(identity) ? [] : [{ path, status }],
        ),
      ];
      const suppliedChangedFiles = excludeBaselineChangedFiles(
        normalizeChangedFiles(
          root,
          [
            ...(input.changedFiles ?? []),
            ...changedFilePathsFromChanges(normalizedChangedFileChanges),
            ...[...baselineReattribution.reattributed.values()].map((entry) => entry.path),
            ...rawChangedFileChanges.flatMap((change) =>
              change.status === "renamed" &&
              change.previousPath &&
              reattributedIdentities.has(changedFileIdentity(change.path))
                ? [change.previousPath]
                : [],
            ),
          ],
          input.changedFilesProvenance,
          pathResolver,
        ),
        excludedIdentities,
      );
      const observedApplication = applyObservedChangedFileChanges(
        root,
        suppliedChangedFiles,
        normalizedChangedFileChanges,
        baselineChangedFileIdentities,
        excludedIdentities,
        context.observedChangedFileChanges,
      );
      const normalizedChangedFiles = observedApplication?.files ?? suppliedChangedFiles;
      const storedChangedFileChanges = observedApplication?.changes ?? normalizedChangedFileChanges;

      // A start record's start is kept only while it is not after the completion this call sets: a backfilled
      // completion can land before it, and every other path already refuses a start after the completion.
      const storedStart = rewritten?.startedAt;
      const lateStoredStart = storedStart !== undefined && storedStart > completedAt ? storedStart : undefined;
      const keptStart = lateStoredStart === undefined ? storedStart : undefined;
      const keepsStoredStart =
        resolvedStart?.source === "server_observed" && keptStart !== undefined && keptStart !== resolvedStart.value;
      const effectiveStart = keepsStoredStart ? undefined : resolvedStart;
      const startedAtStored = effectiveStart?.value ?? keptStart;
      const timestampWarnings = [
        ...suppliedCompletedAtWarnings(input.completedAt),
        ...(input.startedAt && input.startedAt > completedAt
          ? [startedAfterCompletedWarning(input.startedAt, completedAt)]
          : []),
        ...(lateStoredStart !== undefined && effectiveStart === undefined && lateStoredStart !== input.startedAt
          ? [startedAfterCompletedWarning(lateStoredStart, completedAt)]
          : []),
        ...segmentLengthWarnings(startedAtStored ?? undefined, completedAt),
      ];
      const preservesStartFingerprint = startRecordInput && storedStartFingerprint !== undefined;
      // The segment's start is kept only as the HEAD of a checkout the request is confirmed to name, with where that was.
      const claimedSegmentBase =
        startRecordInput &&
        !existing &&
        context.segmentBase &&
        isCommitSha(context.segmentBase.headCommit) &&
        isConfirmedLocation(location) &&
        location.label !== undefined
          ? { ...context.segmentBase, ref: location.label, local: localIdentityOf(this.db, location) }
          : undefined;
      const preservesSegmentBase = startRecordInput && rewritten !== undefined;
      // Git facts are resolved only for a call that writes; a record that appeared after the question was asked has none.
      if (!facts) throw new Error("The record for this idempotencyKey changed while the call was made; send it again.");
      const sessionColumns = {
        title: sanitizedTitle.value,
        summary: sanitizedSummary.value,
        workSummary: JSON.stringify(sanitizedWorkSummary.value),
        completedAt,
        commitSha: facts.commitSha ?? null,
        gitBranch: facts.branch ?? null,
        checkout: facts.checkout ?? null,
        changedFiles: JSON.stringify(normalizedChangedFiles.files),
        changedFilesConfirmed: input.changedFiles !== undefined || normalizedChangedFiles.files.length > 0 ? 1 : 0,
        changedFilesProvenance: JSON.stringify(normalizedChangedFiles.provenance),
        changedFileChanges: JSON.stringify(storedChangedFileChanges),
        verification: sanitizedVerification ? JSON.stringify(sanitizedVerification.value) : null,
        startedAt: startedAtStored ?? null,
        redactionCount: redactions.total,
        agentClient: agentClient?.value ?? null,
        agentModel: agentModel?.value ?? null,
        externalSessionId: input.externalSessionId ?? null,
      };
      if (rewritten) {
        sessionId = rewritten.id;
        this.db
          .prepare(
            `UPDATE sessions SET
               title = @title, summary = @summary, work_summary_json = @workSummary, completed_at = @completedAt,
               commit_sha = @commitSha, git_branch = @gitBranch, checkout = @checkout, changed_files_json = @changedFiles,
               changed_files_confirmed = @changedFilesConfirmed, changed_files_provenance_json = @changedFilesProvenance,
               changed_file_changes_json = @changedFileChanges, verification_json = @verification,
               started_at = @startedAt, updated_at = @updatedAt, content_updated_at = @updatedAt, redaction_count = @redactionCount,
               agent_client = @agentClient, agent_model = @agentModel, external_session_id = @externalSessionId,
               receipt_revision = CASE WHEN @becomesVisible = 1 THEN ${NEXT_RECEIPT_REVISION_SQL} ELSE receipt_revision END
             WHERE id = @id`,
          )
          .run({
            ...sessionColumns,
            id: sessionId,
            updatedAt: createdAt,
            becomesVisible: sanitizedVerification?.value.status === "in_progress" ? 0 : 1,
          });
        const keptEventFields = [
          ...(keepsStoredStart ? ["startedAt"] : []),
          ...(preservesStartFingerprint ? [BASELINE_FINGERPRINT_FIELD] : []),
          ...(preservesSegmentBase ? [SEGMENT_BASE_FIELD] : []),
          // Where the work began is said once and kept: completing the record does not rewrite it.
          START_SOURCE_FIELD,
        ];
        this.db
          .prepare(
            keptEventFields.length > 0
              ? `DELETE FROM work_events WHERE session_id = ?
                 AND NOT COALESCE(json_valid(details_json) AND json_extract(details_json, '$.field') IN (SELECT value FROM json_each(?)), 0)`
              : "DELETE FROM work_events WHERE session_id = ?",
          )
          .run(...(keptEventFields.length > 0 ? [sessionId, JSON.stringify(keptEventFields)] : [sessionId]));
        if (sanitizedVerification && !sameVerification(rewritten.verification, sanitizedVerification.value)) {
          this.sessionRecords.insertVerificationUpdate(
            sessionId,
            "agent",
            rewritten.verification,
            sanitizedVerification.value,
            createdAt,
          );
        }
      } else {
        this.db
          .prepare(
            `INSERT INTO sessions (
               id, project_id, external_session_id, idempotency_key, title, summary,
               work_summary_json, status, execution_status, completed_at, created_at, commit_sha, git_branch, checkout,
               changed_files_json, changed_files_confirmed, changed_files_provenance_json, changed_file_changes_json, verification_json,
               started_at, updated_at, content_updated_at, redaction_count, agent_client, agent_model, receipt_revision
             ) VALUES (
               @id, @projectId, @externalSessionId, @idempotencyKey, @title, @summary,
               @workSummary, 'finalized', 'completed', @completedAt, @createdAt, @commitSha, @gitBranch, @checkout,
               @changedFiles, @changedFilesConfirmed, @changedFilesProvenance, @changedFileChanges, @verification,
               @startedAt, @createdAt, @createdAt, @redactionCount, @agentClient, @agentModel, ${NEXT_RECEIPT_REVISION_SQL}
             )`,
          )
          .run({
            ...sessionColumns,
            id: sessionId,
            projectId: project.id,
            idempotencyKey: input.idempotencyKey,
            createdAt,
          });
      }

      const sanitizedDecisionTexts = normalizedWorkSummary
        ? (sanitizedWorkSummary.value as typeof normalizedWorkSummary).decisions
        : [];
      // A start record completed in place with blocks hidden: each item is the row it was by its text with nothing
      // selected, and the copies the Session's other cells hold of those blocks are hidden with them.
      const hidden = rewritten
        ? [...selection.blocks].flatMap(([field, blocks]) => hiddenBlocks(selectionTexts.get(field) ?? "", blocks))
        : [];
      const asSent =
        hidden.length > 0 && normalizedWorkSummary
          ? (maskSessionText({ selected: new Map() }).workSummary.value as typeof normalizedWorkSummary)
          : undefined;
      const persistedDecisions: SessionDecisionDraft[] = sanitizedDecisionTexts.map((text, position) => ({
        text,
        origin: normalizedDecisionInputs[position]?.origin ?? "unspecified",
        ...(asSent ? { asSent: asSent.decisions[position] ?? text } : {}),
      }));
      replaceSessionDecisions(this.db, sessionId, project.id, persistedDecisions);
      const sanitizedNextSteps = normalizedWorkSummary
        ? (sanitizedWorkSummary.value as typeof normalizedWorkSummary).nextSteps
        : [];
      const outstanding = this.outstandingItems.transitionForFinalize(input, project.id, sessionId, completedAt);
      this.outstandingItems.syncForSessionInTransaction(
        sessionId,
        project.id,
        sanitizedNextSteps,
        "agent",
        sessionId,
        completedAt,
        asSent?.nextSteps,
      );
      const notNeeded = this.outstandingItems.notNeededByActorSession(sessionId);

      const startedAtEvents =
        effectiveStart?.source === "server_observed" && observedCandidate?.at === effectiveStart.value
          ? [
              ...events,
              {
                type: "note" as const,
                summary:
                  observedCandidate.tool === "start_record"
                    ? "開始時間取自開工記錄的保存時間（Agent 未回報 startedAt）。"
                    : `開始時間取自 MCP 伺服器觀察：上次保存後此連線第一次呼叫 ${observedCandidate.tool} 的時間（Agent 未回報 startedAt）。`,
                details: { field: "startedAt", source: "server_observed", tool: observedCandidate.tool },
                occurredAt: observedCandidate.at,
              },
            ]
          : events;
      const observedEvents = observedApplication
        ? [...startedAtEvents, { type: "note" as const, ...observedChangedFileChangesNote(observedApplication) }]
        : startedAtEvents;
      const startFingerprint =
        startRecordInput && !preservesStartFingerprint
          ? sanitizeBaselineFingerprint(context.baselineFingerprint, baselineChangedFileIdentities)
          : undefined;
      const storedEvents = [
        ...observedEvents,
        ...(startFingerprint ? [baselineFingerprintNote(startFingerprint)] : []),
        ...(claimedSegmentBase ? [segmentBaseNote(claimedSegmentBase)] : []),
        // Σ_start' = Σ_start ?? obs, and only a start record can make it: where the work began, as observed.
        ...(startRecordInput && facts.checkout && !(rewritten && readStartSource(this.db, rewritten.id))
          ? [
              startSourceNote({
                ref: facts.checkout,
                headCommit: facts.commitSha,
                branch: facts.branch,
                observedAt: createdAt,
              }),
            ]
          : []),
        ...(!startRecordInput && claimedBaselineIdentities.size > 0
          ? [
              baselineOutcomeNote(
                baselineReattribution,
                baselineChangedFileIdentities.size - reattributedIdentities.size,
              ),
            ]
          : []),
      ];
      for (const event of storedEvents) {
        this.db
          .prepare(
            `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at)
             VALUES (@id, @sessionId, @type, @summary, @details, @occurredAt)`,
          )
          .run({
            id: randomUUID(),
            sessionId,
            type: event.type,
            summary: event.summary,
            details: event.details ? JSON.stringify(event.details) : null,
            occurredAt: event.occurredAt ?? completedAt,
          });
      }

      if (capturedHandoff && sanitizedHandoff) {
        if (rewritten) {
          this.db.prepare("DELETE FROM raw_snapshots WHERE session_id = ? AND kind = 'handoff'").run(sessionId);
        }
        this.db
          .prepare(
            `INSERT INTO raw_snapshots (id, session_id, project_id, kind, source_path, content, captured_at)
             VALUES (@id, @sessionId, @projectId, 'handoff', @sourcePath, @content, @capturedAt)`,
          )
          .run({
            id: randomUUID(),
            sessionId,
            projectId: project.id,
            sourcePath: capturedHandoff.sourcePath ?? null,
            content: sanitizedHandoff.value,
            capturedAt: createdAt,
          });
      }

      this.db
        .prepare("UPDATE projects SET last_ingested_at = ?, updated_at = ? WHERE id = ?")
        .run(createdAt, createdAt, project.id);

      const linkedSessionIds = new Set<string>();
      const linkWarnings = [
        ...(input.parentSessionId ? [{ id: input.parentSessionId, relation: "continues" as const }] : []),
        ...(input.relatedSessionIds ?? []).map((id) => ({ id, relation: "related" as const })),
      ].flatMap(({ id, relation }) => {
        const problem = this.linkProblem(sessionId, id);
        if (problem) {
          return [`${id}: ${problem}`];
        }
        // A finalize that reports the same Session again does not undo a person's unlink.
        if (this.sessionRecords.linkRemovedByPerson(sessionId, id)) {
          return [`${id}: The link was removed by a person and was not restored.`];
        }
        this.writeSessionLink(sessionId, id, relation, "agent", createdAt);
        linkedSessionIds.add(id);
        return [];
      });
      for (const linkedSessionId of linkedSessionIds) {
        this.sessionRecords.touchSession(linkedSessionId, createdAt, { content: false });
      }

      linkedIds = [...linkedSessionIds];
      const knowledgeFeedback = this.applyKnowledgeFeedback(project.id, sessionId, completedAt, input);
      const diagramRedactions = input.diagrams?.length
        ? this.diagrams.attachWithFinalize(sessionId, project.id, input.idempotencyKey, input.diagrams, createdAt)
        : undefined;

      const knowledgePagesAcknowledged = input.maintainedKnowledgePages?.length
        ? this.knowledgePages.acknowledgeMaintenance(project.id, sessionId, input.maintainedKnowledgePages)
        : [];
      hideSessionCopies(this.db, sessionId, hidden);
      const session = this.getSessionByIdempotencyKey(input.idempotencyKey, project.id);
      if (!session) {
        throw new Error("Session was inserted but could not be loaded.");
      }

      return {
        outcome: "finalized",
        duplicate: false,
        session,
        ...standing(session.checkout),
        ...(facts.omitted ? { gitOmitted: facts.omitted } : {}),
        ...(effectiveStart ? { startedAtSource: effectiveStart.source satisfies StartedAtSource } : {}),
        redactions: diagramRedactions ? combineRedactionSummaries(redactions, diagramRedactions) : redactions,
        verificationFollowUp: getVerificationFollowUp(session),
        changedFilesFollowUp: input.changedFiles === undefined ? getChangedFilesFollowUp(session) : undefined,
        ...changedFileChangesFollowUpEntry(session),
        ...(observedApplication
          ? { changedFileChangesSource: { serverObservedGit: observedApplication.applied.length } }
          : {}),
        ...(baselineChangedFileIdentities.size > 0
          ? {
              baselineChangedFiles: {
                excluded: baselineChangedFileIdentities.size - reattributedIdentities.size,
                reattributed: reattributedIdentities.size,
              },
            }
          : {}),
        workSummaryFollowUp: getWorkSummaryFollowUp(session),
        ...(linkWarnings.length > 0 ? { linkWarnings } : {}),
        ...(knowledgeFeedback.warnings.length > 0 ? { knowledgeWarnings: knowledgeFeedback.warnings } : {}),
        ...(knowledgeFeedback.counts ? { knowledgeFeedback: knowledgeFeedback.counts } : {}),
        ...(timestampWarnings.length > 0 ? { timestampWarnings } : {}),
        ...(privateTagWarnings ? { privateTagWarnings } : {}),
        ...(knowledgePagesAcknowledged.length > 0 ? { knowledgePagesAcknowledged } : {}),
        resolvedOutstandingItemIds: outstanding.resolvedIds,
        supersededOutstandingItemIds: notNeeded.supersededIds,
        ...(outstanding.warnings ? { outstandingItemWarnings: outstanding.warnings } : {}),
        ...(notNeeded.rewrittenIds.length > 0 ? { nextStepsRewrite: nextStepsRewrite(notNeeded.rewrittenIds) } : {}),
      };
    });
    if (result.outcome === "finalized") {
      const { session } = result;
      if (!result.duplicate) {
        const nextStepsWarnings = findTransientNextSteps(session.workSummary?.nextSteps ?? []);
        if (nextStepsWarnings) result.nextStepsWarnings = nextStepsWarnings;
        const verificationGapsHint = findVerificationGapsHint(session);
        if (verificationGapsHint) result.verificationGapsHint = verificationGapsHint;
      }
      // Read-only reminders after the commit, outside the write lock; a failed lookup only omits its reminder.
      runAfterImmediateTransaction(this.db, () => {
        try {
          const knowledgePageMaintenanceHint = this.knowledgePages.maintenanceHintForProject(session.projectId);
          if (knowledgePageMaintenanceHint) result.knowledgePageMaintenanceHint = knowledgePageMaintenanceHint;
        } catch {
          delete result.knowledgePageMaintenanceHint;
        }
        let continuedIds: string[] = [];
        try {
          if (linkedIds.length > 0) {
            const continued = this.contextRecallService.continuedOutstandingItems(session.projectId, linkedIds);
            continuedIds = continued.allIds;
            if (continued.digest.total > 0) result.continuedOutstandingItems = continued.digest;
          }
        } catch {
          continuedIds = [];
          delete result.continuedOutstandingItems;
        }
        try {
          result.relatedOutstandingItems = this.contextRecallService.relatedOutstandingItems(
            session.projectId,
            {
              task: `${session.title} ${session.summary}`.slice(0, 2_000),
              paths: session.changedFiles,
              identifierText: [session.title, session.summary, ...(session.workSummary?.outcomes ?? [])].join("\n"),
              nextSteps: session.workSummary?.nextSteps ?? [],
            },
            session.id,
            continuedIds,
          );
        } catch {
          delete result.relatedOutstandingItems;
        }
        try {
          const project = this.getProjectById(session.projectId);
          const knowledgeToReview = project
            ? findKnowledgeToReview(this.db, {
                projectId: project.id,
                sessionId: session.id,
                completedAt: session.completedAt,
                changedFiles: session.changedFiles,
                project: { name: project.name, rootPath: project.rootPath },
              })
            : { hints: [], truncated: false };
          if (knowledgeToReview.hints.length > 0) result.knowledgeToReview = knowledgeToReview.hints;
          if (knowledgeToReview.truncated) result.knowledgeToReviewTruncated = true;
        } catch {
          delete result.knowledgeToReview;
          delete result.knowledgeToReviewTruncated;
        }
        try {
          // A backfill saves work from an earlier conversation, so this Agent's recent reads did not serve it.
          const unreportedKnowledge =
            !input.completedAt && session.startedAt && session.agentClient
              ? findUnreportedKnowledge(this.db, {
                  projectId: session.projectId,
                  sessionId: session.id,
                  agentClient: session.agentClient,
                  ...(context.connectionId
                    ? { connectionId: context.connectionId, previousSaveAt: context.previousSaveAt }
                    : {}),
                  startedAt: session.startedAt,
                  completedAt: session.completedAt,
                  excludedIds: (result.knowledgeToReview ?? []).map((hint) => hint.id),
                })
              : undefined;
          if (unreportedKnowledge) result.unreportedKnowledge = unreportedKnowledge;
        } catch {
          delete result.unreportedKnowledge;
        }
      });
    }
    return result;
  }

  public getContext(projectRoot?: string, focus: ContextFocus = {}): ContextQueryResult {
    return this.contextRecallService.getContext(projectRoot, focus);
  }

  public recall(input: RecallInput): RecallQueryResult {
    return this.contextRecallService.recall(input);
  }

  public search(
    query: string,
    projectRoot?: string,
    range: DateRange = {},
  ): SearchResult[] | SkippedResult | CalendarRangeIssue {
    return this.contextRecallService.search(query, projectRoot, range);
  }

  public searchForAgent(
    query: string,
    projectRoot?: string,
    range: DateRange = {},
  ): SearchQueryResult | SkippedResult | CalendarRangeIssue {
    return this.contextRecallService.searchForAgent(query, projectRoot, range);
  }

  public getProjectStatus(projectRoot: string): ProjectStatusResult {
    const decision = this.checkProjectRoot(projectRoot);
    const project = decision.project ?? this.getProjectByRootPath(decision.canonicalRoot);
    return {
      outcome: "project_status",
      clock: serverClock(),
      projectRoot: decision.canonicalRoot,
      projectStatus: decision.projectStatus,
      tracked: decision.allowed && decision.project !== undefined,
      ...(project ? { project } : {}),
      ...(decision.reason ? { reason: decision.reason } : {}),
    };
  }

  public getSessionDetailForAgent(query: {
    sessionId: string;
    includeRawSnapshots?: boolean;
    view?: never;
    select?: never;
    knownRevision?: never;
  }): SessionDetailQueryResult;
  public getSessionDetailForAgent(query: SessionAgentReadQuery): SessionAgentReadResult;
  public getSessionDetailForAgent(query: SessionAgentReadQuery): SessionAgentReadResult {
    if (query.linksCursor !== undefined) {
      sessionDetailQuerySchema.parse(query);
      return runReadTransaction(this.db, () => this.readSessionLinksForAgent(query.sessionId, query.linksCursor!));
    }
    if (query.view !== undefined || query.select !== undefined) return this.sessionAgentReads.read(query);
    if (query.knownRevision !== undefined) sessionDetailQuerySchema.parse(query);
    return runReadTransaction(this.db, () => this.readFullSessionForAgent(query));
  }

  /**
   * The Agent's Session list, by cursor only: display order, no total, `completeness.nextCursor` continues. A scoped read
   * names its project once; with `budget`, each page is the longest prefix that fits the answer.
   */
  public listSessionsForAgent(
    input: AgentSessionListInput & {
      cursor?: string;
      limit?: number;
      budget?: AnswerBudget<WorkSessionRecord, SessionListFrame>;
    },
  ): SessionCursorListQueryResult {
    // One answer is one snapshot: the scope, the page's rows and every name it holds are read in one read transaction, so
    // no name is newer than its row. `listByCursor` is not wrapped itself: this, `getReportSources` and
    // `listSessionsByCursor` are its only callers outside tests (a transaction already open on the connection is joined,
    // at no cost). `listSessions` and `listSessionsPage` are the other lists that read names apart from their rows.
    return runReadTransaction(this.db, () => this.readSessionsForAgent(input));
  }

  private readSessionsForAgent(
    input: AgentSessionListInput & {
      cursor?: string;
      limit?: number;
      budget?: AnswerBudget<WorkSessionRecord, SessionListFrame>;
    },
  ): SessionCursorListQueryResult {
    const prepared = this.prepareAgentSessionList(input);
    if ("outcome" in prepared) return prepared;
    const { options, project } = prepared;
    const { budget } = input;
    const result = this.sessions.listByCursor(options, {
      cursor: input.cursor,
      limit: input.limit,
      ...(budget
        ? {
            budget: {
              ...budget,
              frame: (frame) => budget.frame({ ...frame, ...(project ? { project } : {}) }),
              // A digest holds its project's name, so its weight asks for it (the user's choice, 2026-12-17).
              weigh: (session, projectName) => budget.weigh({ ...session, projectName: projectName() }),
            },
          }
        : {}),
    });
    return result.outcome === "sessions" && project ? { ...result, project } : result;
  }

  private prepareAgentSessionList(
    input: AgentSessionListInput,
  ):
    | { options: SessionListOptions; project?: { id: string; name: string } }
    | SkippedResult
    | ProjectIdSkippedResult
    | AmbiguousCommitShaResult
    | CalendarRangeIssue {
    const scope = this.resolveTrackedScope(input);
    if ("outcome" in scope) {
      return scope;
    }
    const options = sessionListOptions({
      query: input.q || undefined,
      from: input.from,
      to: input.to,
      voided: input.voided,
      commitSha: input.commitSha?.toLowerCase(),
      projectId: scope.projectId,
      trackedOnly: true,
    });
    if (isCalendarRangeIssue(options)) return options;
    // Ambiguous only among the Sessions this scope and these filters can return.
    if (options.commitSha && this.sessions.distinctCommitShas(options, 2).length > 1) {
      return {
        outcome: "ambiguous_commit_sha",
        commitSha: options.commitSha,
        reason: "The commitSha prefix matches Sessions of more than one commit; give more characters.",
      };
    }
    return { options, ...(scope.project ? { project: { id: scope.project.id, name: scope.project.name } } : {}) };
  }

  public requestReportSynthesis(
    input: Omit<CreateReportSynthesisRequestInput, "projectId"> & TrackedScopeInput,
  ): CreateReportSynthesisRequestResult | SkippedResult | ProjectIdSkippedResult {
    const scope = this.resolveTrackedScope(input);
    if ("outcome" in scope) {
      return scope;
    }
    return this.createReportSynthesisRequest({
      period: input.period,
      ...(input.date ? { date: input.date } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(scope.projectId ? { projectId: scope.projectId } : {}),
    });
  }

  public requestMetadataBackfill(
    input: Omit<CreateMetadataBackfillRequestInput, "projectId"> & TrackedScopeInput,
  ): CreateMetadataBackfillRequestResult {
    const scope = this.resolveTrackedScope(input);
    if ("outcome" in scope) {
      return scope;
    }
    return this.createMetadataBackfillRequest({
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(scope.projectId ? { projectId: scope.projectId } : {}),
    });
  }

  /** A cursor read answers with the list it continues: the next page of the Session's links alone. */
  private readSessionLinksForAgent(sessionId: string, cursor: string): SessionAgentReadResult {
    const session = this.getSessionById(sessionId);
    if (!session) return { outcome: "not_found", sessionId, reason: "Session does not exist." };
    const decision = this.checkProjectById(session.projectId);
    if (!decision.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId,
        projectStatus: decision.projectStatus,
        reason: decision.reason ?? "Project recording is not enabled.",
      };
    }
    return this.sessionRecords.listSessionLinks({ sessionId, cursor });
  }

  private readFullSessionForAgent(query: SessionAgentReadQuery): SessionAgentReadResult {
    const notFound: SessionNotFoundResult = {
      outcome: "not_found",
      sessionId: query.sessionId,
      reason: "Session does not exist.",
    };
    const session = this.getSessionById(query.sessionId);
    if (!session) {
      return notFound;
    }
    const decision = this.checkProjectById(session.projectId);
    if (!decision.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId: query.sessionId,
        projectStatus: decision.projectStatus,
        reason: decision.reason ?? "Project recording is not enabled.",
      };
    }
    const detail = this.getSessionDetail(query.sessionId);
    if (!detail) {
      return notFound;
    }
    const result = toAgentSessionDetail(detail);
    const { revision } = result.session;
    if (sameSessionRevision(query.knownRevision, revision)) return sessionUnchanged(result.session, revision);
    return query.includeRawSnapshots ? { ...result, rawSnapshots: detail.rawSnapshots } : result;
  }

  private resolveTrackedScope(
    scope: TrackedScopeInput,
  ): { projectId?: string; project?: ProjectRecord } | SkippedResult | ProjectIdSkippedResult {
    if (scope.projectRoot) {
      const decision = this.checkProjectRoot(scope.projectRoot);
      if (!decision.allowed || !decision.project) {
        return skippedByRoot(decision);
      }
      if (scope.projectId && scope.projectId !== decision.project.id) {
        return {
          outcome: "skipped",
          projectId: scope.projectId,
          projectStatus: decision.projectStatus,
          reason: "projectRoot and projectId refer to different projects.",
        };
      }
      return { projectId: decision.project.id, project: decision.project };
    }
    if (scope.projectId) {
      const decision = this.checkProjectById(scope.projectId);
      if (!decision.allowed || !decision.project) {
        return skippedByProjectId(scope.projectId, decision);
      }
      return { projectId: decision.project.id, project: decision.project };
    }
    return {};
  }

  private captureHandoff(
    projectRoot: string,
    input: FinalizeSessionInput,
  ): { content: string; sourcePath?: string; redactions?: RedactionSummary } | undefined {
    if (input.handoffContent !== undefined) {
      return { content: input.handoffContent, sourcePath: input.handoffPath };
    }

    if (!input.handoffPath) {
      return undefined;
    }

    const handoffPath = safeExistingProjectPath(projectRoot, input.handoffPath);
    if (!handoffPath) {
      return undefined;
    }

    try {
      // Masked before the length cut: a secret or a private block straddling the cut would lose its end.
      const file = readRegularFileUtf8(handoffPath, MAX_HANDOFF_FILE_BYTES);
      if (file.kind === "skipped") {
        return undefined;
      }
      const masked = redactText(file.text);
      return {
        content: masked.value.slice(0, 200_000),
        sourcePath: input.handoffPath,
        redactions: masked.redactions,
      };
    } catch {
      return undefined;
    }
  }

  /**
   * The Git facts a finalize stores, each with where it comes from (`sessions.checkout`):
   *
   *   Σ_done = obs ?? claim ?? ⊥
   *   obs    = what the checkout the request names shows (`confirmed`, and the record is not a backfill), with its kind
   *   claim  = what the request sent, a commit prefix resolved by the repository (`resolveCommit`); never a checkout
   *
   * so a claimed value is never taken for an observed one, and an observation outranks the claim. A request that sent a
   * commit id the repository cannot confirm stores nothing. `omitted` says why nothing was stored when the request
   * sent nothing: a backfill (today's HEAD is not that of the time it describes) or a repository with other checkouts
   * and nothing to say which one the request is in.
   */
  private gitFactsOf(
    location: CheckoutLocation,
    sent: GitSummary | undefined,
    backfill: boolean,
  ): { ok: true; facts: GitFacts } | { ok: false; rejection: GitRejection } {
    let claim: ObservedGit | undefined;
    if (sent?.commitSha !== undefined) {
      const resolved = resolveCommit(location, sent.commitSha);
      if (!resolved.ok) return resolved;
      claim = { commitSha: resolved.commitSha, ...(sent.branch === undefined ? {} : { branch: sent.branch }) };
    } else if (sent?.branch !== undefined) {
      claim = { branch: sent.branch };
    }
    const confirmed = isConfirmedLocation(location);
    const observed = !backfill && confirmed ? this.readGitMetadata(location) : undefined;
    if (observed && location.label !== undefined) return { ok: true, facts: { checkout: location.label, ...observed } };
    if (claim) return { ok: true, facts: claim };
    // A checkout the request is confirmed to name whose HEAD could not be read (git failed, timed out, or used another
    // git dir) has no facts either: unreadable, which is not "nothing to say".
    const omitted = backfill
      ? "backfill"
      : location.kind === "main" && location.census === "multi"
        ? "multiple_worktrees"
        : (location.kind === "main" && location.census === "unknown") || confirmed
          ? "unreadable"
          : undefined;
    return { ok: true, facts: omitted ? { omitted } : {} };
  }

  /**
   * What the checkout at `location` shows, each part only as a fact (`observedGit`): the loose files when they hold a
   * complete commit and a branch Git would take, else Git itself, asked only in a folder that is a checkout. A value
   * that fails its predicate, or a read that fails, is no observation; nothing unchecked is returned.
   */
  private readGitMetadata(location: CheckoutLocation): ObservedGit | undefined {
    const scope = gitScope(location);
    if (scope === undefined) return undefined;
    const loose = this.readLooseGitHead(location.root);
    const looseCommit = loose?.commitSha === undefined ? undefined : toCommitOid(loose.commitSha);
    if (looseCommit && (loose?.branch === undefined || isValidBranchName(loose.branch))) return observedGit(loose);
    return observedGit(readGitHeadWithGit(scope));
  }

  private readLooseGitHead(projectRoot: string): GitSummary | undefined {
    try {
      const headPath = safeExistingProjectPath(projectRoot, ".git/HEAD");
      if (!headPath) {
        return undefined;
      }

      const head = readGitMetadataFile(headPath);
      if (head === undefined) {
        return undefined;
      }
      if (head.startsWith("ref: ")) {
        const ref = head.slice("ref: ".length);
        let commitSha: string | undefined;
        try {
          const refPath = safeExistingProjectPath(projectRoot, `.git/${ref}`);
          commitSha = refPath ? readGitMetadataFile(refPath) || undefined : undefined;
        } catch {
          commitSha = undefined;
        }
        return { branch: ref.replace(/^refs\/heads\//, ""), commitSha };
      }
      return { commitSha: head || undefined };
    } catch {
      return undefined;
    }
  }
}
