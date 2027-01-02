import { forgetStatements, keepStatements, prepared } from "./prepared-statements.js";
import { readThread, readThreadOwed, readThreadSegment, readThreads } from "./session-threads.js";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import {
  parseInstant,
  listTextOf,
  CALENDAR_RANGE_RULES,
  combineCompleteness,
  isCalendarRangeIssue,
  NoopInsightProvider,
  readingZone,
  resolveCalendarRange,
  type CalendarRangeIssue,
} from "@work-intelligence/core";
import type {
  AdjacentSessionsResult,
  CompactKnowledgeItem,
  ScanCompleteness,
  MatchingProjects,
  ReportPresentation,
  ReportPresentationExport,
  ReportPresentationHistoryResult,
  ReportPresentationState,
  AttachEvidenceInput,
  RepositoryCheckouts,
  ChangedFileChange,
  RedactionSummary,
  AttachEvidenceResult,
  AgentContextQueryResult,
  AgentMetadataBackfillContextQueryResult,
  AgentOutstandingCleanupResult,
  ContextQueryResult,
  DecideKnowledgeCandidateInput,
  DecideKnowledgeCandidateResult,
  KnowledgeCandidateContextQuery,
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
  ThreadListResult,
  ThreadOwedPageResult,
  ThreadResult,
  ThreadSegmentPageResult,
  SetEvidenceVoidInput,
  SetEvidenceVoidResult,
  SetSessionVoidInput,
  SetSessionVoidResult,
  ProjectDeletionImpactResult,
  SessionDeletionImpactResult,
  SessionVoidImpactResult,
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
  Hotspot,
  HotspotQuery,
  HotspotSessionsQuery,
  HotspotSessionsResult,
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
  PendingCompleteness,
  AllowedDecision,
  PolicyDecision,
  ProjectIdSkippedResult,
  FinalizeLinkRefusal,
  FinalizeSessionInput,
  FinalizeIdempotencyConflictResult,
  FinalizeSessionResult,
  GrantedProject,
  GitSummary,
  ProjectRecord,
  RecordKnowledgeInput,
  RecordKnowledgeResult,
  KeepKnowledgeForkInput,
  KeepKnowledgeForkResult,
  KnowledgeForkQueryResult,
  SetKnowledgeConventionInput,
  SetKnowledgeConventionResult,
  ReportExportFormat,
  ReportExportResult,
  ReportPeriod,
  ReportEvidenceKind,
  ReportInsight,
  ReportListName,
  ReportListResult,
  ReportPageResult,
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
  ListedSessionDecision,
  SessionDecisionListFrame,
  SessionDecisionListQueryResult,
  SessionDecisionPageResult,
  ReviewSessionDecisionInput,
  ReviewSessionDecisionResult,
  OutstandingItem,
  BatchUpdateOutstandingItemStatusInput,
  BatchUpdateOutstandingItemStatusResult,
  ListOutstandingItemIdsInput,
  ListOutstandingItemWalkInput,
  ListOutstandingItemsInput,
  OutstandingItemEventSource,
  OutstandingItemSeen,
  OutstandingItemIdsResult,
  OutstandingItemWalkResult,
  OutstandingItemListQueryResult,
  OutstandingItemStatus,
  UpdateOutstandingItemStatusResult,
  ResolveOutstandingItemsInput,
  ResolveOutstandingItemsResult,
  KnowledgePageContextQuery,
  KnowledgePageContextResult,
  KnowledgePageCursorListQuery,
  KnowledgePageCursorListResult,
  KnowledgePageListQuery,
  KnowledgePageListResult,
  KnowledgePageSearchQuery,
  KnowledgePageSearchResult,
  KnowledgePageVersionCountResult,
  KnowledgePageVersionListResult,
  KnowledgePageVersionResult,
  MarkKnowledgePageCheckedInput,
  MarkKnowledgePageCheckedResult,
  RequestKnowledgePageUpdateInput,
  RequestKnowledgePageUpdateResult,
  SaveKnowledgePageInput,
  SaveKnowledgePageResult,
  AnswerKnowledgePageRequestsInput,
  AnswerKnowledgePageRequestsResult,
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
  UpdateKnowledgeByPersonInput,
  UpdateKnowledgeByPersonResult,
  UpdateKnowledgeInput,
  UpdateKnowledgeResult,
  VerificationSummary,
  WaitingKnowledgeResult,
  WorkPosition,
  WorkSessionRecord,
  SessionSideEffects,
  WorkSummarySections,
  PrivateSelectionField,
  SaveSessionEditsInput,
  SaveSessionEditsResult,
  DatabaseBackupDeleteResult,
  DatabaseBackupCreated,
  DatabaseBackupList,
  DatabaseBackupUnavailable,
  ProjectDataExport,
  ProjectDataExportPreview,
  ProjectDataExportResult,
  ProjectDataExportScope,
  ProjectDataImportHistory,
  ProjectDataImportInput,
  ProjectDataImportPreview,
  ImportDifferencesPage,
  ImportDifferencesQuery,
  ProjectDataProjectCounts,
  ProjectDataImportResult,
  ProjectStatusResult,
  SessionDetailQueryResult,
  SessionAgentReadQuery,
  SessionAgentReadResult,
  AmbiguousCommitShaResult,
  SessionCursorListQueryResult,
  SessionListFrame,
  AnswerBudget,
} from "@work-intelligence/core";
import { nowIso, serverClock, truncateText, sliceWholeCharacters } from "@work-intelligence/shared";
import {
  canonicalizeProjectRoot,
  createProjectPathResolver,
  type ProjectPathResolver,
  ProjectPolicyGate,
  safeProjectPath,
} from "@work-intelligence/project-policy";
import { sessionDetailQuerySchema } from "@work-intelligence/schema";
import {
  backupDatabase,
  databaseBackupList,
  deleteDatabaseBackup,
  defaultBackupDirectory,
  exportDatabase,
  isBackupDue,
  lineageOf,
  type BackupRetentionOptions,
  type BackupWriteOptions,
  type ExportOptions,
} from "./backup.js";
import { segmentLengthWarnings, startedAfterCompletedWarning, suppliedCompletedAtWarnings } from "./work-timestamps.js";
import {
  finalizeCellOf,
  readFinalizeCell,
  refusedLink,
  type FinalizeLogEntry,
  type RefusedLink,
} from "./finalize-log-entry.js";
import {
  firstWriteAnswer,
  leftOut,
  linksToWrite,
  listFacts,
  type LeftOutNow,
  type RequestedLink,
} from "./finalize-first-write.js";
import {
  judgeText,
  keepsLeftOut,
  noteReplacedText,
  overUnreadable,
  sectionChanges,
  textMarksIn,
  verificationChange,
  type TextSource,
} from "./replaced-text.js";
import { REASON_ZH } from "./result-reason-text.js";
import { keepUnreadable, keptUnlisted, SESSION_CELL_FIELDS } from "./unreadable-cells.js";
import { linkRefusal } from "./session-links.js";
import { pairedLinks } from "./query/link-candidates.js";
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
  checkTrackedProject,
  checkTrackedProjectById,
  checkTrackedProjectByRoot,
  skippedByProjectId,
  skippedByRoot,
  refusal,
  projectAsAsked,
} from "./policy-helper.js";
import { holdSessionContent } from "./session-content-time.js";
import { createPageInfo } from "./pagination.js";
import { GraphBuilder } from "./graph-builder.js";
import { KnowledgeRepository } from "./knowledge-repository.js";
import { storeDecisionsLeft } from "./decision-left.js";
import { decisionQuestions } from "./decision-questions.js";
import { deletionsUnderKey } from "./deletion-record.js";
import { keyQuestionAnswer, meaningOfKey, recordToWrite, sessionsUnderKey } from "./session-key.js";
import { registerListSearchFunctions } from "./list-search-scan.js";
import { wellFormed } from "./outstanding-item-membership.js";
import {
  admitting,
  type Admission,
  type Holds,
  EVERY_PROJECT,
  forFolder,
  forProject,
  UNDER_LOCK,
  writeAdmitted,
  writeFor,
  type WriteScope,
} from "./observation-stamp.js";
import { projectAtFolder, repositoryProjects } from "./followed-checkout.js";
import { ProjectRepository, type ProjectUpdate } from "./project-repository.js";
import { ProjectLocationService } from "./project-location-service.js";
import { ProjectGitSourceService, type ProjectWithGitSource } from "./project-git-source-service.js";
import { MetadataBackfillService, type MetadataBackfillObservation } from "./metadata-backfill-service.js";
import { ReportDecisionReader } from "./report-decisions.js";
import { ReportListReader } from "./report-lists.js";
import { ReportReadService, type ReportReadOptions } from "./report-service.js";
import { reportSources, type ReportEvidenceRows } from "./report-source-evidence.js";
import { REPORT_HOTSPOT_TEXT } from "./report-summary-text.js";
import { reportInLanguage } from "./report-wording.js";
import { BACKFILL_REQUESTS, failStalledRequests, SYNTHESIS_REQUESTS } from "./stalled-requests.js";
import { ReportSynthesisService } from "./report-synthesis-service.js";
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
import { DATABASE_STOP } from "./database-error-text.js";
import { owesFileRewrite } from "./file-rewrite.js";
import { enterWrite, SAVE_WAIT_MS } from "./long-write.js";
import { initializeWorkIntelligenceDatabase, type UpgradeFenceVerdict } from "./database-initialization.js";
import { runAfterImmediateTransaction, runReadTransaction, setImmediateTransactionGate } from "./sqlite-transaction.js";
import { isDatabaseSchemaChangedError, SchemaWriteGate } from "./schema-write-gate.js";
import { finishOwedDeletion } from "./projector/maintenance.js";
import { PROJECTIONS } from "./projector/projections.js";
import { catchUpForRead, hasCaughtUp, passingAnswerCounts } from "./projector/read-gate.js";
import { SESSION_TEXT } from "./projector/session-text.js";
import type { ProjectionDefinition } from "./projector/projector.js";
import { startSweep } from "./projector/sweep.js";
import { isDatabaseEnvironmentError } from "./sqlite-errors.js";
import { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";
import { KnowledgeCandidateService } from "./knowledge-candidates.js";
import { DiagramService } from "./diagram-service.js";
import { ActivityRepository } from "./activity-repository.js";
import { HOTSPOT_LIST_LIMIT, HotspotRepository, type HotspotOptions } from "./hotspot-repository.js";
import { TimelineRepository } from "./timeline-repository.js";
import { SearchRepository } from "./search-repository.js";
import { ContextRecallService, type ContextFocus } from "./context-recall-service.js";
import { previewProjectDataExport, projectDataProjectCounts } from "./project-data-export-preview.js";
import { readImportHistory } from "./project-data-import-history.js";
import { ProjectDataTransferService, ValidatedProjectDataImport } from "./project-data-transfer.js";
import { SessionAgentReadService } from "./session-agent-read-service.js";
import {
  completes,
  sessionCompleted,
  SessionRecordService,
  type LinkProblem,
  type MetadataObservation,
  type RecordFolder,
} from "./session-record-service.js";
import { SessionDecisionList } from "./session-decision-list.js";
import { SessionDecisionService } from "./session-decision-service.js";
import { nextStepsLackOf, OutstandingItemService } from "./outstanding-item-service.js";
import { AgentReviewService } from "./agent-review-service.js";
import type { VerdictId } from "./agent-verdicts.js";
import { OutstandingCleanupService, SOURCED_SESSIONS, STORED_SESSIONS } from "./outstanding-cleanup-service.js";
import { readSessionDeletionImpact, readSessionVoidImpact } from "./void-impact.js";
import { ReportPresentationService } from "./report-presentation-service.js";
import { RelatedWorkService } from "./related-work-service.js";
import type { FileHistoryQuery, FileHistoryQueryResult, RelatedWorkResult } from "@work-intelligence/core";
import { AttentionService } from "./attention-service.js";
import { searchKnowledgePages } from "./knowledge-page-search.js";
import { ReadScope } from "./read-scope.js";
import { KnowledgePageList } from "./knowledge-page-list.js";
import { PAGE_WAITS_HINT, somePageWaits } from "./knowledge-page-reminder.js";
import { KnowledgePageService } from "./knowledge-page-service.js";
import { KnowledgePageDeletionService } from "./knowledge-page-deletion-service.js";
import { findKnowledgeToReview } from "./knowledge-review-hint.js";
import { findUnreportedKnowledge } from "./unreported-knowledge.js";
import { KnowledgeSearchService } from "./knowledge-search-service.js";
import { FileHistoryService } from "./file-history-service.js";
import { findFinalizeRequestContradiction } from "./finalize-request-checks.js";
import { KnowledgeService, type KnowledgeFeedbackResult } from "./knowledge-service.js";
import { KnowledgeDoubtReader } from "./knowledge-doubt.js";
import { catchUpStaleness } from "./knowledge-staleness.js";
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
import { finalizeFingerprint } from "./finalize-fingerprint.js";
import { redactChangedFilesProvenance, redactStoredChangedFilesProvenance, storedShape } from "./stored-json-shapes.js";
import {
  hiddenBlocks,
  leavesTagsAsText,
  privateSelectionRejected,
  selectedBlocks,
  selectedUnder,
  type SelectedByField,
} from "./session-text-writes.js";
import { hideSessionCopies } from "./database-redaction.js";
import { beginFinalizeCheck } from "./stored-value-limits.js";
import type { EvidenceRow, KnowledgeRow } from "./session-record-codecs.js";
import {
  normalizeWorkSummarySections,
  normalizeWorkSummaryDecisions,
  changedFileIdentity,
  normalizeChangedFileChanges,
  changedFilePathsFromChanges,
  normalizeChangedFilePath,
  normalizeChangedFiles,
  carryStoredChanges,
  withStoredProvenance,
  excludeBaselineChangedFiles,
  excludeBaselineChangedFileChanges,
  toSession,
  toEvidence,
  resolveStartedAtWithSource,
  earliestObservedStart,
  type ObservedStart,
  toKnowledge,
  getVerificationFollowUp,
  getChangedFilesFollowUp,
  knowledgeColumns,
  getChangedFileChangesFollowUp,
  getWorkSummaryFollowUp,
  isCommitSha,
  sameVerification,
  evidenceColumns,
} from "./session-record-codecs.js";
import type { GitObservedChanges } from "./git-change-observation.js";
import { confirmedScope, observeHead, type HeadObservation } from "./git-witness.js";
import {
  commitInTransaction,
  commitRejected,
  completionFacts,
  resolveCommit,
  storedGitOf,
  type CommitResolution,
  type SentGit,
} from "./git-facts.js";
import {
  applyObservedChangedFileChanges,
  observedChangedFileChangesNote,
  planChangedFileObservation,
  type ChangedFileObservationPlan,
} from "./changed-file-observation.js";
import { replaceSessionDecisions, type SessionDecisionDraft } from "./session-decision-service.js";
import { findTransientNextSteps } from "./transient-next-steps.js";
import { findVerificationGapsHint } from "./verification-gaps-hint.js";
import { NEXT_RECEIPT_REVISION_SQL, receiptRevisionAssignment } from "./session-receipt.js";
import { privateTagWarningsOf, unclosedPrivateTags } from "./private-tag-warnings.js";
import type { BaselineFingerprintPlan, CapturedFingerprint } from "./baseline-fingerprint.js";
import {
  baselineFingerprintNote,
  baselineOutcomeNote,
  BASELINE_FINGERPRINT_FIELD,
  readBaselineFingerprint,
  resolveBaselineReattribution,
  type BaselineReattribution,
  sanitizeBaselineFingerprint,
} from "./baseline-reattribution.js";
import { readWaitingKnowledge } from "./waiting-knowledge.js";
import { readSegmentBase, SEGMENT_BASE_FIELD, segmentBaseNote } from "./segment-base.js";
import { DataRevisionCache, readConnectionDatabaseId } from "./data-revision-cache.js";
import { folderOfRecord, isConfirmedLocation, locate, type Standing } from "./checkout-location.js";
import { SessionSources } from "./session-source.js";
import { positionOf } from "./work-position.js";
import {
  deleteReplacedEvents,
  HANDOFF_IMPORT_SOURCE,
  insertEvent,
  mayHoldServerFact,
  serverFact,
} from "./server-facts.js";
import { START_SOURCE_FIELD, startSourceNote } from "./start-source.js";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson, perTrackedProject, PROJECT_NAME_SQL } from "./query/single-candidate.js";
import { readPairLink } from "./session-link-merge.js";

