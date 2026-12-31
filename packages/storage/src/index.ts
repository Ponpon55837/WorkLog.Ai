export { AGENT_REVIEW_UNCHECKED_GUIDANCE } from "./agent-review-unchecked.js";
export { WIDEST_LATER_CHANGE_PENDING } from "./knowledge-staleness.js";
export {
  agentContextFrameLength,
  agentReportFrameLength,
  agentSourceWeight,
  toAgentReport,
  toAgentReportContext,
  toFullReport,
} from "./report-agent-view.js";
export { AttentionPreferenceError } from "./attention-service.js";
export { ReportPresentationError } from "./report-presentation-service.js";
export { AgentStore, WorkIntelligenceStore, type WorkIntelligenceStoreOptions } from "./store.js";
export type { FinalizeSessionContext, SeenHead, StartObservation, TrackedScopeInput } from "./store.js";
export { agentPageContext } from "./knowledge-page-agent-form.js";
export { sessionSource, withSource, type SessionSources, type Sourced } from "./session-source.js";
export {
  observeGitChangedFileChanges,
  type GitObservationDependencies,
  type GitObservationRequest,
  type GitObservedChanges,
} from "./git-change-observation.js";
export type { HeadObservation, ObservedCommit } from "./git-witness.js";
export type { ChangedFileObservationPlan } from "./changed-file-observation.js";
export {
  captureBaselineFingerprint,
  type BaselineFingerprint,
  type CapturedFingerprint,
  type BaselineFingerprintPath,
  type BaselineFingerprintPlan,
} from "./baseline-fingerprint.js";
export { isCommitSha, type ObservedStart } from "./session-record-codecs.js";
export { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";
export {
  inspectProjections,
  rebuildProjections,
  type ProjectionRebuildResult,
  type ProjectionStatus,
} from "./projector/maintenance.js";
export { PROJECTIONS } from "./projector/projections.js";
export { SWEEP_IDLE_MS } from "./projector/sweep.js";
export type { ProjectionDefinition } from "./projector/projector.js";
export {
  DatabaseRedactionError,
  redactDatabase,
  type DatabaseRedactionErrorCode,
  type DatabaseRedactionResult,
  type PrivateBlockCleanupEntry,
  type PrivateBlockCleanupScope,
} from "./database-redaction.js";
export { combineRedactionSummaries, redactText, redactValue } from "./secret-redaction.js";
export { weighTaskPaths, type InferredPathSource, type WeightedTaskPath } from "./inferred-task-paths.js";
export { recordedState, recordedVerification } from "./session-verification.js";
export {
  DIGEST_ITEM_LENGTH,
  DIGEST_OPEN_ITEMS,
  toSessionDigest,
  toSessionDigests,
  withoutRepeatedUpdate,
} from "./digest.js";
export type { SessionDigest } from "@work-intelligence/core";
// The Agent form of a result (decision D3), for the MCP server, which reads core only through storage.
export { omitWhenComplete } from "@work-intelligence/core";
export { backupOptionsFromEnvironment } from "./backup-environment.js";
export { readDatabaseLineageId } from "./database-lineage.js";
export { compareBackup, type BackupComparison, type BackupNotComparableReason } from "./backup-compare.js";
export type { RestoreExpectation } from "./restore-keys.js";
export {
  databaseBackupList,
  DEFAULT_BACKUP_KEEP,
  defaultBackupDirectory,
  deleteDatabaseBackup,
  inspectDatabaseBackup,
  listDatabaseBackups,
  isSafeDatabaseBackupFileName,
  restoreDatabase,
  RestoreDatabaseError,
  removeDatabaseFiles,
  writeDatabaseCopy,
  type BackupInspection,
  type BackupRetentionOptions,
  type ExportOptions,
  type RestoreDatabaseErrorCode,
  type RestoreDatabaseResult,
  type RestorePathRemap,
} from "./backup.js";
export { computePlanDigest, type PlanDigestEntry, type PlanDigestInput } from "./plan-digest.js";
export {
  OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION,
  ProjectDataTransferError,
  ValidatedProjectDataImport,
  type ProjectDataTransferErrorCode,
} from "./project-data-transfer.js";
export type { IncompleteExportTable } from "./project-data-completeness.js";
export {
  MAX_IMPORT_ROW_BYTES,
  ProjectDataImportSyntaxError,
  readProjectDataImportBytes,
  readProjectDataImportFile,
  type ProjectDataImportEnvelope,
  type ProjectDataImportStreamOptions,
  type ProjectDataImportSyntaxErrorKind,
} from "./project-data-import-stream.js";
export { hydrateRow } from "./project-data-spill.js";
export {
  assertDatabaseSchemaVersion,
  assertNodeSqliteSupported,
  DatabaseInitializationError,
  type DatabaseInitializationErrorCode,
  type DatabaseConnectionOptions,
  openDatabaseConnection,
  openWriteLock,
  WAL_SIZE_LIMIT_BYTES,
  type WriteLock,
} from "./database-connection.js";
export { DATABASE_UNAVAILABLE_CODES, initializeWorkIntelligenceDatabase } from "./database-initialization.js";
export { createDatabaseFile } from "./database-file-permissions.js";
export {
  DATABASE_SCHEMA_CHANGED_CODE,
  DatabaseSchemaChangedError,
  isDatabaseSchemaChangedError,
} from "./schema-write-gate.js";
export {
  DATABASE_BUSY_MESSAGE,
  DATABASE_DISK_FULL_MESSAGE,
  DATABASE_READ_ONLY_MESSAGE,
  databaseUnavailableMessage,
  databaseUnavailableReason,
  isDatabaseBusyError,
  LongWriteInProgressError,
} from "./sqlite-errors.js";
export type { DatabaseUnavailableReason } from "./sqlite-errors.js";
export { outwaitLongWrite, SAVE_WAIT_MS } from "./long-write.js";
export { canonicalizeProjectRoot, isPathWithinProject } from "@work-intelligence/project-policy";
export { projectAtFolder } from "./followed-checkout.js";
export { ProjectDeletionError, type ProjectDeletionErrorCode } from "./project-deletion-service.js";
export { SessionDeletionError, type SessionDeletionErrorCode } from "./session-deletion-service.js";
export { KnowledgePageDeletionError, type KnowledgePageDeletionErrorCode } from "./knowledge-page-deletion-service.js";
export { ProjectLocationError, type ProjectLocationErrorCode } from "./project-location-service.js";
export { ProjectGitSourceError } from "./project-git-source-service.js";
export { RepositoryUrlChangedError } from "./project-repository.js";
export {
  DatabaseMaintenanceError,
  maintainDatabase,
  repairStoredTimes,
  type DatabaseMaintenanceErrorCode,
  type DatabaseMaintenanceResult,
  type StoredTimeReadingInput,
  type StoredTimeReadingWarning,
  type StoredTimeRepairResult,
} from "./database-maintenance.js";
export {
  storedTimeRepairGuidance,
  StoredTimesNeedReadingError,
  timeColumnCopyFollowSql,
  timeColumnCopyMismatchSql,
} from "./stored-times.js";
export {
  extractAgentReadRecords,
  AGENT_READ_AUDIT_MAX_AGE_DAYS,
  AGENT_READ_AUDIT_MAX_IDS,
  AGENT_READ_AUDIT_MAX_ROWS,
  AGENT_READ_FALLBACK_ERROR_CODE,
} from "./agent-read-audit-service.js";
export type {
  AgentReadAuditItem,
  AgentReadAuditPage,
  AgentReadRecordType,
  AgentReadReference,
  AgentReadReferences,
  AgentReadStats,
  AgentReadToolStats,
  SummarizeAgentReadsOptions,
} from "./agent-read-audit-service.js";
export {
  outstandingTextSimilarity,
  pairRewordedItems,
  REWORD_SIMILARITY_THRESHOLD,
  type RewordNextEntry,
  type RewordPair,
  type RewordPreviousItem,
} from "./outstanding-item-matching.js";
export {
  budgetRows,
  budgetViolation,
  READ_BUDGETS,
  type ReadBudget,
  type ReadBudgetViolation,
  type ReadPathName,
} from "./query/read-budget.js";
export {
  ReadProbeUncountedError,
  vmStepsAvailable,
  withProcessReadProbe,
  withReadProbe,
  type ReadProbeSqlTotals,
  type ReadProbeTotals,
} from "./query/read-probe.js";
export { SessionContentTimeError } from "./session-content-time.js";
export { conflictsInLanguage } from "./import-reason-text.js";
export { reasonInLanguage } from "./result-reason-text.js";
export { StoredValueTooLargeError } from "./stored-value-limits.js";
export type { ProjectDataOversize } from "./project-data-oversize.js";