export type { ContextFocus } from "./context-recall-service.js";

/** The handoff a finalize brings, read from its request or from `handoffPath`. */
interface CapturedHandoff {
  content: string;
  sourcePath?: string;
  redactions?: RedactionSummary;
  maskedWhole?: true;
}

/**
 * What a finalize takes from outside its write transaction: the gate's decision, where the request stands and what Git
 * showed there, or the answer the gate already gives. The write transaction does not decide any of them again.
 */
export type FinalizeObservation =
  | { readonly answer: FinalizeSessionResult }
  | {
      readonly decision: AllowedDecision;
      readonly project: ProjectRecord;
      readonly standing: Standing;
      readonly paths: FinalizePaths;
      /** The print of the request, made once: the write transaction compares and stores this one. */
      readonly fingerprint: string;
      readonly capturedHandoff?: CapturedHandoff;
      /** Absent for a call the record already answers, which asks Git nothing. */
      readonly gitRead?: { commit?: CommitResolution; head?: HeadObservation };
    };

/** The paths of a finalize request, resolved once and outside any write; the resolver keeps what it resolved. */
type FinalizePaths = {
  pathResolver: ProjectPathResolver;
  normalizedBaselineChangedFiles: string[];
  claimedBaselineIdentities: Set<string>;
  rawChangedFileChanges: ChangedFileChange[];
};

/** The parts of a finalize request that both its observation and its write read it by. */
type FinalizeText = {
  normalizedWorkSummary: ReturnType<typeof normalizeWorkSummarySections>;
  selection: ReturnType<typeof selectedBlocks>;
  selectionItems: Map<PrivateSelectionField, string[]>;
};

/** What `maskSessionText` gives. */
type MaskedSessionText = ReturnType<WorkIntelligenceStore["maskSessionText"]>;

/** A HEAD a caller remembers, with the identity (`localIdentityOf`) of the checkout it was read in. */
export type SeenHead = HeadObservation & { readonly place: string };

/** What one read of a folder's Git gives the start of work: the position its answer names, and the HEAD its segment keeps. */
export type StartObservation = { readonly position: WorkPosition; readonly head?: SeenHead };

export type FinalizeSessionContext = {
  agentClient?: string;
  connectionId?: string;
  previousSaveAt?: string;
  observedStartedAt?: ObservedStart;
  /** The segment start a first-written start record claims, so a later start record cannot inherit it. */
  segmentBase?: { head: SeenHead; observedAt: string };
  observedChangedFileChanges?: GitObservedChanges;
  /** Captured by the caller outside the write lock: the start state for a start record, the current state for a completion. */
  baselineFingerprint?: CapturedFingerprint;
  /**
   * A completion time the server infers for the request (a handoff file's modified time). The record takes it where the
   * request gives none; it is not part of what the request says, so it is not part of the request's print.
   */
  inferredCompletedAt?: string;
};

export type TrackedScopeInput = { projectRoot?: string; projectId?: string };

type AgentSessionListInput = {
  q?: string;
  from?: string;
  to?: string;
  voided?: SessionVoidedFilter;
  openItems?: "only";
  commitSha?: string;
} & TrackedScopeInput;

type HandoffImportPlan = {
  decision: AllowedDecision;
  project: ProjectRecord;
  /** ω: the folder the plan reads and the import writes from, carried here so no step takes it from the project. */
  root: string;
  discovery: HandoffDiscoveryResult;
  candidates: HandoffImportCandidate[];
  items: HandoffImportPreviewItem[];
  preview: HandoffImportPreview;
};

type ObservedHandoff = ReturnType<typeof handoffRequest> & { readonly observed: FinalizeObservation };

/** What an import takes from outside its write transaction: the files, and what each finalize observes, by path. */
export type HandoffImportObservation =
  | { readonly answer: SkippedResult }
  | {
      readonly plan: HandoffImportPlan;
      readonly selected: ReadonlyMap<string, ObservedHandoff | { readonly failure: unknown } | undefined>;
      /** The places of `sourcePaths` that name each file of `selected`. */
      readonly places: ReadonlyMap<string, readonly number[]>;
      readonly invalid: readonly HandoffImportFailure[];
      /** The place of each entry of `invalid`. */
      readonly invalidPlaces: readonly number[];
    };

/**
 * local(q) = sha256(JSON([3, database, project, real(D(C)), real(C), S, created(C)])): the same folder of the same
 * checkout, not one removed and added again, for the same project of the same database, and no other. A segment base
 * and a baseline fingerprint are lent only between equal identities. Two projects in one checkout differ by S; a project
 * registered at the place another one left, by the project; one project moved inside its checkout, by S. The list is
 * JSON because a path may hold a line end. A value of the older formula equals none of these, so a record begun before
 * it lends nothing.
 */
function localIdentityOf(db: DatabaseSync, projectId: string, { checkout, subtree }: Standing): string {
  const database = readConnectionDatabaseId(db);
  const place = [3, database, projectId, checkout.gitDir, checkout.realRoot, subtree, checkout.created];
  return createHash("sha256").update(JSON.stringify(place)).digest("hex");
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

/**
 * The finalize request that imports a candidate, the same one for the preview's comparison and the import. A file that
 * records no date gives no completion time of its own: the file's modified time goes beside the request.
 */
function handoffRequest(
  projectId: string,
  root: string,
  candidate: HandoffImportCandidate,
): { input: FinalizeSessionInput; context: FinalizeSessionContext } {
  const input: FinalizeSessionInput = {
    projectRoot: root,
    idempotencyKey: handoffImportIdempotencyKey(projectId, candidate.sourcePath),
    externalSessionId: `handoff:${candidate.sourcePath}`.slice(0, 300),
    title: candidate.title,
    summary: candidate.summary,
    handoffPath: candidate.sourcePath,
    handoffContent: candidate.content,
    completedAt: candidate.recordedDate ? candidate.completedAt : undefined,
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
        details: { source: HANDOFF_IMPORT_SOURCE, sourcePath: candidate.sourcePath },
      },
    ],
  };
  return { input, context: candidate.recordedDate ? {} : { inferredCompletedAt: candidate.completedAt } };
}

const DELETED_HANDOFF = {
  decision: "excluded",
  reason: "record_deleted",
  detail: "這份交接匯入的紀錄已被永久刪除，這次不會再匯入。",
} as const;

/** What a handoff already is, as the finalize that would import it answers; undefined when it made one or failed. */
function handledBefore(result: FinalizeSessionResult): Partial<HandoffImportPreviewItem> | undefined {
  if (result.outcome === "idempotency_conflict" && result.cause === "record_deleted") return DELETED_HANDOFF;
  const existingSessionId =
    result.outcome === "finalized"
      ? result.duplicate && result.session.id
      : result.outcome === "idempotency_conflict" && result.candidates?.items[0]?.sessionId;
  if (!existingSessionId) return undefined;
  return {
    decision: "already_imported",
    reason: "already_imported",
    existingSessionId,
    detail: "This handoff was imported by another retry while the batch was running.",
  };
}

function toHandoffPreviewItem(
  candidate: HandoffImportCandidate,
  existingSession?: WorkSessionRecord,
  changedSinceImport = false,
): HandoffImportPreviewItem {
  if (existingSession) {
    return {
      sourcePath: candidate.sourcePath,
      title: candidate.title,
      summaryPreview: candidate.summary ? truncateText(candidate.summary, 360) : undefined,
      recordedDate: candidate.recordedDate,
      decision: "already_imported",
      reason: changedSinceImport ? "changed_since_import" : "already_imported",
      detail: changedSinceImport
        ? "此交接已匯入；目前檔案算出的內容與當時送出的不同，這次不會匯入。"
        : "This handoff already has an idempotent imported Session.",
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
  /** How long the open waits for each lock: 5 s unless given, and an upgrade 10 minutes. The opened store waits 5 s. */
  lockTimeoutMs?: number;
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

/** The captured handoff as stored. A file at `handoffPath` was masked once already, which may be where all of it went. */
function maskedHandoff(captured: CapturedHandoff): ReturnType<typeof redactText> {
  const masked = redactText(captured.content);
  return captured.maskedWhole ? { ...masked, maskedWhole: true } : masked;
}

/** An evidence summary as it is compared and stored. */
function maskedSummary(summary: string | null | undefined): ReturnType<typeof redactText> | undefined {
  return summary?.trim() ? redactText(wellFormed(summary.trim())) : undefined;
}

/** The record a finalize call is for, if there is one. */
type StandingCall = ReturnType<SessionRepository["getByIdWithCall"]>;

const summaryAsCompared = (summary: string | null | undefined) => maskedSummary(summary)?.value || undefined;

/** The summary a call corrects a voided record with: it names the void it saw and says something else. */
function correctionOf(input: AttachEvidenceInput, existing: EvidenceRow, summary: string | undefined) {
  if (!existing.voided_at || summary === undefined) return undefined;
  // One instant has several spellings; both are read into the stored one before they are compared.
  const named = parseInstant(input.correctsVoidedAt ?? "");
  const seen = named !== undefined && named === parseInstant(existing.voided_at);
  return seen && summary !== summaryAsCompared(existing.summary) ? summary : undefined;
}

/** What a call under a reference already stored answers, when it corrects nothing. */
function repeatedEvidence(
  existing: EvidenceRow,
  summary: string | undefined,
  redactions: RedactionSummary,
): AttachEvidenceResult {
  if (existing.voided_at) {
    return {
      outcome: "evidence_voided",
      evidence: toEvidence(existing),
      reason: REASON_ZH.evidenceVoided,
    };
  }
  // Both sides are masked alike: a row an older version or a file wrote may be stored as it was sent.
  if (summary !== summaryAsCompared(existing.summary)) {
    return {
      outcome: "idempotency_conflict",
      reason: REASON_ZH.evidenceDiffers,
    };
  }
  return { outcome: "evidence_attached", duplicate: true, evidence: toEvidence(existing), redactions };
}

/**
 * What the receipt says of where the request stands: the kind of checkout it names, and whether the record is stored as
 * having been made in another one (a record of `linked:a` answered to a request in `linked:b`).
 */
function placementOf(standing: Standing, stored: string | undefined) {
  return {
    position: standing.checkout.kind ?? ("none" as const),
    ...(stored !== undefined && stored !== standing.checkout.label ? { elsewhere: true as const } : {}),
  };
}

/**
 * Everything an MCP server answers from. It leaves out what no MCP call does (carrying projects to and from a file,
 * laying a report out, backups, deletion, reminders, threads and the timeline), so the bundled server does not load
 * that code at every start (standalone-mcp-bundle.test.ts).
 */
export class AgentStore {
  protected readonly db: DatabaseSync;
  private readonly schemaWriteGate: SchemaWriteGate;
  protected readonly backupOptions: BackupWriteOptions;
  protected readonly projects: ProjectRepository;
  protected readonly sessions: SessionRepository;
  protected readonly reportDecisions: ReportDecisionReader;
  protected readonly sessionRecords: SessionRecordService;
  private readonly sessionAgentReads: SessionAgentReadService;
  private readonly diagrams: DiagramService;
  protected readonly sessionDecisions: SessionDecisionService;
  private readonly sessionDecisionList: SessionDecisionList;
  private readonly outstandingItems: OutstandingItemService;
  protected readonly outstandingCleanup: OutstandingCleanupService;
  protected readonly knowledgePages: KnowledgePageService;
  private readonly readScope = new ReadScope();
  protected readonly knowledgePageList: KnowledgePageList;
  private readonly knowledge: KnowledgeRepository;
  protected readonly knowledgeDoubt: KnowledgeDoubtReader;
  private readonly knowledgeService: KnowledgeService;
  private readonly knowledgeSearch: KnowledgeSearchService;
  private readonly graphBuilder: GraphBuilder;
  private readonly handoffImportService = new HandoffImportService();
  protected readonly reportReader: ReportReadService;
  protected readonly reportSynthesis: ReportSynthesisService;
  private readonly metadataBackfillService: MetadataBackfillService;
  private readonly contextRecallService: ContextRecallService;
  protected readonly searchIndex: SearchRepository;
  protected readonly hotspots: HotspotRepository;
  private readonly fileHistory: FileHistoryService;
  protected readonly agentReadAudit: AgentReadAuditService;
  private readonly knowledgeCandidates: KnowledgeCandidateService;
  protected readonly agentReviews: AgentReviewService;
  private readonly policyGate: ProjectPolicyGate;
  public readonly insightProvider: InsightProvider;
  protected readonly readOnly: boolean;
  private stopSweep: (() => void) | undefined;

  public constructor(
    public readonly databasePath: string,
    options: WorkIntelligenceStoreOptions = {},
  ) {
    // First, before the path is checked or anything is created: a refused Node.js leaves the disk as it was.
    assertNodeSqliteSupported();
    this.insightProvider = options.insightProvider ?? new NoopInsightProvider();
    const backup = options.backup ?? {};
    const readOnly = options.mode === "read-only";
    this.readOnly = readOnly;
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
      throw new DatabaseInitializationError("DATABASE_FILE_MISSING", DATABASE_STOP.fileMissing);
    }
    const { lockTimeoutMs, upgradeFence } = options;
    const initialization = { lockTimeoutMs, upgradeFence };
    // A missing file is built aside and published whole; then it is opened below like any existing file.
    if (!existingOnly && databasePath !== ":memory:") {
      createDatabaseFile(databasePath, initialization, backup.directory);
    }

    // A read-only store waits and caches as a writable one does; a read-only open gets only what it names.
    this.db = openDatabaseConnection(databasePath, {
      busyTimeoutMs: lockTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS,
      ...(readOnly ? { readOnly, cacheSizeKib: DEFAULT_CACHE_SIZE_KIB } : { backupDirectory: backup.directory }),
    });
    try {
      if (existingOnly) {
        assertDatabaseSchemaVersion(this.db, options.expectedSchemaVersion!);
      } else {
        initializeWorkIntelligenceDatabase(this.db, databasePath, backup, initialization);
      }
      this.db.prepare(`PRAGMA busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`).run();
      if (!readOnly) tightenDatabaseFiles(databasePath);
    } catch (error) {
      this.db.close();
      throw error;
    }
    keepStatements(this.db);
    // Every write transaction checks, under the write lock, that no newer process migrated the file.
    const expectedSchemaVersion = options.expectedSchemaVersion ?? LATEST_SCHEMA_VERSION;
    this.schemaWriteGate = new SchemaWriteGate(this.db, expectedSchemaVersion);
    this.backupOptions = { ...backup, expectedSchemaVersion };
    if (!readOnly) setImmediateTransactionGate(this.db, () => this.schemaWriteGate.assertCompatible());
    // Before any statement runs: SQLite refuses to define a function while a statement is active.
    registerListSearchFunctions(this.db);
    this.projects = new ProjectRepository(this.db);
    this.sessions = new SessionRepository(this.db, toSession, createPageInfo);
    this.reportDecisions = new ReportDecisionReader(this.db, this.sessions);
    this.diagrams = new DiagramService(this.db, {
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      touchSession: (sessionId, at) => this.sessionRecords.touchSession(sessionId, at),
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
      readHead: (scope) => observeHead(scope),
      recordFolder: (projectId, checkout) => this.recordFolder(projectId, checkout),
      observesRecord: (session, projectId, standing) => this.observesRecord(session, projectId, standing),
      getSessionById: (sessionId) => this.getSessionById(sessionId),
      getProjectById: (projectId) => this.getProjectById(projectId),
      withKnowledgeTrustMany: (knowledge, scans) => this.knowledgeService.withKnowledgeTrustMany(knowledge, scans),
      applyKnowledgeFeedback: (projectId, sessionId, completedAt, input) =>
        this.applyKnowledgeFeedback(projectId, sessionId, completedAt, input),
      listDiagrams: (sessionId) => this.diagrams.listForSession(sessionId),
      syncOutstandingItems: (sessionId, projectId, nextSteps, source, actorSessionId, updatedAt, asSent, listUnread) =>
        this.outstandingItems.syncForSessionInTransaction(
          sessionId,
          projectId,
          nextSteps,
          source,
          actorSessionId,
          updatedAt,
          asSent,
          listUnread,
        ),
      openOffList: (sessionId, projectId) => this.outstandingItems.openOffList(sessionId, projectId),
    });
    this.sessionAgentReads = new SessionAgentReadService(this.db, {
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      getSessionDetail: (sessionId, admitted) => this.sessionRecords.getSessionDetail(sessionId, admitted),
      nextStepStatuses: (sessionId, nextSteps) => this.outstandingItems.nextStepStatuses(sessionId, nextSteps),
    });
    this.reportReader = new ReportReadService(this.db, {
      getProjectById: (projectId) => this.getProjectById(projectId),
      // Inside the report's read transaction.
      listReportSessions: (options, names) => this.sessions.listForReport(options, names),
      listSpanningSessions: (read, limit, names) => this.sessions.listSpanningReport(read, limit, names),
      listReportDecisions: (scope, limit) => this.reportDecisions.newest(scope, limit),
    });
    this.knowledge = new KnowledgeRepository(this.db, toKnowledge, createPageInfo, {
      listTrackedProjects: () => this.projects.listTracked(),
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      inDoubt: (projectId) => this.knowledgeDoubt.inDoubt(projectId),
    });
    this.knowledgeDoubt = new KnowledgeDoubtReader(this.db);
    this.knowledgeService = new KnowledgeService(
      this.db,
      {
        checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
        checkProjectById: (projectId) => this.checkProjectById(projectId),
        searchKnowledge: (query) => this.knowledge.search(query),
        searchKnowledgeByCursor: (query) => this.knowledge.searchByCursor(query),
      },
      this.readOnly,
      this.readScope,
    );
    this.sessionDecisions = new SessionDecisionService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      recordKnowledge: (input, origin) => this.knowledgeService.recordKnowledge(input, origin),
    });
    this.sessionDecisionList = new SessionDecisionList(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      countPending: (projectId) => this.sessionDecisions.countPending(projectId),
    });
    this.knowledgePages = new KnowledgePageService(
      this.db,
      {
        checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
        checkProjectById: (projectId) => this.checkProjectById(projectId),
        catchUp: () => this.knowledgePageList.catchUp(),
      },
      this.readScope,
    );
    this.graphBuilder = new GraphBuilder(this.db, {
      listTrackedProjects: () => this.projects.listTracked(),
      getProjectById: (projectId) => this.getProjectById(projectId),
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProject: (project) => this.checkProject(project),
      readOnly: this.readOnly,
    });
    this.reportSynthesis = new ReportSynthesisService(this.db, {
      getProjectById: (projectId) => this.getProjectById(projectId),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      readReport: (options) => this.readReport(options),
      listReportIds: (options) => this.sessions.listReportIds(options),
      walkReportSources: (requestId, ids, options, request) =>
        this.sessions.walkReportSources(requestId, ids, options, request),
      countReportSources: (ids, options) => this.sessions.countReportSources(ids, options),
    });
    this.metadataBackfillService = new MetadataBackfillService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      getProjectById: (projectId) => this.getProjectById(projectId),
      observeSessionMetadata: (input) => this.observeSessionMetadata(input),
      updateSessionMetadata: (input, observed) => this.updateSessionMetadata(input, observed),
      toSession: (row) => toSession(row),
    });
    this.searchIndex = new SearchRepository(this.db, { readOnly: this.readOnly });
    this.knowledgeSearch = new KnowledgeSearchService({
      searchKnowledgeByCursor: (query) => this.knowledgeService.searchKnowledgeByCursor(query),
      searchKnowledgeCompactByCursor: (query) => {
        // The compact items say nothing of later work; only this choice of them is read from it.
        if (query.possiblyStale) catchUpStaleness(this.db, this.readOnly);
        return this.knowledge.searchCompactByCursor(query);
      },
      countKnowledge: (query) => this.knowledge.count(query),
      rankKnowledge: (options) => this.searchIndex.rankKnowledge(options),
      getKnowledgeWithTrustMany: (knowledgeIds, scans) => this.trackedKnowledgeWithTrust(knowledgeIds, scans),
    });
    this.agentReadAudit = new AgentReadAuditService(this.db);
    this.hotspots = new HotspotRepository(this.db);
    this.fileHistory = new FileHistoryService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      readOnly: this.readOnly,
    });
    this.knowledgeCandidates = new KnowledgeCandidateService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      recordKnowledge: (input, origin) => this.knowledgeService.recordKnowledge(input, origin),
    });
    this.knowledgePageList = new KnowledgePageList(this.db, this.readOnly);
    this.agentReviews = new AgentReviewService(this.db, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      checkProjectById: (projectId) => this.checkProjectById(projectId),
      recordKnowledge: (input, origin) => this.knowledgeService.recordKnowledge(input, origin),
      updateKnowledge: (input, actor, verdictId) => this.updateKnowledge(input, actor, verdictId),
      pages: this.knowledgePageList,
      withKnowledgeTrustMany: (items, scans, staleness) =>
        this.knowledgeService.withKnowledgeTrustMany(items, scans, staleness),
      trustedOnceCommitted: (answer) => this.knowledgeService.trustedOnceCommitted(answer),
      catchUpStaleness: () => catchUpStaleness(this.db, this.readOnly),
      doubt: this.knowledgeDoubt,
      laterSessionsOf: (items, scans, staleness, shown) =>
        this.knowledgeService.laterSessionsOf(items, scans, staleness, shown),
      withdrawConfirmation: (projectId, knowledgeId, confirmedSince, verdictId) =>
        this.knowledgeService.withdrawConfirmation(projectId, knowledgeId, confirmedSince, verdictId),
    });
    this.policyGate = new ProjectPolicyGate(this);
    this.contextRecallService = new ContextRecallService(this.db, this.searchIndex, {
      checkProjectRoot: (projectRoot) => this.checkProjectRoot(projectRoot),
      listTrackedProjects: () => this.projects.listTracked(),
      listSessions: (sessionOptions) => this.listSessions(sessionOptions),
      getSessionById: (sessionId) => this.getSessionById(sessionId),
      getProjectById: (projectId) => this.getProjectById(projectId),
      appliedKnowledgeIdsBySessions: (sessionIds) => this.knowledgeService.appliedKnowledgeIdsBySessions(sessionIds),
      getKnowledgeWithTrustMany: (knowledgeIds, scans) => {
        if (knowledgeIds.length === 0) return new Map();
        catchUpStaleness(this.db, this.readOnly);
        const rows = prepared(
          this.db,
          `SELECT ${knowledgeColumns("k")}, NULL AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`,
        ).all(idListJson(knowledgeIds)) as unknown as KnowledgeRow[];
        const trusted = this.knowledgeService.withKnowledgeTrustMany(rows.map(toKnowledge), scans);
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
      contextPendingItems: (input) => this.outstandingItems.contextPending(input),
      listOutstandingCleanupRequests: (input) => this.outstandingCleanup.listRequests(input),
      pendingOutstandingItemsForSessions: (sessionIds) => this.outstandingItems.pendingForSessions(sessionIds),
      hasPendingOutstandingItems: (projectId, excluded) => this.outstandingItems.hasPending(projectId, excluded),
      relatedPendingOutstandingItems: (input) => this.outstandingItems.relatedPending(input),
      projectConventions: (projectId) => this.knowledgeService.listConventionPointers(projectId),
      knowledgePageDigests: (projectId) => this.knowledgePages.contextPages.digests(projectId),
      knowledgePageTexts: (projectId) => this.knowledgePages.contextPages.texts(projectId),
      knowledgePageRecords: (ids) => this.knowledgePages.contextPages.records(ids),
      pendingKnowledgePages: (projectId) => this.knowledgePageList.pendingRequests(projectId),
      hotspotHints: (projectId, paths) => this.hotspots.hintsBeside(projectId, paths),
      withSharedReads: (read) => this.readScope.run(read),
    });
  }

  protected checkProjectRoot(projectRoot: string): PolicyDecision {
    return checkTrackedProjectByRoot(this.policyGate, projectRoot);
  }

  protected checkProjectById(projectId: string): PolicyDecision {
    return checkTrackedProjectById(this.policyGate, this, projectId);
  }

  private checkProject(project: ProjectRecord): PolicyDecision {
    return checkTrackedProject(this.policyGate, project);
  }

  /**
   * Both keys of the project that either one names, for a read whose operation takes the other. A project that is not
   * tracked is `skipped` here, by the key that was given, so no folder is told to a caller who had only an id.
   */
  public resolveProjectScope(
    scope: TrackedScopeInput,
  ): { projectId: string; projectRoot: string } | SkippedResult | ProjectIdSkippedResult {
    const resolved = this.resolveTrackedScope(scope);
    if ("outcome" in resolved) return resolved;
    return { projectId: resolved.project!.id, projectRoot: resolved.project!.rootPath };
  }

  /** The error to answer a failed operation with: `DATABASE_SCHEMA_CHANGED` once a newer build upgraded the file. */
  public explainFailure(error: unknown): unknown {
    return this.schemaWriteGate.explain(error);
  }

  /** Every request that writes runs through here (`enterWrite`); `deadline` on the clock of `performance.now()`. */
  public enterWrite<T>(write: () => T, deadline = performance.now() + SAVE_WAIT_MS): Promise<Awaited<T>> {
    return enterWrite(this.db, deadline, write);
  }

  /**
   * Runs an MCP write as any other caller runs it, after one comparison of the schema with the one the MCP was built
   * for. It opens no transaction, so a write can catch up a projection before its own; each write transaction asks its
   * gate again under the lock (`setImmediateTransactionGate`), and either refusal is told as `MCP_RESTART_REQUIRED`.
   */
  public withCompatibleSchema<T>(schemaVersion: number, operation: () => T): T {
    try {
      this.schemaWriteGate.assertCompatible(schemaVersion);
      return operation();
    } catch (error) {
      if (!isDatabaseSchemaChangedError(error)) throw error;
      throw Object.assign(new Error("資料庫 schema 已更新，請重新連線 Work Intelligence MCP。"), {
        code: "MCP_RESTART_REQUIRED",
      });
    }
  }

  /**
   * Makes this store the one that keeps the projections current in this process, until it closes. A read-only store
   * writes nothing, so it runs none.
   */
  public startProjectionSweep(projections: readonly ProjectionDefinition[] = PROJECTIONS): void {
    if (this.readOnly) return;
    this.stopSweep?.();
    this.stopSweep = startSweep(this.db, projections);
  }

  public close(): void {
    this.stopSweep?.();
    forgetStatements(this.db);
    this.db.close();
  }

  public getProjectByRootPath(rootPath: string): ProjectRecord | undefined {
    return this.projects.getByRootPath(rootPath);
  }

  /** For the policy gate: the grant goes to the store's own readers of Git, never into an answer. */
  public readProjectByRootPath(rootPath: string): GrantedProject | undefined {
    return this.projects.readByRootPath(rootPath);
  }

  /** For the policy gate, when a folder is not registered as it is written: `repositoryProjects`. */
  public readRepositoryProjects(rootPath: string): RepositoryCheckouts {
    return repositoryProjects(this.projects, rootPath);
  }

  /**
   * folder(s) of a Session whose completion ends the start time remembered for that folder.
   *
   *   Forget(s, c) ⟺ Read(s, c) ∧ (local(s) = local(c)      when the start left local(s)
   *                                 kind(c) ≠ linked         otherwise)
   *
   * A missing proof decides the other way than for a HEAD (`observesRecord`): a start forgotten too often is told as
   * unknown, one kept too long is stored as the start of work it is earlier than. Only a linked worktree, whose name
   * another one can carry, is left alone without proof.
   */
  public sessionFolder(sessionId: string): string | undefined {
    const session = this.db.prepare("SELECT project_id, checkout FROM sessions WHERE id = ?").get(sessionId) as
      { project_id: string; checkout: string | null } | undefined;
    if (!session) return undefined;
    const { decision, folder, readable } = this.recordFolder(session.project_id, session.checkout);
    if (!readable) return undefined;
    const standing = locate(decision);
    const local = readSegmentBase(this.db, sessionId)?.local;
    const forget =
      local === undefined
        ? standing.checkout.kind !== "linked"
        : local === localIdentityOf(this.db, session.project_id, standing);
    return forget ? folder : undefined;
  }

  public getProjectById(projectId: string): ProjectRecord | undefined {
    return this.projects.getById(projectId);
  }

  public matchingProjects(projectRoot: string): MatchingProjects {
    const { same, projects } = this.readRepositoryProjects(canonicalizeProjectRoot(projectRoot));
    const repository = [...same, ...projects].flatMap(({ project }) =>
      project.status === "tracked" || project.status === "paused"
        ? [{ name: project.name, rootPath: project.rootPath, status: project.status }]
        : [],
    );
    return this.projects.matching(projectRoot, repository);
  }

  public recordAgentRead(input: RecordAgentReadInput): void {
    this.agentReadAudit.record(input);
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
    options: Omit<MetadataBackfillRequestContextQuery, "budget">,
  ): MetadataBackfillRequestContextQueryResult {
    return this.metadataBackfillService.getMetadataBackfillContext(options);
  }

  public getMetadataBackfillContextForAgent(
    options: MetadataBackfillRequestContextQuery,
  ): AgentMetadataBackfillContextQueryResult {
    return this.metadataBackfillService.getMetadataBackfillContextForAgent(options);
  }

  public observeMetadataBackfill(input: MetadataBackfillApplyInput): MetadataBackfillObservation {
    return this.metadataBackfillService.observeMetadataBackfill(input);
  }

  public applyMetadataBackfill(
    input: MetadataBackfillApplyInput,
    observed?: MetadataBackfillObservation,
  ): MetadataBackfillBatchResult {
    return this.metadataBackfillService.applyMetadataBackfill(input, observed);
  }

  private buildHandoffImportPlan(options: HandoffImportOptions): HandoffImportPlan | SkippedResult {
    const decision = this.checkProjectRoot(options.projectRoot);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { projectRoot: decision.canonicalRoot });
    }

    const project = decision.project;
    const root = locate(decision).root;
    const discovery = this.handoffImportService.discover(root, {
      handoffDirectory: options.handoffDirectory,
      excludePaths: options.excludePaths,
      maxFiles: options.maxFiles,
      // The files are read from the folder of the request; a path that begins with the project's folder name means the
      // same from every checkout, so the name is the registered root's.
      registeredRoot: project.rootPath,
    });
    // The lookup comes before the date decision: a handoff imported before its date stopped reading (an upgrade
    // given a reading for it) stays "already imported" rather than skipped.
    const items = discovery.candidates.map((candidate) => {
      const existing =
        candidate.decision === "eligible" || candidate.reason === "invalid_date"
          ? this.importedHandoff(project.id, candidate.sourcePath)
          : undefined;
      // Only a record that holds a print can say the file changed. The verdict on a completed record without
      // one is never "replay", so without the print condition every such record would read as changed.
      const changed =
        candidate.decision === "eligible" &&
        existing !== undefined &&
        existing.fingerprint !== null &&
        this.handoffVerdict(handoffRequest(project.id, root, candidate).input, {
          fingerprint: existing.fingerprint,
          verification: existing.record.verification,
        }) !== "replay";
      const item = toHandoffPreviewItem(candidate, existing?.record, changed);
      return item.decision === "eligible" && this.handoffDeleted(project.id, candidate.sourcePath)
        ? { ...item, ...DELETED_HANDOFF }
        : item;
    });
    const preview: HandoffImportPreview = {
      outcome: "preview",
      project: projectAsAsked(project, decision),
      projectStatus: "tracked",
      handoffDirectory: discovery.handoffDirectory,
      directoryFound: discovery.directoryFound,
      truncated: discovery.truncated,
      items,
      totals: countHandoffPreviewItems(items),
    };
    return { decision, project, root, discovery, candidates: discovery.candidates, items, preview };
  }

  /** The Session a handoff file was imported as, on this computer or, before a project import, on another one. */
  private importedHandoff(projectId: string, sourcePath: string): StandingCall {
    const [latest] = sessionsUnderKey(this.db, projectId, handoffImportIdempotencyKey(projectId, sourcePath));
    return latest && this.sessions.getByIdWithCall(latest.id);
  }

  private handoffDeleted(projectId: string, sourcePath: string): boolean {
    return deletionsUnderKey(this.db, projectId, handoffImportIdempotencyKey(projectId, sourcePath)) > 0;
  }

  public previewHandoffImport(options: HandoffImportOptions): HandoffImportPreviewResult {
    const plan = this.buildHandoffImportPlan(options);
    return "preview" in plan ? plan.preview : plan;
  }

  /** Reads every file of the batch, and each selected one's folder, once: the write transaction reads none. */
  public observeHandoffImport(input: HandoffImportApplyInput): HandoffImportObservation {
    const plan = this.buildHandoffImportPlan(input);
    if (!("preview" in plan)) return { answer: plan };

    // Only what the preview calls eligible is written, so only that is observed.
    const eligible = new Map(
      plan.candidates
        .filter((_candidate, index) => plan.items[index]!.decision === "eligible")
        .map((candidate) => [changedFileIdentity(candidate.sourcePath), candidate]),
    );
    const selected = new Map<string, ObservedHandoff | { failure: unknown } | undefined>();
    const invalid: HandoffImportFailure[] = [];
    const invalidPlaces: number[] = [];
    const places = new Map<string, number[]>();
    for (const [place, sourcePath] of input.sourcePaths.entries()) {
      let path: string;
      try {
        path = changedFileIdentity(normalizeHandoffSelectionPath(plan.root, sourcePath));
      } catch (error) {
        invalid.push({
          sourcePath,
          reason: "invalid_path",
          detail: error instanceof Error ? error.message : "The selected handoff path is invalid.",
        });
        invalidPlaces.push(place);
        continue;
      }
      const named = places.get(path);
      if (named) {
        named.push(place);
        continue;
      }
      places.set(path, [place]);
      const candidate = eligible.get(path);
      if (!candidate) {
        selected.set(path, undefined);
        continue;
      }
      try {
        const request = handoffRequest(plan.project.id, plan.root, candidate);
        selected.set(path, { ...request, observed: this.observeFinalize(request.input, request.context) });
      } catch (failure) {
        selected.set(path, { failure });
      }
    }
    return { plan, selected, places, invalid, invalidPlaces };
  }

  public importHandoffs(
    input: HandoffImportApplyInput,
    observation: HandoffImportObservation = this.observeHandoffImport(input),
  ): HandoffImportBatchResult {
    if ("answer" in observation) return observation.answer;
    const { plan, selected } = observation;
    const failures: HandoffImportFailure[] = [...observation.invalid];
    const positions = {
      imported: [] as number[][],
      skipped: [] as number[][],
      failures: observation.invalidPlaces.map((place) => [place]),
    };
    const itemByPath = new Map(plan.items.map((item) => [changedFileIdentity(item.sourcePath), item]));

    const imported: WorkSessionRecord[] = [];
    const skipped: HandoffImportPreviewItem[] = [];
    // One transaction for the batch: a call that throws stored nothing of it. Five hundred of the longest kept (200,000
    // characters each) held the write lock for 3 to 4.5 seconds where measured; another writer waits for it for 5.
    const refused = writeFor(this.db, forFolder(plan.decision), UNDER_LOCK, () => {
      for (const [selectedPath, handoff] of selected) {
        const item = itemByPath.get(selectedPath);
        const places = [...observation.places.get(selectedPath)!];
        if (!item) {
          positions.failures.push(places);
          failures.push({
            sourcePath: selectedPath,
            reason: "source_not_found",
            detail: "The selected handoff was not found in the preview result.",
          });
          continue;
        }
        if (!handoff) {
          positions.skipped.push(places);
          skipped.push(item);
          continue;
        }

        try {
          if ("failure" in handoff) throw handoff.failure;
          const result = this.finalizeSession(handoff.input, handoff.context, handoff.observed);
          const handled = handledBefore(result);
          if (handled) {
            positions.skipped.push(places);
            skipped.push({ ...item, ...handled });
          } else if (result.outcome !== "finalized") {
            positions.failures.push(places);
            failures.push({
              sourcePath: item.sourcePath,
              reason: "import_failed",
              detail: result.reason,
            });
          } else {
            positions.imported.push(places);
            imported.push(result.session);
          }
        } catch (error) {
          // The environment's error is the batch's, not this file's.
          if (isDatabaseEnvironmentError(error)) throw error;
          positions.failures.push(places);
          failures.push({
            sourcePath: item.sourcePath,
            reason: "import_failed",
            detail: error instanceof Error ? error.message : "The handoff could not be imported.",
          });
        }
      }
    });
    if (refused) return refused;

    return {
      outcome: "imported",
      project: plan.preview.project,
      selectedCount: input.sourcePaths.length,
      imported,
      skipped,
      failures,
      positions,
    };
  }

  public getRelatedWork(sessionId: string): RelatedWorkResult {
    return new RelatedWorkService(this.db, { readOnly: this.readOnly }).get(sessionId);
  }

  public getReport(options: ReportReadOptions): ReportQueryResult {
    this.hotspots.catchUp(this.readOnly);
    return this.readReport(options).report;
  }

  protected readReport(
    options: ReportReadOptions,
  ): ReturnType<ReportReadService["readReport"]> & { hotspots?: readonly Hotspot[] } {
    return runReadTransaction(this.db, () => {
      const read = this.reportReader.readReport(options);
      const { report, range, risks = [] } = read;
      if (report.outcome !== "report") return { report };
      const { language } = options;
      return { ...read, ...this.withHotspotRisks(reportInLanguage(report, risks, language), range, language) };
    });
  }

  /**
   * `report` with the period's hotspots among its risks, counted from its finished Sessions as its totals are, in the
   * caller's read transaction, after it tried to catch the path index up. While the index is not current the report says
   * so; unreadable, it adds no hotspot risk.
   */
  private withHotspotRisks(
    report: WorkReport,
    range: HotspotOptions["range"],
    language: DisplayLanguage,
  ): { report: WorkReport; hotspots: readonly Hotspot[] } {
    const { items, completeness } = this.hotspots.hotspots(
      {
        projectId: report.project?.id,
        range,
        limit: REPORT_HOTSPOT_LIMIT,
        groupBy: "file",
        finishedOnly: true,
        outcomes: false,
      },
      new Map(report.projects.map((project) => [project.projectId, project.projectName])),
    );
    const hotspots = items.filter((hotspot) => hotspot.sessionCount >= REPORT_HOTSPOT_MIN_SESSIONS);
    const risks = hotspots.map((hotspot): ReportInsight => ({
      kind: "hotspot",
      ...REPORT_HOTSPOT_TEXT[language]({
        path: hotspot.path,
        sessions: hotspot.sessionCount,
        failed: hotspot.failedCount,
        notRun: hotspot.notRunCount,
      }),
      sourceSessionCount: hotspot.sessionCount,
      sourceSessionIds: hotspot.recentSessions.map((session) => session.id),
    }));
    return {
      report: {
        ...report,
        completeness: combineCompleteness(report.completeness, [completeness as ScanCompleteness]) as ScanCompleteness,
        risks: [...report.risks, ...risks],
      },
      hotspots,
    };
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
    // The first page's report reads hotspots, so it tries to catch the path index up before the transaction opens.
    if (options.cursor === undefined) this.hotspots.catchUp(this.readOnly);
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
    let evidenceRows: ReportEvidenceRows | undefined;
    if (options.cursor === undefined) {
      const period = this.reportReader.readReport(options);
      if (period.report.outcome !== "report") return period.report;
      ({ report } = this.withHotspotRisks(period.report, period.range, "zh-TW"));
      ({ evidenceRows } = period);
    }
    const filter = { evidenceKind: options.evidenceKind, evidenceQuery: options.evidenceQuery };
    const { from, to } = scope.range;
    const frame: ReportPageFrame = {
      query: {
        ...(options.from && options.to ? { from, to } : { period: options.period, date: from }),
        ...(scope.project ? { projectId: scope.project.id } : {}),
        ...(filter.evidenceKind ? { evidenceKind: filter.evidenceKind } : {}),
        ...(filter.evidenceQuery ? { evidenceQuery: filter.evidenceQuery } : {}),
      },
      ...(report ? { report } : {}),
    };
    // Each Session's sources are read once, whether a weight or the page reads them first.
    const sources = new Map<string, ReportSource>();
    const sourcesOf = (sessions: readonly WorkSessionRecord[]): ReportSource[] => {
      const missing = sessions.filter((session) => !sources.has(session.id));
      for (const source of reportSources(this.db, missing, evidenceRows, filter))
        sources.set(source.session.id, source);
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
                frame: () => budget.frame(frame),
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
      ...frame,
      sources: sourcesOf(page.items),
      completeness: page.completeness,
    };
  }

  public exportReport(options: {
    language: DisplayLanguage;
    period: ReportPeriod;
    date?: string;
    from?: string;
    to?: string;
    projectId?: string;
    timeZone?: string;
    format: ReportExportFormat;
    evidenceKind?: ReportEvidenceKind;
    evidenceQuery?: string;
  }): ReportExportResult {
    return runReadTransaction(this.db, () => this.reportReader.exportReport(options));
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
    if (options.cursor === undefined) this.hotspots.catchUp(this.readOnly);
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
    return this.readSessionList(options.query, () => this.sessions.list(options));
  }

  /** A list without dates has no range to refuse. */
  public listSessionsPage(query?: UndatedSessionListQuery): SessionListResult;
  public listSessionsPage(query: SessionListQuery): SessionListResult | CalendarRangeIssue;
  public listSessionsPage(query: SessionListQuery = {}): SessionListResult | CalendarRangeIssue {
    const options = sessionListOptions(query);
    // The total, the rows and the names of the page are one snapshot (see `listSessionsForAgent`).
    return isCalendarRangeIssue(options)
      ? options
      : this.readSessionList(options.query, () => this.sessions.listPage(options));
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
      : this.readSessionList(options.query, () => this.sessions.listByCursor(options, request));
  }

  /** The previous and next Session of one in the filtered list, and its place there, from one snapshot. */
  public getAdjacentSessions(
    query: Omit<SessionListQuery, "page" | "pageSize" | "limit" | "commitSha"> & { sessionId: string },
  ): AdjacentSessionsResult | CalendarRangeIssue {
    const { sessionId, ...filter } = query;
    const options = sessionListOptions(filter);
    return isCalendarRangeIssue(options)
      ? options
      : this.readSessionList(options.query, () => this.sessions.adjacent(sessionId, options));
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
  public getSessionById(sessionId: string): WorkSessionRecord | undefined {
    return this.sessions.getById(sessionId);
  }

  public updateSessionVerification(
    sessionId: string,
    verification: VerificationSummary,
    source: VerificationUpdateSource,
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

  public getKnowledgeCandidateContext(input: KnowledgeCandidateContextQuery): KnowledgeCandidateContextResult {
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
    return this.readScope.run(() => this.agentReviews.context(input));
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

  public linkSessions(input: LinkSessionsInput, source: VerificationUpdateSource): LinkSessionsResult {
    return this.sessionRecords.linkSessions(input, source);
  }

  private linkProblem(sessionId: string, relatedSessionId: string): LinkProblem | undefined {
    return this.sessionRecords.linkProblem(sessionId, relatedSessionId);
  }

  public listSessionLinks(input: { sessionId: string; cursor?: string; limit?: number }): SessionLinkPageResult {
    return this.sessionRecords.listSessionLinks(input);
  }

  private hasConfirmedChangedFilesForSession(sessionId: string): boolean {
    return this.sessionRecords.hasConfirmedChangedFilesForSession(sessionId);
  }

  public observeSessionMetadata(input: UpdateSessionMetadataInput): MetadataObservation {
    return this.sessionRecords.observeMetadata(input);
  }

  public updateSessionMetadata(
    input: UpdateSessionMetadataInput,
    observed?: MetadataObservation,
    source?: TextSource,
  ): UpdateSessionMetadataResult {
    return this.sessionRecords.updateSessionMetadata(input, observed, source);
  }

  public updateSessionSummary(
    input: UpdateSessionSummaryInput,
    source: TextSource = "agent",
  ): UpdateSessionSummaryResult {
    return this.sessionRecords.updateSessionSummary(input, source);
  }

  public updateSessionTitle(input: UpdateSessionTitleInput, source: TextSource = "agent"): UpdateSessionTitleResult {
    return this.sessionRecords.updateSessionTitle(input, source);
  }

  /** One save of a Session's text from an editor: every part given is stored, or none is. */
  public saveSessionEdits(input: SaveSessionEditsInput, source: TextSource): SaveSessionEditsResult {
    return this.sessionRecords.saveSessionEdits(input, source);
  }

  public updateSessionWorkSummary(
    input: UpdateSessionWorkSummaryInput,
    source: TextSource,
  ): UpdateSessionWorkSummaryResult {
    return this.sessionRecords.updateSessionWorkSummary(input, source);
  }

  /** The detail the Web reads; `sessionAgentReads` gives an Agent the same statuses in its own form. */
  public getSessionDetail(sessionId: string): SessionDetail | undefined {
    catchUpStaleness(this.db, this.readOnly);
    const detail = this.sessionRecords.getSessionDetail(sessionId);
    if (!detail) return undefined;
    const nextSteps = detail.session.workSummary?.nextSteps ?? [];
    return { ...detail, nextStepStatuses: this.outstandingItems.nextStepStatuses(sessionId, nextSteps) };
  }

  public listSessionDecisions(input: ListSessionDecisionsInput = {}): SessionDecisionListQueryResult {
    return this.sessionDecisionList.list(input);
  }

  /** The same list with each page cut by `budget`, without the waiting count. */
  public listSessionDecisionsForAgent({
    budget,
    ...input
  }: ListSessionDecisionsInput & {
    budget?: AnswerBudget<ListedSessionDecision, SessionDecisionListFrame>;
  }): SessionDecisionPageResult {
    return this.sessionDecisionList.page(input, budget);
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
    return this.outstandingCleanup.context(input, STORED_SESSIONS);
  }

  public getOutstandingCleanupContextForAgent(input: OutstandingCleanupContextQuery): AgentOutstandingCleanupResult {
    return this.outstandingCleanup.context(input, SOURCED_SESSIONS);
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
    source: Exclude<OutstandingItemEventSource, "migration">,
    seen?: OutstandingItemSeen,
  ): UpdateOutstandingItemStatusResult {
    return this.outstandingItems.updateStatus(itemId, status, source, seen);
  }

  public requestKnowledgePageUpdate(
    input: RequestKnowledgePageUpdateInput,
    source: "web" | "agent" = "agent",
  ): RequestKnowledgePageUpdateResult {
    return this.knowledgePages.requestUpdate(input, source);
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

  public setSessionVoid(input: SetSessionVoidInput): SetSessionVoidResult {
    return this.sessionRecords.setSessionVoid(input);
  }

  public getSessionVoidImpact(sessionId: string): SessionVoidImpactResult {
    return readSessionVoidImpact(
      this.db,
      {
        writeAdmission: (id) => this.sessionRecords.writeAdmission(id),
        getSessionById: (id) => this.getSessionById(id),
        pagesCitingSessions: (projectId, ids) => this.knowledgePages.pagesCitingSessions(projectId, ids),
      },
      sessionId,
    );
  }

  public setEvidenceVoid(input: SetEvidenceVoidInput): SetEvidenceVoidResult {
    return this.sessionRecords.setEvidenceVoid(input);
  }

  public recordKnowledge(
    input: RecordKnowledgeInput,
    actor: KnowledgeConventionActor,
    verdictId?: VerdictId,
  ): RecordKnowledgeResult {
    return this.knowledgeService.recordKnowledge(input, { actor, verdictId });
  }

  public updateKnowledge(
    input: UpdateKnowledgeInput,
    actor: KnowledgeConventionActor,
    verdictId?: VerdictId,
  ): UpdateKnowledgeResult {
    return this.knowledgeService.updateKnowledge(input, actor, verdictId);
  }

  public updateKnowledgeByPerson(input: UpdateKnowledgeByPersonInput): UpdateKnowledgeByPersonResult {
    return this.knowledgeService.updateKnowledgeByPerson(input);
  }

  public setKnowledgeConvention(input: SetKnowledgeConventionInput): SetKnowledgeConventionResult {
    return this.knowledgeService.setKnowledgeConvention(input);
  }

  public getKnowledgeFork(input: { projectRoot: string; knowledgeId: string }): KnowledgeForkQueryResult {
    return this.knowledgeService.getKnowledgeFork(input);
  }

  public keepKnowledgeFork(input: KeepKnowledgeForkInput): KeepKnowledgeForkResult {
    return this.knowledgeService.keepKnowledgeFork(input);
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

  /** The search that ranked the IDs has caught the paths up. */
  private trackedKnowledgeWithTrust(
    knowledgeIds: string[],
    scans: PendingCompleteness[],
  ): Map<string, KnowledgeRecord> {
    if (knowledgeIds.length === 0) return new Map();
    const rows = this.db
      .prepare(
        `SELECT ${knowledgeColumns("k")}, p.name AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = k.project_id
         WHERE p.status = 'tracked'`,
      )
      .all(idListJson(knowledgeIds)) as unknown as KnowledgeRow[];
    const trusted = this.knowledgeService.withKnowledgeTrustMany(rows.map(toKnowledge), scans);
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
      return refusal(decision, { sessionId: input.sessionId });
    }

    const kindResult = redactText(input.kind.trim());
    const referenceResult = redactText(input.reference.trim());
    const summaryResult = maskedSummary(input.summary);
    const redactions = combineRedactionSummaries(
      kindResult.redactions,
      referenceResult.redactions,
      summaryResult?.redactions ?? { total: 0, byKind: {} },
    );
    const kind = kindResult.value;
    const reference = referenceResult.value;
    const { sessionId } = input;
    // Read again: the Session or the project may have changed since the read above.
    const admit = (): Admission<
      { project: ProjectRecord; existing: EvidenceRow | undefined },
      AttachEvidenceResult
    > => {
      const session = this.db.prepare("SELECT voided_at FROM sessions WHERE id = ?").get(sessionId) as
        { voided_at: string | null } | undefined;
      if (!session) return { refused: { outcome: "not_found", sessionId } };
      const current = this.checkProjectById(row.project_id);
      if (!current.allowed) return { refused: refusal(current, { sessionId }) };
      const { project } = current;
      if (session.voided_at) {
        const reason = REASON_ZH.voidedTakesNoEvidence;
        const voided = { projectStatus: project.status, reason, cause: "session_voided" } as const;
        return { refused: refusal(voided, { sessionId }) };
      }
      const existing = this.db
        .prepare(
          `SELECT ${evidenceColumns("e")} FROM evidence e WHERE e.session_id = ? AND e.kind = ? AND e.reference = ?`,
        )
        .get(sessionId, kind, reference) as EvidenceRow | undefined;
      return { found: { project, existing } };
    };
    const summary = summaryResult?.value || undefined;
    const replay = ({ existing }: { existing: EvidenceRow | undefined }) =>
      existing && correctionOf(input, existing, summary) === undefined
        ? repeatedEvidence(existing, summary, redactions)
        : undefined;
    return writeAdmitted(this.db, admit, replay, ({ project, existing }): AttachEvidenceResult => {
      const correction = existing && correctionOf(input, existing, summary);
      if (existing && correction !== undefined) {
        const evidence = this.sessionRecords.correctVoidedEvidence(existing, correction, redactions);
        return { outcome: "evidence_attached", duplicate: false, evidence, redactions };
      }
      // A correction names a record that must be here: a new one under the reference would never merge with it.
      if (input.correctsVoidedAt !== undefined) {
        return {
          outcome: "idempotency_conflict",
          reason: REASON_ZH.evidenceNotHere,
        };
      }

      const evidence: EvidenceRecord = {
        id: randomUUID(),
        sessionId: input.sessionId,
        projectId: project.id,
        kind,
        reference,
        summary,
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
      this.sessionRecords.touchSession(evidence.sessionId, evidence.capturedAt);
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
    context: { base?: SeenHead } = {},
  ): ChangedFileObservationPlan | undefined {
    if (input.completedAt) return undefined;
    const decision = this.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) return undefined;
    const standing = locate(decision);
    // Git is asked only in a checkout the request is confirmed to name, and only its own git dir is believed.
    const scope = confirmedScope(standing);
    if (!scope) return undefined;
    const written = recordToWrite(this.db, decision.project.id, input.idempotencyKey);
    if (!written) return undefined;
    const { existing } = written;
    // The start's base is lent only to the folder it was taken in, on this machine and this database, and the one the
    // caller remembers only in the checkout it was read in and while the project's row still says what it said then.
    const lent = existing && this.lendsSegmentBase(existing.id, decision.project.id, existing.checkout, standing);
    const seen = this.seenHere(context.base, decision.project.id, standing);
    const remembered = seen?.stamp !== undefined && seen.stamp === standing.stamp ? seen.commitSha : undefined;
    const baseCommit = (lent ? readSegmentBase(this.db, existing.id)?.headCommit : undefined) ?? remembered;
    return planChangedFileObservation(scope, standing.root, input, baseCommit);
  }

  /**
   * lend(s, q) ⟺ confirmed(q) ∧ stored(s) ≠ NULL ∧ stored(s) = kind(C) ∧ segmentBase(s).local = local(q): the start's
   * HEAD is a base for this request only when it was observed in the checkout the request names, which no record of an
   * older version, of an import, of another checkout, of an unconfirmed start or of another database can say.
   */
  private lendsSegmentBase(sessionId: string, projectId: string, stored: string | null, standing: Standing): boolean {
    if (!isConfirmedLocation(standing.checkout) || stored === null || stored !== standing.checkout.label) return false;
    return this.startedIn(sessionId, projectId, standing);
  }

  /*
   * local(s) = local(c): the record was started in the checkout `standing` is. It is read from the segment base; the
   * baseline fingerprint holds the identity too, and a record that leaves in progress loses both (`deleteLocalFacts`).
   */
  private startedIn(sessionId: string, projectId: string, standing: Standing): boolean {
    const local = readSegmentBase(this.db, sessionId)?.local;
    return local !== undefined && local === localIdentityOf(this.db, projectId, standing);
  }

  /*
   *   seenHere(o, c) = o    o.commit ≠ ∅ ∧ o.place = local(c)
   *                  = ∅    otherwise
   *
   * The caller remembers a HEAD by its folder, and another checkout can stand there by now.
   */
  private seenHere(head: SeenHead | undefined, projectId: string, standing: Standing): SeenHead | undefined {
    return head?.commitSha !== undefined && head.place === localIdentityOf(this.db, projectId, standing)
      ? head
      : undefined;
  }

  /*
   *   Read(s, c) ⟹ (c = r(p) ∨ Decide(c) = Allowed(p))       and the decision answered is the one of c
   *
   * A folder other than the registered one is read only while the gate gives it to the project, and the write asks that
   * decision again (`atWrite`). In a folder that is not the project's no Git process is started and its HEAD is not read;
   * `locate` still reads the small files that tell what kind of checkout it is.
   */
  private recordFolder(projectId: string, checkout: string | null): RecordFolder {
    const registered = this.checkProjectById(projectId);
    if (!registered.allowed || !registered.project) return { decision: registered, readable: false };
    const { rootPath } = registered.project;
    const folder = folderOfRecord(rootPath, checkout, registered.grant?.checkoutRoot ?? null);
    if (folder === undefined || folder === rootPath)
      return { decision: registered, folder, readable: folder !== undefined };
    const own = this.checkProjectRoot(folder);
    return own.allowed && own.project?.id === projectId
      ? { decision: own, folder, readable: true }
      : { decision: registered, folder, readable: false };
  }

  /*
   *   Observe(s, c) ⟺ Read(s, c) ∧ local(s) = local(c)      the caller has asked Read; no local(s) equals nothing
   *
   * A checkout label is a name, not an identity, and a missing one says nothing of where the record was made: a worktree
   * can be removed and another added under its label, a project can be moved to another clone, and a correction of the
   * Git facts takes the label away. So the server observes the checkout of a record only with the proof the start left.
   * Without it the completion stores what the call sent, or nothing and why.
   */
  private observesRecord(
    session: { id: string; checkout: string | null },
    projectId: string,
    standing: Standing,
  ): boolean {
    return this.startedIn(session.id, projectId, standing);
  }

  /** Cheap and synchronous; the caller reads Git and files outside any write lock. */
  public prepareBaselineFingerprint(input: FinalizeSessionInput): BaselineFingerprintPlan | undefined {
    if (input.completedAt || !input.baselineChangedFiles?.length) return undefined;
    const decision = this.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) return undefined;
    const standing = locate(decision);
    const scope = confirmedScope(standing);
    if (!scope) return undefined;
    const rootPath = standing.root;
    const startRecord = input.verification?.status === "in_progress";
    if (!startRecord && !input.baselineReEditedFiles?.length) return undefined;
    const written = recordToWrite(this.db, decision.project.id, input.idempotencyKey);
    if (!written) return undefined;
    const { existing } = written;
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
    if (paths.length === 0) return undefined;
    return { scope, root: rootPath, identity: localIdentityOf(this.db, decision.project.id, standing), paths };
  }

  /** What HEAD shows in the confirmed checkout of `projectRoot` now, as one observation (the checkout, the commit and the branch together), with the identity of that checkout. */
  public observeHeadAt(projectRoot: string): SeenHead | undefined {
    return this.observeStart(projectRoot)?.head;
  }

  /** Where a request that starts work in `projectRoot` stands now, and the HEAD seen there; undefined for a folder of no tracked project. */
  public observeStart(projectRoot: string): StartObservation | undefined {
    const decision = this.checkProjectRoot(projectRoot);
    if (!decision.allowed || !decision.project) return undefined;
    // A start no record can be made of (an unconfirmed checkout) is not a base for anything.
    const standing = locate(decision);
    const scope = confirmedScope(standing);
    const head = scope && observeHead(scope);
    return {
      position: positionOf(standing, head),
      ...(head ? { head: { ...head, place: localIdentityOf(this.db, decision.project.id, standing) } } : {}),
    };
  }

  public observeFinalize(input: FinalizeSessionInput, context: FinalizeSessionContext = {}): FinalizeObservation {
    const decision = this.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return { answer: refusal(decision, { projectRoot: decision.canonicalRoot }) };
    }

    const project = decision.project;
    // ω: every observation reads the folder the request names, and where it stands in its repository.
    const standing = locate(decision);
    const paths = this.finalizePaths(input, standing.root);
    const text = this.finalizeText(input);
    // A selection the write refuses asks Git nothing.
    if ("reason" in text.selection) {
      return { answer: privateSelectionRejected("", input.idempotencyKey, text.selection.reason, "") };
    }
    const fingerprint = this.fingerprintOf(input, text);
    const capturedHandoff = this.captureHandoff(standing.root, input);
    // The call is one of three operations: it makes a new record, it completes a start record in place, or it repeats
    // a call already made. Only the first two store Git facts, and resolving a commit prefix asks the repository, whose
    // state today is not the state when the record was made. So a repeat is told before anything asks the repository
    // (outcome = replay ?? reject(request) ?? resolve(prefix) ?? write): a record that exists must answer as it did.
    // A key that is a question, or that another project holds, is a refusal, which the write transaction decides.
    const writes = this.callWrites(input.idempotencyKey, project.id, fingerprint);
    const completionGiven = Boolean(input.completedAt ?? context.inferredCompletedAt);
    const gitRead = !writes ? undefined : this.readGit(standing, input.git, completionGiven);
    return { decision, project, standing, paths, fingerprint, capturedHandoff, gitRead };
  }

  /** The default argument observes, so a caller outside a write transaction passes the request and context alone. */
  public finalizeSession(
    input: FinalizeSessionInput,
    context: FinalizeSessionContext = {},
    observed: FinalizeObservation = this.observeFinalize(input, context),
  ): FinalizeSessionResult {
    if ("answer" in observed) return observed.answer;
    const { decision, project, standing, fingerprint, gitRead, capturedHandoff } = observed;
    const root = standing.root;
    const { pathResolver, normalizedBaselineChangedFiles, claimedBaselineIdentities, rawChangedFileChanges } =
      observed.paths;
    const baselineChangedFileIdentities = new Set(normalizedBaselineChangedFiles.map(changedFileIdentity));
    // The completion time the call gives: the request's own, or the one the server infers for it.
    const given = input.completedAt ?? context.inferredCompletedAt;
    const startRecordInput = !given && input.verification?.status === "in_progress";
    const completingInput = !given && !startRecordInput;
    const normalizedDecisionInputs = normalizeWorkSummaryDecisions(input.workSummary?.decisions);
    const text = this.finalizeText(input);
    const { normalizedWorkSummary, selection, selectionItems } = text;
    // The observation answers a selection the write refuses.
    if ("reason" in selection) throw new Error("An invalid private selection reached the write.");
    let sanitizedTitle!: MaskedSessionText["title"];
    let sanitizedSummary!: MaskedSessionText["summary"];
    let sanitizedWorkSummary!: MaskedSessionText["workSummary"];
    let sanitizedVerification: MaskedSessionText["verification"];
    // Each event's summary and details are stored apart, so each is masked apart.
    const eventResults = (input.events ?? []).map((event) => redactFields(event));
    const sanitizedEvents = {
      value: eventResults.map((event) => event.value),
      redactions: combineRedactionSummaries(...eventResults.map((event) => event.redactions)),
    };
    const sanitizedHandoff = capturedHandoff ? maskedHandoff(capturedHandoff) : undefined;
    // Masked on entry, so a resent reference merges with the masked one already stored.
    const sanitizedProvenance = redactChangedFilesProvenance(input.changedFilesProvenance);
    const agentClient = redactCallerName(context.agentClient);
    const agentModel = redactCallerName(input.agentModel);
    let redactions!: ReturnType<typeof combineRedactionSummaries>;
    let privateTagWarnings: ReturnType<typeof privateTagWarningsOf>;
    const useSessionText = (masked: MaskedSessionText) => {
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
        sanitizedProvenance.redactions,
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
    let sessionId: string = randomUUID();
    const createdAt = nowIso();
    const completedAt = given ?? createdAt;
    const events = [
      ...sanitizedEvents.value,
      {
        type: "finalized" as const,
        summary: "Session finalized after closing handoff.",
      },
    ];

    // Git ran since the gate: whether the project still takes this write is asked before anything else.
    const admit = () => this.admitCall(decision, input.idempotencyKey, fingerprint);
    const replay = ({ read }: { read: StandingCall }) => this.repeatedCall(input, text, observed, read);
    const result = writeAdmitted(this.db, admit, replay, ({ holds, read: stored }): FinalizeSessionResult => {
      // Past those answers a record under the key is a start record, which this call completes in place.
      const rewritten = stored?.record;
      const asNew = this.maskSessionText(input, text, "new");
      const asUpdate = rewritten ? this.maskSessionText(input, text, { selected: selection.blocks }) : undefined;
      const startRecordStart =
        rewritten && rewritten.startedAt === undefined && !given && !input.startedAt
          ? {
              at: rewritten.completedAt < rewritten.createdAt ? rewritten.completedAt : rewritten.createdAt,
              tool: "start_record",
            }
          : undefined;
      const observedCandidate =
        given || input.startedAt
          ? undefined
          : earliestObservedStart(completedAt, context.observedStartedAt, startRecordStart);
      const resolvedStart = resolveStartedAtWithSource(input.startedAt, input.events, completedAt, observedCandidate);
      const asStored = asUpdate ?? asNew;
      useSessionText(asStored);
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
      // Git was read before this transaction. What it showed is stored only while the project's row still says what it
      // said then; otherwise the call is stored with what the Agent sent, as if Git could not be read. The commit the
      // repository could not confirm is refused here, after every answer the record's own state gives (outcome = replay
      // ?? idempotency_conflict ?? reject(request) ?? reject(git) ?? write): a call that raced a same-key call, or that
      // names a key another project holds, is answered as such even when git fails.
      let claim: SentGit | undefined;
      if (gitRead && input.git?.commitSha !== undefined) {
        const commit = commitInTransaction(gitRead.commit, input.git.commitSha, holds);
        if (!commit.ok) return commitRejected(commit.rejection);
        claim = { commitSha: commit.commitSha };
      }
      if (gitRead && input.git?.branch !== undefined) claim = { ...claim, branch: input.git.branch };
      const facts = gitRead && completionFacts(standing, claim, !given, () => holds(gitRead.head));
      const observedChanges = holds(context.observedChangedFileChanges);
      const capturedFingerprint = holds(context.baselineFingerprint);
      const rememberedHead = holds(this.seenHere(context.segmentBase?.head, project.id, standing));
      const segmentHead = rememberedHead ?? (facts ? facts.observed : undefined);

      const storedStartFingerprint = rewritten ? readBaselineFingerprint(this.db, rewritten.id) : undefined;
      const baselineReattribution: BaselineReattribution = completingInput
        ? resolveBaselineReattribution(this.db, {
            projectId: project.id,
            sessionId: rewritten?.id,
            baselineIdentities: baselineChangedFileIdentities,
            claimedIdentities: claimedBaselineIdentities,
            start: storedStartFingerprint,
            current: sanitizeBaselineFingerprint(capturedFingerprint, baselineChangedFileIdentities),
            now: createdAt,
            checkout: facts ? storedGitOf(facts).checkout : null,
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
          sanitizedProvenance.value,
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
        observedChanges,
        pathResolver,
      );
      const calledChangedFiles = observedApplication?.files ?? suppliedChangedFiles;
      const calledChangedFileChanges = observedApplication?.changes ?? normalizedChangedFileChanges;
      // A completion that leaves statuses or sources out does not clear what its start record holds for listed files.
      const calledIdentities = new Set(changedFilePathsFromChanges(calledChangedFileChanges).map(changedFileIdentity));
      const carried = carryStoredChanges(
        root,
        calledChangedFiles,
        rewritten && input.changedFileChanges === undefined ? rewritten.changedFileChanges : [],
        { covered: calledIdentities, excluded: excludedIdentities },
        pathResolver,
      );
      const normalizedChangedFiles = withStoredProvenance(
        carried.changedFiles,
        rewritten && input.changedFilesProvenance === undefined ? rewritten.changedFilesProvenance : [],
      );
      const storedChangedFileChanges = [...calledChangedFileChanges, ...carried.changes];
      const keptClient = agentClient?.value ?? rewritten?.agentClient;
      // A model is a fact about the client that reported it: another client's completion does not inherit it.
      const keptModel =
        agentModel?.value ?? (keptClient === rewritten?.agentClient ? rewritten?.agentModel : undefined);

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
        ...suppliedCompletedAtWarnings(given),
        ...(input.startedAt && input.startedAt > completedAt
          ? [startedAfterCompletedWarning(input.startedAt, completedAt)]
          : []),
        ...(lateStoredStart !== undefined && effectiveStart === undefined && lateStoredStart !== input.startedAt
          ? [startedAfterCompletedWarning(lateStoredStart, completedAt)]
          : []),
        ...segmentLengthWarnings(startedAtStored ?? undefined, completedAt),
      ];
      // A rewrite that leaves the record in progress, with a completion time or not, keeps what a start said of it.
      const staysInProgress = input.verification?.status === "in_progress";
      const preservesStartFingerprint = staysInProgress && storedStartFingerprint !== undefined;
      // The segment's start is kept only as the HEAD of a checkout the request is confirmed to name, with where that was.
      // claimed ⟺ a start record that is new, a commit that was observed in a checkout, and that checkout is the one the
      // request names; `ref` and `headCommit` are one observation, and `local` is the identity of the checkout named now.
      const claimedSegmentBase =
        startRecordInput &&
        !rewritten &&
        segmentHead?.commitSha !== undefined &&
        isCommitSha(segmentHead.commitSha) &&
        isConfirmedLocation(standing.checkout) &&
        standing.checkout.label === segmentHead.checkout
          ? {
              headCommit: segmentHead.commitSha,
              // The time belongs to the HEAD it was read with.
              observedAt: (rememberedHead && context.segmentBase?.observedAt) ?? createdAt,
              ref: segmentHead.checkout,
              local: localIdentityOf(this.db, project.id, standing),
            }
          : undefined;
      const preservesSegmentBase = staysInProgress && rewritten !== undefined;
      // Git facts are resolved only for a call that writes; a record that appeared after the question was asked has none.
      if (!facts) throw new Error("The record for this idempotencyKey changed while the call was made; send it again.");
      const storedGit = storedGitOf(facts);
      // Normalizing reorders and merges references, so the document to be stored is masked as well.
      const storedProvenance = redactStoredChangedFilesProvenance(normalizedChangedFiles.provenance);
      const writtenRedactions = combineRedactionSummaries(redactions, storedProvenance.redactions);
      // The text with nothing selected: an item is the row it was, and a field the text it was, by the words sent.
      const unhidden = this.unhiddenText(input, text, selection.blocks.size > 0, asStored);
      const { kept: replaced, marks, listUnread } = this.judgeFinalized(stored, unhidden, createdAt);
      const written: FinalizeLogEntry = {
        fingerprint,
        marks,
        redactions: writtenRedactions,
        warnings: privateTagWarnings,
        first: {
          gitOmitted: facts.omitted,
          handoffMaskedWhole: sanitizedHandoff?.maskedWhole,
          observedChanges: observedApplication?.applied.length,
          baseline:
            baselineChangedFileIdentities.size > 0
              ? {
                  excluded: baselineChangedFileIdentities.size - reattributedIdentities.size,
                  reattributed: reattributedIdentities.size,
                }
              : undefined,
          times: timestampWarnings,
        },
      };
      const sessionColumns = {
        title: sanitizedTitle.value,
        summary: sanitizedSummary.value,
        workSummary: JSON.stringify(sanitizedWorkSummary.value),
        completedAt,
        commitSha: storedGit.commitSha,
        gitBranch: storedGit.branch,
        checkout: storedGit.checkout,
        changedFiles: JSON.stringify(normalizedChangedFiles.files),
        changedFilesConfirmed: input.changedFiles !== undefined || normalizedChangedFiles.files.length > 0 ? 1 : 0,
        changedFilesProvenance: JSON.stringify(storedProvenance.value),
        changedFileChanges: JSON.stringify(storedChangedFileChanges),
        verification: sanitizedVerification ? JSON.stringify(sanitizedVerification.value) : null,
        startedAt: startedAtStored ?? null,
        redactionCount: writtenRedactions.total,
        agentClient: keptClient ?? null,
        agentModel: keptModel ?? null,
        externalSessionId: input.externalSessionId ?? rewritten?.externalSessionId ?? null,
        requestFingerprint: finalizeCellOf(written),
      };
      const dateContent = rewritten && holdSessionContent(this.db, rewritten.id);
      const checkGrown = beginFinalizeCheck(this.db, rewritten?.id, sessionColumns);
      let effects: SessionSideEffects = {};
      if (rewritten) {
        sessionId = rewritten.id;
        effects = noteReplacedText(this.db, sessionId, replaced, createdAt);
        this.db
          .prepare(
            `UPDATE sessions SET
               title = @title, summary = @summary, work_summary_json = @workSummary, completed_at = @completedAt,
               commit_sha = @commitSha, git_branch = @gitBranch, checkout = @checkout, changed_files_json = @changedFiles,
               changed_files_confirmed = @changedFilesConfirmed, changed_files_provenance_json = @changedFilesProvenance,
               changed_file_changes_json = @changedFileChanges, verification_json = @verification,
               started_at = @startedAt, updated_at = @updatedAt, redaction_count = @redactionCount,
               agent_client = @agentClient, agent_model = @agentModel, external_session_id = @externalSessionId,
               request_fingerprint = @requestFingerprint,
               ${receiptRevisionAssignment("voided_at IS NULL AND @becomesVisible = 1", "@completedAt", {
                 json: "@changedFiles",
                 confirmed: "@changedFilesConfirmed",
               })}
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
        deleteReplacedEvents(this.db, sessionId, keptEventFields);
        if (completes(rewritten.verification, sanitizedVerification?.value)) {
          // G as the record held it before the update above.
          const held = {
            commitSha: rewritten.commitSha ?? null,
            branch: rewritten.gitBranch ?? null,
            checkout: rewritten.checkout ?? null,
          };
          sessionCompleted(this.db, sessionId, held, facts, createdAt);
        }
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
        prepared(
          this.db,
          `INSERT INTO sessions (
               id, project_id, external_session_id, idempotency_key, title, summary,
               work_summary_json, status, execution_status, completed_at, created_at, commit_sha, git_branch, checkout,
               changed_files_json, changed_files_confirmed, changed_files_provenance_json, changed_file_changes_json, verification_json,
               started_at, updated_at, content_updated_at, redaction_count, agent_client, agent_model, receipt_revision,
               request_fingerprint
             ) VALUES (
               @id, @projectId, @externalSessionId, @idempotencyKey, @title, @summary,
               @workSummary, 'finalized', 'completed', @completedAt, @createdAt, @commitSha, @gitBranch, @checkout,
               @changedFiles, @changedFilesConfirmed, @changedFilesProvenance, @changedFileChanges, @verification,
               @startedAt, @createdAt, @createdAt, @redactionCount, @agentClient, @agentModel, ${NEXT_RECEIPT_REVISION_SQL},
               @requestFingerprint
             )`,
        ).run({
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
      // The copies the Session's other cells hold of the blocks a start record is completed without are hidden with them.
      const hidden = rewritten
        ? [...selection.blocks].flatMap(([field, blocks]) =>
            hiddenBlocks(field, selectionItems.get(field) ?? [], blocks),
          )
        : [];
      const asSent = normalizedWorkSummary && (unhidden.workSummary.value as typeof normalizedWorkSummary);
      const persistedDecisions: SessionDecisionDraft[] = sanitizedDecisionTexts.map((text, position) => ({
        text,
        origin: normalizedDecisionInputs[position]?.origin ?? "unspecified",
        ...(asSent ? { asSent: asSent.decisions[position] ?? text } : {}),
      }));
      const { retired } = replaceSessionDecisions(this.db, sessionId, project.id, persistedDecisions, {
        keepsLeftOut: keepsLeftOut(effects, listUnread),
      });
      const sanitizedNextSteps = normalizedWorkSummary
        ? (sanitizedWorkSummary.value as typeof normalizedWorkSummary).nextSteps
        : [];
      const items = this.outstandingItems.transitionForFinalize(input, project.id, sessionId, completedAt);
      const {
        gained,
        unlisted,
        summary: listed,
      } = this.outstandingItems.syncForSessionInTransaction(
        sessionId,
        project.id,
        sanitizedNextSteps,
        "agent",
        sessionId,
        completedAt,
        asSent?.nextSteps,
        listUnread,
      );
      storeDecisionsLeft(this.db, sessionId, { gained, source: "agent", at: completedAt }, normalizedDecisionInputs);
      const notNeeded = this.outstandingItems.notNeededByActorSession(sessionId);

      const startedAtEvents =
        effectiveStart?.source === "server_observed" && observedCandidate?.at === effectiveStart.value
          ? [
              ...events,
              serverFact({
                type: "note" as const,
                summary:
                  observedCandidate.tool === "start_record"
                    ? "開始時間取自開工記錄的保存時間（Agent 未回報 startedAt）。"
                    : `開始時間取自 MCP 伺服器觀察：上次保存後此連線第一次呼叫 ${observedCandidate.tool} 的時間（Agent 未回報 startedAt）。`,
                details: { field: "startedAt", source: "server_observed", tool: observedCandidate.tool },
                occurredAt: observedCandidate.at,
              }),
            ]
          : events;
      const observedEvents = observedApplication
        ? [
            ...startedAtEvents,
            serverFact({ type: "note" as const, ...observedChangedFileChangesNote(observedApplication) }),
          ]
        : startedAtEvents;
      const startFingerprint =
        startRecordInput && !preservesStartFingerprint
          ? sanitizeBaselineFingerprint(capturedFingerprint, baselineChangedFileIdentities)
          : undefined;
      const storedEvents = [
        ...observedEvents,
        ...(startFingerprint ? [baselineFingerprintNote(startFingerprint)] : []),
        ...(claimedSegmentBase ? [segmentBaseNote(claimedSegmentBase)] : []),
        // Σ_start' = Σ_start ?? obs, and only a start record can make it: where the work began, as observed.
        ...(startRecordInput &&
        facts.observed !== undefined &&
        !(rewritten && mayHoldServerFact(this.db, rewritten.id, START_SOURCE_FIELD))
          ? [startSourceNote(facts.observed, createdAt)]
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
      // An Agent's events and the server's facts are written by one function, which marks a fact as the server's.
      storedEvents.forEach((event, index) => insertEvent(this.db, sessionId, event, completedAt, `events[${index}]`));

      if (capturedHandoff && sanitizedHandoff) {
        if (rewritten) {
          this.db.prepare("DELETE FROM raw_snapshots WHERE session_id = ? AND kind = 'handoff'").run(sessionId);
        }
        prepared(
          this.db,
          `INSERT INTO raw_snapshots (id, session_id, project_id, kind, source_path, content, captured_at)
             VALUES (@id, @sessionId, @projectId, 'handoff', @sourcePath, @content, @capturedAt)`,
        ).run({
          id: randomUUID(),
          sessionId,
          projectId: project.id,
          sourcePath: capturedHandoff.sourcePath ?? null,
          content: sanitizedHandoff.value,
          capturedAt: createdAt,
        });
      }

      prepared(this.db, "UPDATE projects SET last_ingested_at = ?, updated_at = ? WHERE id = ?").run(
        createdAt,
        createdAt,
        project.id,
      );

      const links = linksToWrite(input).flatMap(({ id, relation, position }): RefusedLink[] => {
        const refusal =
          this.linkProblem(sessionId, id) ??
          // The pair's row stays as it is, so what a person decided does, a removal too.
          linkRefusal(
            this.sessionRecords.linkFromFinalize(sessionId, { id, relation }, createdAt),
            sessionId,
            relation,
          );
        return refusal ? [refusedLink(position, refusal)] : [];
      });

      const knowledgeFeedback = this.applyKnowledgeFeedback(project.id, sessionId, completedAt, input);
      // A start record rewritten in place holds the diagrams of this request, as a new record of it would.
      const diagramRedactions =
        input.diagrams &&
        (rewritten
          ? this.diagrams.replaceWithFinalize(sessionId, project.id, input.diagrams, createdAt)
          : this.diagrams.attachWithFinalize(sessionId, project.id, input.idempotencyKey, input.diagrams, createdAt));

      const pages = this.knowledgePages.acknowledgeMaintenance(
        project.id,
        sessionId,
        input.maintainedKnowledgePages ?? [],
      );
      hideSessionCopies(this.db, sessionId, hidden);
      checkGrown(sessionId, hidden.length > 0);
      dateContent?.(createdAt);
      const entry = this.keepFirstWrite(sessionId, written, {
        ...written,
        marks: hidden.length > 0 ? undefined : marks,
        ...effects,
        ...keptUnlisted(listUnread, unlisted, retired),
        redactions: diagramRedactions
          ? combineRedactionSummaries(writtenRedactions, diagramRedactions)
          : writtenRedactions,
        first: {
          ...written.first,
          ...listFacts(input, {
            links,
            items,
            notNeeded,
            held: listed.held,
            heldForReview: listed.heldForReview,
            knowledge: knowledgeFeedback,
            pages,
          }),
        },
      });
      const session = this.sessions.getById(sessionId);
      if (!session) {
        throw new Error("Session was inserted but could not be loaded.");
      }

      return {
        outcome: "finalized",
        duplicate: false,
        session,
        ...placementOf(standing, session.checkout),
        ...(decision.member ? { attributed: true as const } : {}),
        ...firstWriteAnswer(input, entry, session, undefined, { startedAtSource: effectiveStart?.source }),
        verificationFollowUp: getVerificationFollowUp(session),
        changedFilesFollowUp: input.changedFiles === undefined ? getChangedFilesFollowUp(session) : undefined,
        ...changedFileChangesFollowUpEntry(session),
        workSummaryFollowUp: getWorkSummaryFollowUp(session),
        ...decisionQuestions(this.db, sessionId, {
          entries: input.workSummary?.decisions,
          words: session.workSummary?.decisions,
          changedFiles: session.changedFiles,
        }),
      };
    });
    if (result.outcome === "finalized") {
      const { session } = result;
      const nextStepsWarnings = findTransientNextSteps(session.workSummary?.nextSteps ?? []);
      if (nextStepsWarnings) result.nextStepsWarnings = nextStepsWarnings;
      const verificationGapsHint = findVerificationGapsHint(session);
      if (verificationGapsHint) result.verificationGapsHint = verificationGapsHint;
      // Read-only reminders after the commit, outside the write lock; a failed lookup only omits its reminder. The
      // answer does not tell "none" from "could not be looked up": the write stands either way, and a reminder is a
      // function of the committed rows, so the same request sent again with its idempotencyKey (a duplicate, which
      // writes no fact; derived data is caught up at most once) looks them up again.
      runAfterImmediateTransaction(this.db, () => {
        try {
          if (somePageWaits(this.knowledgePageList, session.projectId))
            result.knowledgePageMaintenanceHint = PAGE_WAITS_HINT;
        } catch {
          delete result.knowledgePageMaintenanceHint;
        }
        let continuedIds: string[] = [];
        try {
          const linkedIds = this.namedAndLinked(session.id, input);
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
                changedFiles: session.changedFiles,
                project: { name: project.name, rootPath: project.rootPath },
              })
            : { hints: [], total: 0, truncated: false };
          if (knowledgeToReview.total > 0) {
            result.knowledgeToReview = knowledgeToReview.hints;
            result.knowledgeToReviewTotal = knowledgeToReview.total;
          }
          if (knowledgeToReview.truncated) result.knowledgeToReviewTruncated = true;
        } catch {
          delete result.knowledgeToReview;
          delete result.knowledgeToReviewTotal;
          delete result.knowledgeToReviewTruncated;
        }
        try {
          // A backfill saves work from an earlier conversation, so this Agent's recent reads did not serve it.
          const unreportedKnowledge =
            !given && session.startedAt && session.agentClient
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

  /** The default argument observes, as `finalizeSession` does; a caller that remembers the HEAD passes the observation it made. */
  public getContextForAgent(
    projectRoot?: string,
    focus: ContextFocus = {},
    start: StartObservation | undefined = projectRoot === undefined ? undefined : this.observeStart(projectRoot),
  ): AgentContextQueryResult {
    return this.contextRecallService.getContextForAgent(projectRoot, focus, start?.position);
  }

  /** Where each Session was made, for the rows of an answer that hold no more of it than its id. */
  public sessionSources(): SessionSources {
    return new SessionSources(this.db);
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
      ...(project ? { project: projectAsAsked(project, decision) } : {}),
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
    catchUpStaleness(this.db, this.readOnly);
    return this.sessionAgentReads.read(query);
  }

  /**
   * The Agent's Session list, by cursor only: display order, the exact total beside the first page,
   * `completeness.nextCursor` continues. A scoped read names its project once; with `budget`, each page is the longest
   * prefix that fits the answer.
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
    return this.readSessionList(input.q, () => this.readSessionsForAgent(input));
  }

  /**
   * One read transaction of a Sessions list. With words to search, the index first takes the changes that are queued, so
   * that few Sessions are left to the substring predicate; the answer is the same without it.
   */
  private readSessionList<T>(query: string | undefined, read: () => T): T {
    if (query) catchUpForRead(this.db, [{ projection: SESSION_TEXT }], { readOnly: this.readOnly });
    return runReadTransaction(this.db, read);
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
      searched: "capped",
      counted: true,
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
    if (result.outcome !== "sessions") return result;
    return { ...result, ...(project ? { project } : {}) };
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
      openItems: input.openItems,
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
    // Everything but the two names of the scope is passed on as given: a field added to the input cannot be left behind.
    const { projectRoot: _projectRoot, projectId: _projectId, ...request } = input;
    return this.reportSynthesis.createRequestFor(scope.write, {
      ...request,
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
    return this.metadataBackfillService.createRequestFor(scope.write, input.idempotencyKey);
  }

  /** A cursor read answers with the list it continues: the next page of the Session's links alone. */
  private readSessionLinksForAgent(sessionId: string, cursor: string): SessionAgentReadResult {
    const session = this.getSessionById(sessionId);
    if (!session) return { outcome: "not_found", sessionId, reason: "Session does not exist." };
    const decision = this.checkProjectById(session.projectId);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { sessionId });
    }
    const page = this.sessionRecords.listSessionLinks({ sessionId, cursor });
    if (!("items" in page)) return page;
    return { ...page, items: this.sessionSources().mark(page.items, (link) => link.sessionId) };
  }

  private resolveTrackedScope(scope: TrackedScopeInput):
    | {
        projectId?: string;
        project?: ProjectRecord;
        write: WriteScope<{ projectId: string } | { projectRoot: string }>;
      }
    | SkippedResult
    | ProjectIdSkippedResult {
    if (scope.projectRoot) {
      const decision = this.checkProjectRoot(scope.projectRoot);
      if (!decision.allowed || !decision.project) {
        return skippedByRoot(decision);
      }
      if (scope.projectId && scope.projectId !== decision.project.id) {
        return refusal(
          { projectStatus: decision.projectStatus, reason: "projectRoot and projectId refer to different projects." },
          { projectId: scope.projectId },
        );
      }
      return { projectId: decision.project.id, project: decision.project, write: forFolder(decision) };
    }
    if (scope.projectId) {
      const decision = this.checkProjectById(scope.projectId);
      if (!decision.allowed || !decision.project) {
        return skippedByProjectId(scope.projectId, decision);
      }
      return { projectId: decision.project.id, project: decision.project, write: forProject(decision) };
    }
    return { write: EVERY_PROJECT };
  }

  private finalizePaths(input: FinalizeSessionInput, root: string): FinalizePaths {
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
    return { pathResolver, normalizedBaselineChangedFiles, claimedBaselineIdentities, rawChangedFileChanges };
  }

  private finalizeText(input: FinalizeSessionInput): FinalizeText {
    const normalizedWorkSummary = normalizeWorkSummarySections(input.workSummary);
    // The text each field the call sends will hold is the text sent, so whether each selected range is one whole
    // block is read off the request alone; the revision it was made against is read inside the transaction.
    const selectionItems = new Map<PrivateSelectionField, string[]>([
      ["title", [input.title]],
      ["summary", [input.summary]],
      ...(normalizedWorkSummary
        ? (Object.entries(normalizedWorkSummary) as Array<[keyof WorkSummarySections, string[]]>).map(
            ([key, items]) => [`workSummary.${key}`, items] as [PrivateSelectionField, string[]],
          )
        : []),
      ...(input.verification?.summary !== undefined
        ? ([["verification.summary", [input.verification.summary]]] as Array<[PrivateSelectionField, string[]]>)
        : []),
      ...(input.verification?.gaps !== undefined
        ? ([["verification.gaps", input.verification.gaps]] as Array<[PrivateSelectionField, string[]]>)
        : []),
    ]);
    const texts = new Map([...selectionItems].map(([field, items]) => [field, listTextOf(items)]));
    return { normalizedWorkSummary, selection: selectedBlocks(input.privateSelection, texts), selectionItems };
  }

  /**
   * The Session's own text as this call stores it. A record the call makes is new text: every field, and every list
   * as one text, is authorised whole. A start record the call completes in place is sent whole in place of what it
   * held: nothing is authorised but the blocks selected. Which of the two the call is, the transaction below reads.
   */
  private maskSessionText(
    input: FinalizeSessionInput,
    { normalizedWorkSummary }: FinalizeText,
    write: "new" | { selected: SelectedByField },
  ) {
    const verificationShape = storedShape("sessions", "verification_json");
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
  }

  /**
   * continuedOutstandingItems = pending(L), L = the ids the request names as links ∩ the ids a live link joins to the
   * Session, either way; in the request's order. The writing call and a repeat of it read L the same way.
   */
  private namedAndLinked(sessionId: string, request: FinalizeSessionInput): string[] {
    const named = linksToWrite(request).map(({ id }) => id);
    if (named.length === 0) return [];
    const linked = pairedLinks(this.db, JSON.stringify([sessionId]), JSON.stringify(named));
    const joined = new Set(linked.map((link) => link.cited_id));
    return named.filter((id) => joined.has(id));
  }

  /** Reads how what the first call left out stands now; nothing left out, nothing read. */
  private leftOutNow(input: FinalizeSessionInput, entry: FinalizeLogEntry, record: WorkSessionRecord): LeftOutNow {
    const { resolved, superseded, links, knowledge, conventions, pages } = leftOut(input, entry.first, record);
    const items = this.outstandingItems.explainRejections(record.projectId, {
      unresolvedIds: resolved.ids,
      unsupersededIds: superseded.ids,
      ambiguous: new Set(),
      // Asked as if there were next steps, so that a closed item is told as closed; the answer adds the lack of them.
      nextStepsLack: undefined,
      actorSessionId: record.id,
    });
    return {
      items,
      nextStepsLack: nextStepsLackOf(record.workSummary?.nextSteps, record),
      links: this.linksLeftOutNow(record.id, links),
      knowledge: this.knowledgeService.namedKnowledge(
        record.projectId,
        record.id,
        [...knowledge, ...conventions].map(({ id }) => id),
      ),
      unreadablePages: this.knowledgePages.unreadablePages(record.projectId, pages),
    };
  }

  private linksLeftOutNow(sessionId: string, links: ReadonlyArray<Pick<RequestedLink, "id" | "relation">>) {
    const done = new Set<string>();
    const blocked = new Map<string, FinalizeLinkRefusal>();
    for (const { id, relation } of links) {
      const kept = readPairLink(this.db, sessionId, id);
      const standing = kept && linkRefusal(kept, sessionId, relation);
      const problem = this.linkProblem(sessionId, id);
      if (kept && !standing) done.add(id);
      else if (problem) blocked.set(id, { code: problem.code });
      else if (standing) blocked.set(id, standing);
    }
    return { done, blocked };
  }

  private unhiddenText(input: FinalizeSessionInput, text: FinalizeText, hides: boolean, asStored: MaskedSessionText) {
    return hides ? this.maskSessionText(input, text, { selected: new Map() }) : asStored;
  }

  /**
   * Inside the write, which stores the record whole: what a finalize replaces of the record it completes, its values
   * nobody can read kept as events, and the marks of its text (`replaced-text.ts`). `text` is as
   * the call would store it with nothing hidden.
   */
  private judgeFinalized(stored: StandingCall, text: MaskedSessionText, at: string) {
    const rewritten = stored?.record;
    const unreadable = rewritten && keepUnreadable(this.db, rewritten.id, SESSION_CELL_FIELDS, "agent", at);
    const changes = [
      { field: "title", previous: rewritten?.title, next: text.title.value },
      { field: "summary", previous: rewritten?.summary, next: text.summary.value },
      ...overUnreadable(
        sectionChanges(rewritten?.workSummary, text.workSummary.value as Partial<WorkSummarySections>),
        unreadable?.get("workSummary"),
      ),
      ...overUnreadable(
        verificationChange(rewritten?.verification, text.verification?.value),
        unreadable?.get("verification"),
      ),
    ];
    const judged = judgeText(stored ? textMarksIn(stored.row) : {}, changes, "agent");
    return { ...judged, listUnread: unreadable?.has("workSummary") ?? false };
  }

  /**
   * Completes the entry the Session's row was written with, once the outcomes of its lists are known, and gives it back
   * as a repeat will read it. With more to say it writes that one cell again, which also takes a change sequence
   * number; otherwise it writes nothing.
   */
  private keepFirstWrite(sessionId: string, written: FinalizeLogEntry, entry: FinalizeLogEntry): FinalizeLogEntry {
    const cell = finalizeCellOf(entry);
    if (cell !== finalizeCellOf(written)) {
      prepared(this.db, "UPDATE sessions SET request_fingerprint = ? WHERE id = ?").run(cell, sessionId);
    }
    return readFinalizeCell(cell).entry!;
  }

  /** The project asked and the call's key read, under the write's lock: a key that is a question is refused there. */
  private admitCall(
    decision: AllowedDecision,
    idempotencyKey: string,
    fingerprint: string,
  ): Admission<
    { readonly holds: Holds; readonly read: StandingCall },
    SkippedResult | FinalizeIdempotencyConflictResult
  > {
    const gate = admitting(this.db, forFolder(decision), () =>
      meaningOfKey(this.db, decision.project.id, idempotencyKey, fingerprint),
    );
    if ("refused" in gate) return gate;
    const { holds, read: meant } = gate.found;
    if (!meant) return { found: { holds, read: undefined } };
    if ("question" in meant) return { refused: keyQuestionAnswer(idempotencyKey, meant.question) };
    return { found: { holds, read: this.sessions.getByIdWithCall(meant.id) } };
  }

  /** Whether the call makes a record or completes a start record, as the database says before the write. */
  private callWrites(idempotencyKey: string, projectId: string, fingerprint: string): boolean {
    const meant = meaningOfKey(this.db, projectId, idempotencyKey, fingerprint);
    if (!meant) return true;
    if ("question" in meant) return false;
    return this.callVerdict(fingerprint, this.sessions.storedCallOf(meant.id)) === "rewrite";
  }

  /** What the request of a handoff file is to the record already imported from it. */
  private handoffVerdict(
    input: FinalizeSessionInput,
    stored: { fingerprint: string; verification?: { status?: unknown } },
  ) {
    const text = this.finalizeText(input);
    return this.callVerdict(this.fingerprintOf(input, text), stored);
  }

  /**
   * What the record under the key already answers: the call is one it stored, or another one the key cannot hold;
   * undefined when it makes a new record or completes a start record. It writes nothing.
   */
  private repeatedCall(
    input: FinalizeSessionInput,
    text: FinalizeText,
    { decision, project, standing, fingerprint }: Exclude<FinalizeObservation, { answer: unknown }>,
    stored: StandingCall,
  ): FinalizeSessionResult | undefined {
    if (!stored) {
      if (!this.sessions.keyHeldByOtherProject(input.idempotencyKey, project.id)) return undefined;
      // The column is unique across projects: say the key is taken, and nothing about whose it is.
      return {
        outcome: "idempotency_conflict",
        idempotencyKey: input.idempotencyKey,
        reason: REASON_ZH.keyHeldByOtherRecord,
      };
    }
    const { record: existing, entry } = stored;
    const verdict = this.callVerdict(fingerprint, {
      fingerprint: stored.fingerprint,
      verification: existing.verification,
    });
    if (verdict === "rewrite") return undefined;
    if (verdict === "differs") {
      // A start record is completed in place, and nobody can tell whether this is one.
      const unreadable = existing.unreadable?.includes("verification") === true;
      const unconfirmed = unreadable || stored.fingerprint === null;
      return {
        outcome: "idempotency_conflict",
        idempotencyKey: input.idempotencyKey,
        sessionId: existing.id,
        existingSummary: existing.summary,
        ...(unconfirmed ? { cause: "unconfirmed" as const } : {}),
        reason: REASON_ZH[unreadable ? "finalizeUnreadable" : unconfirmed ? "finalizeUnconfirmed" : "finalizeDiffers"],
        // That tool replaces the summary: an unconfirmed record may hold a later correction of it.
        ...(unconfirmed || this.sameSummaryText(input, text, existing.summary)
          ? {}
          : { suggestedTool: "work_update_session_summary" as const }),
      };
    }
    return {
      outcome: "finalized",
      duplicate: true,
      session: existing,
      ...placementOf(standing, existing.checkout),
      ...(decision.member ? { attributed: true as const } : {}),
      ...firstWriteAnswer(input, entry!, existing, this.leftOutNow(input, entry!, existing)),
      verificationFollowUp: getVerificationFollowUp(existing),
      ...(this.hasConfirmedChangedFilesForSession(existing.id)
        ? {}
        : { changedFilesFollowUp: getChangedFilesFollowUp(existing) }),
      ...changedFileChangesFollowUpEntry(existing),
      workSummaryFollowUp: getWorkSummaryFollowUp(existing),
      ...decisionQuestions(this.db, existing.id, {
        entries: input.workSummary?.decisions,
        words: (this.maskedAsSent(input, text).workSummary.value as Partial<WorkSummarySections>).decisions,
        changedFiles: existing.changedFiles,
      }),
    };
  }

  /**
   * What this call is to the record stored under its key. The observation and the write ask the same function, each
   * with the row it read and the one print of the request:
   *
   *   absent   there is no record: a new one is made
   *   replay   the record was written from this request: it answers, and nothing is written
   *   rewrite  a start record and another request: rewritten in place
   *   differs  a completed record not proven to be from this request: refused, so a late retry never downgrades it
   *
   * Only an equal print proves a replay. A record without a print (completed before requests were printed, or imported)
   * proves none, whatever fields look alike. Only absent and rewrite store Git facts, so only they ask Git.
   */
  private callVerdict(
    fingerprint: string,
    stored: { fingerprint: string | null; verification?: { status?: unknown } } | undefined,
  ): "absent" | "rewrite" | "replay" | "differs" {
    if (!stored) return "absent";
    if (stored.fingerprint === fingerprint) return "replay";
    if (stored.verification?.status === "in_progress") return "rewrite";
    return "differs";
  }

  /** The text of the request masked as the request itself names: by its selection, or as new text. */
  private maskedAsSent(input: FinalizeSessionInput, text: FinalizeText) {
    if ("reason" in text.selection) throw new Error("A refused selection says nothing of what is masked.");
    return this.maskSessionText(input, text, input.privateSelection ? { selected: text.selection.blocks } : "new");
  }

  /** The print of the request, its text as `maskedAsSent` gives it. */
  private fingerprintOf(input: FinalizeSessionInput, text: FinalizeText): string {
    const masked = this.maskedAsSent(input, text);
    return finalizeFingerprint(input, {
      title: masked.title.value,
      summary: masked.summary.value,
      workSummary: masked.workSummary.value,
      verification: masked.verification?.value,
      decisions: normalizeWorkSummaryDecisions(input.workSummary?.decisions),
    });
  }

  /** The masking of this call whose summary is the stored one: as a new record stores it, or as a rewrite does. */
  private sameSummaryText(
    input: FinalizeSessionInput,
    text: FinalizeText,
    summary: string,
  ): MaskedSessionText | undefined {
    const asNew = this.maskSessionText(input, text, "new");
    if (asNew.summary.value.trim() === summary) return asNew;
    if ("reason" in text.selection) return undefined;
    const asUpdate = this.maskSessionText(input, text, { selected: text.selection.blocks });
    return asUpdate.summary.value.trim() === summary ? asUpdate : undefined;
  }

  private captureHandoff(projectRoot: string, input: FinalizeSessionInput): CapturedHandoff | undefined {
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
        content: sliceWholeCharacters(masked.value, 0, 200_000),
        sourcePath: input.handoffPath,
        redactions: masked.redactions,
        maskedWhole: masked.maskedWhole,
      };
    } catch {
      return undefined;
    }
  }

  /**
   * What a finalize reads from Git before its transaction, each value to be held inside it (`Held`):
   *
   *   Σ_done = obs ?? claim ?? ⊥
   *   obs    = what the checkout the request names shows (`confirmed`, and the record is not a backfill), with its kind
   *   claim  = what the request sent, a commit prefix resolved by the repository (`resolveCommit`); never a checkout
   *
   * so a claimed value is never taken for an observed one, and an observation outranks the claim (`completionFacts`,
   * asked inside the transaction). A request that sent a commit id the repository cannot confirm stores nothing, so HEAD
   * is not read for it.
   */
  private readGit(
    standing: Standing,
    sent: GitSummary | undefined,
    backfill: boolean,
  ): { commit?: CommitResolution; head?: HeadObservation } {
    const commit = sent?.commitSha === undefined ? undefined : resolveCommit(standing, sent.commitSha);
    if (commit && !commit.ok) return { commit };
    const scope = backfill ? undefined : confirmedScope(standing);
    return { commit, head: scope && observeHead(scope) };
  }
}

/** The whole store, for the App and the CLI. */
export class WorkIntelligenceStore extends AgentStore {
  private readonly projectDataTransfer = new ProjectDataTransferService(this.db, this.databasePath, this.backupOptions);
  private readonly reportPresentations = new ReportPresentationService(this.db, (id) =>
    this.reportSynthesis.getReportSummaryById(id),
  );
  private readonly reportLists = new ReportListReader(this.db, this.sessions, this.reportDecisions);
  private readonly projectLocationService = new ProjectLocationService(this.db, this.projects);
  private readonly projectGitSources = new ProjectGitSourceService(this.db, this.projects);
  private readonly projectDeletionService = new ProjectDeletionService(
    this.db,
    this.databasePath,
    this.backupOptions,
    this.searchIndex,
  );
  private readonly sessionDeletionService = new SessionDeletionService(this.db, this.databasePath, this.backupOptions, {
    cleanup: (requestId, at) => this.outstandingCleanup.settle(requestId, at),
    review: (requestId, at) => this.agentReviews.settle(requestId, at),
  });
  private readonly timelines = new TimelineRepository(this.db);
  private readonly activity = new ActivityRepository(this.db);
  private readonly knowledgePageDeletion = new KnowledgePageDeletionService(this.db, (projectId) =>
    this.checkProjectById(projectId),
  );
  private readonly threadTotals = new DataRevisionCache<number>(this.db);
  private readonly attention = new AttentionService(this.db, {
    checkProjectById: (id) => this.checkProjectById(id),
    refreshRequests: (kind, projectId) => {
      failStalledRequests(this.db, kind === "synthesis" ? SYNTHESIS_REQUESTS : BACKFILL_REQUESTS, { projectId });
    },
    readOnly: this.readOnly,
    doubt: this.knowledgeDoubt,
    pages: (revision, kept) => this.knowledgePages.remindersById(revision, kept),
    explainFailure: (error) => this.explainFailure(error),
  });

  public updateAttentionPreference(input: UpdateAttentionPreference): AttentionPreferenceResult {
    return this.attention.updatePreference(input);
  }

  public getAttention(query: AttentionQuery = {}): AttentionResult {
    return this.attention.list(query);
  }

  public getWaitingKnowledge(projectId?: string): WaitingKnowledgeResult {
    if (projectId) {
      const decision = this.checkProjectById(projectId);
      if (!decision.allowed) return refusal(decision, { projectId });
    }
    catchUpStaleness(this.db, this.readOnly);
    return readWaitingKnowledge(
      this.db,
      {
        doubt: this.knowledgeDoubt,
        countPendingDecisions: (id) => this.sessionDecisions.countPending(id),
        putAway: (kind, id) => this.attention.putAway(kind, id),
      },
      projectId,
    );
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

    return {
      trackedProjects: trackedProjects.count,
      activeProjects: activeProjects.count,
      finalizedSessions: finalizedSessions.count,
      recentSessions: this.listSessions({ limit: 6, trackedOnly: true }),
    };
  }

  /** The threads of `continues` links, newest latest member first. */
  public listThreads(
    input: { projectId?: string; q?: string; cursor?: string; limit?: number } = {},
  ): ThreadListResult {
    return readThreads(this.db, this.threadTotals, input);
  }

  public getThread(sessionId: string): ThreadResult {
    return readThread(this.db, sessionId);
  }

  public listThreadOwed(input: { sessionId: string; cursor?: string; limit?: number }): ThreadOwedPageResult {
    return readThreadOwed(this.db, input);
  }

  public listThreadSegment(input: {
    sessionId: string;
    after: string;
    before: string;
    cursor?: string;
    limit?: number;
  }): ThreadSegmentPageResult {
    return readThreadSegment(this.db, input);
  }

  /** Text search over the current version of every tracked project's Knowledge pages. */
  public searchKnowledgePages(query: KnowledgePageSearchQuery): KnowledgePageSearchResult {
    return searchKnowledgePages(this.db, query.q);
  }

  public listKnowledgePages(query: KnowledgePageListQuery = {}): KnowledgePageListResult {
    return this.knowledgePages.listPages(query);
  }

  /** The pages of tracked projects by their last save, without their text, with the totals of the whole scope. */
  public listKnowledgePagesByCursor(query: KnowledgePageCursorListQuery = {}): KnowledgePageCursorListResult {
    const { projectRoot, projectId, ...paging } = query;
    if (!projectRoot && !projectId) return this.knowledgePageList.page(undefined, paging);
    const decision = projectRoot ? this.checkProjectRoot(projectRoot) : this.checkProjectById(projectId!);
    return decision.allowed && decision.project
      ? this.knowledgePageList.page(decision.project.id, paging)
      : refusal(decision, { projectRoot: decision.canonicalRoot });
  }

  public answerKnowledgePageRequests(input: AnswerKnowledgePageRequestsInput): AnswerKnowledgePageRequestsResult {
    return this.knowledgePages.answerRequests(input);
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

  public getTimeline(query: TimelineQuery = {}): TimelineResult {
    // One project read: the scoped project from its policy check, otherwise the tracked set.
    let projects: ProjectRecord[];
    if (query.projectRoot || query.projectId) {
      const decision = query.projectRoot
        ? this.checkProjectRoot(query.projectRoot)
        : this.checkProjectById(query.projectId!);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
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
        return refusal(decision, { projectRoot: decision.canonicalRoot });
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
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      projectId = decision.project.id;
    }
    const range = resolveCalendarRange(query, readingZone(query.timeZone), CALENDAR_RANGE_RULES.open);
    if (isCalendarRangeIssue(range)) return range;
    const groupBy = query.groupBy ?? "file";
    const q = query.q?.trim() || undefined;
    const limit = Math.min(Math.max(query.limit ?? 20, 1), HOTSPOT_LIST_LIMIT);
    this.hotspots.catchUp(this.readOnly);
    const answer = runReadTransaction(this.db, () => this.hotspots.hotspots({ projectId, range, limit, groupBy, q }));
    return {
      outcome: "hotspots",
      groupBy,
      ...(range.from ? { from: range.from } : {}),
      ...(range.to ? { to: range.to } : {}),
      timeZone: range.timeZone,
      ...answer,
    };
  }

  public getHotspotSessions(query: HotspotSessionsQuery): HotspotSessionsResult {
    const range = resolveCalendarRange(query, readingZone(query.timeZone), CALENDAR_RANGE_RULES.open);
    if (isCalendarRangeIssue(range)) return range;
    const { path, cursor, limit } = query;
    this.hotspots.catchUp(this.readOnly);
    // Whether the project is tracked is read in the same snapshot as its Sessions.
    return runReadTransaction(this.db, (): HotspotSessionsResult => {
      const decision = this.checkProjectById(query.projectId);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      const answer = this.hotspots.sessions({ projectId: decision.project.id, path, range, cursor, limit });
      if ("outcome" in answer) return { outcome: "invalid_cursor", reason: answer.reason };
      return { outcome: "hotspot_sessions", ...answer };
    });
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

  /** Per projection, how many answers of this store said it was behind or being built. Runs no statement. */
  public passingAnswerCounts(): ReadonlyMap<ProjectionDefinition, number> {
    return passingAnswerCounts(this.db);
  }

  /** Whether an answer that waited for the projection can now be asked again. One statement. */
  public hasCaughtUp(projection: ProjectionDefinition): boolean {
    return hasCaughtUp(this.db, projection);
  }

  /** Whether a permanent deletion still owes the rewrite of the file (`finishOwedDeletion`). One statement. */
  public owesFileRewrite(): boolean {
    return !this.readOnly && owesFileRewrite(this.db);
  }

  /**
   * Finishes what an interrupted permanent deletion left; false when the file still owes its rewrite. O(size of the file)
   * on the calling thread, so a process that answers others asks another one for it.
   */
  public finishOwedDeletion(): boolean {
    return finishOwedDeletion(this.db, PROJECTIONS);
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

  public listImportHistory(): ProjectDataImportHistory {
    return readImportHistory(this.db);
  }

  public backupIfDue(now = new Date()): DatabaseBackupCreated | null {
    if (
      this.backupUnavailable() ||
      !isBackupDue(this.databasePath, this.backupOptions.directory, now, lineageOf(this.db))
    ) {
      return null;
    }
    return backupDatabase(this.db, this.databasePath, { ...this.backupOptions, kind: "automatic", now });
  }

  public pruneWorkSummaryUpdateHistory(now = new Date()): number {
    return this.sessionRecords.pruneWorkSummaryUpdateHistory(now);
  }

  public listProjects(): ProjectRecord[] {
    return this.projects.list();
  }

  public countProjects(): number {
    return this.projects.count();
  }

  /** Adds the project of a folder, or gives the one it has; the disk is read before the write starts. */
  public addProject(name: string, rootPath: string): ProjectRecord {
    return projectAtFolder(this.projects.list(), rootPath) ?? this.projects.add(name, rootPath);
  }

  public updateProject(projectId: string, update: ProjectUpdate): ProjectRecord | undefined {
    return this.projects.update(projectId, update);
  }

  public updateProjectLocation(projectId: string, rootPath: string, confirmedTrackedScope = false): ProjectRecord {
    return this.projectLocationService.updateLocation(projectId, rootPath, confirmedTrackedScope);
  }

  /** Every project with where its Git facts come from: for the user (REST), never for an Agent. */
  public listProjectsWithGitSource(): ProjectWithGitSource[] {
    return this.projectGitSources.list();
  }

  public setProjectCheckoutRoot(projectId: string, checkoutRoot: string | null): Promise<ProjectWithGitSource> {
    return this.projectGitSources.setCheckoutRoot(projectId, checkoutRoot);
  }

  public setProjectFollowWorktrees(projectId: string, followWorktrees: boolean): Promise<ProjectWithGitSource> {
    return this.projectGitSources.setFollowWorktrees(projectId, followWorktrees);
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

  public getProjectDeletionImpact(projectId: string): ProjectDeletionImpactResult {
    return this.projectDeletionService.getProjectDeletionImpact(projectId);
  }

  public getSessionDeletionImpact(sessionId: string): SessionDeletionImpactResult {
    return readSessionDeletionImpact(this.db, sessionId);
  }

  public listProjectDataCounts(): ProjectDataProjectCounts[] {
    return projectDataProjectCounts(this.db);
  }

  public previewProjectDataExport(scope: ProjectDataExportScope): ProjectDataExportPreview {
    return previewProjectDataExport(this.db, scope);
  }

  public exportProjectData(scope: ProjectDataExportScope): ProjectDataExport {
    return this.projectDataTransfer.export(scope);
  }

  public writeProjectDataExport(
    scope: ProjectDataExportScope,
    target: string,
    maxBytes?: number,
  ): ProjectDataExportResult {
    return this.projectDataTransfer.writeExport(scope, target, maxBytes);
  }

  public previewProjectDataImport(
    input: ProjectDataImportInput | ValidatedProjectDataImport,
    differencesDirectory?: string,
  ): ProjectDataImportPreview {
    return this.projectDataTransfer.preview(ValidatedProjectDataImport.from(input), differencesDirectory);
  }

  /** A page of the differences a preview left in the directory; undefined when the data here changed since. */
  public listImportDifferences(
    differencesDirectory: string,
    query: ImportDifferencesQuery,
  ): ImportDifferencesPage | undefined {
    return this.projectDataTransfer.differences(differencesDirectory, query);
  }

  public importProjectData(input: ProjectDataImportInput | ValidatedProjectDataImport): ProjectDataImportResult {
    return this.projectDataTransfer.import(ValidatedProjectDataImport.from(input));
  }

  /**
   * The report as the Web reads it: its numbers cover the period, and its lists go on with `getReportList`.
   * `knowledgeCounts`: also what the period did to Knowledge; only a reader that shows it pays for it.
   */
  public getReportPage({
    knowledgeCounts,
    ...options
  }: ReportReadOptions & { knowledgeCounts?: boolean }): ReportPageResult {
    this.hotspots.catchUp(this.readOnly);
    return runReadTransaction(this.db, () => {
      const { report, range, ...read } = this.readReport({ ...options, rows: "page" });
      if (report.outcome !== "report") return report;
      const scope = { range: range!, projectId: report.project?.id };
      const page = this.reportLists.page(report, scope, read);
      return knowledgeCounts
        ? { ...page, knowledge: this.reportReader.knowledgeCounts(scope.range, scope.projectId) }
        : page;
    });
  }

  /** The rows of one list of a report after `cursor`, or its first ones with their total. */
  public getReportList<Name extends ReportListName>(
    list: Name,
    options: Omit<ReportReadOptions, "language" | "rows"> & { cursor?: string },
  ): ReportListResult<Name> {
    return runReadTransaction(this.db, () => {
      const scope = this.reportReader.reportScope(options);
      if ("outcome" in scope) return scope;
      const { cursor, evidenceKind, evidenceQuery } = options;
      return this.reportLists.list(
        list,
        { range: scope.range, projectId: scope.project?.id },
        { cursor, evidenceKind, evidenceQuery },
      );
    });
  }

  public getReportPresentation(summaryId: string): ReportPresentation {
    return this.reportPresentations.get(summaryId);
  }

  public listReportPresentationHistory(input: {
    summaryId: string;
    cursor?: string;
    limit?: number;
  }): ReportPresentationHistoryResult {
    return this.reportPresentations.history(input);
  }

  public exportReportPresentation(input: {
    summaryId: string;
    revision: number;
    locale: "zh-TW" | "en-US";
  }): ReportPresentationExport {
    return this.reportPresentations.export(input);
  }

  public updateReportPresentation(input: {
    summaryId: string;
    expectedRevision: number;
    state: ReportPresentationState;
  }): ReportPresentation {
    return this.reportPresentations.update(input);
  }
}
