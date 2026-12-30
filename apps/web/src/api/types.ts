export type {
  DatabaseBackupCreated,
  DatabaseBackupDeleted,
  DatabaseBackupList,
  DeleteProjectResult,
  FolderPickResult,
  DashboardSummary,
  CancelMetadataBackfillRequestResult,
  CancelReportSynthesisRequestResult,
  CreateMetadataBackfillRequestResult,
  CreateReportSynthesisRequestResult,
  DeleteReportSummaryResult,
  GraphQuery,
  GraphQueryResult,
  HandoffImportApplyInput,
  HandoffImportBatchResult,
  HandoffImportPreviewResult,
  KnowledgeHistoryResult,
  KnowledgeQuery,
  KnowledgeSearchResult,
  DecideKnowledgeCandidateInput,
  DecideKnowledgeCandidateResult,
  KnowledgeCandidateListResult,
  RequestKnowledgeCandidatesResult,
  LinkSessionsResult,
  SessionLinkRelation,
  MetadataBackfillPreviewResult,
  MetadataBackfillRequestListQueryResult,
  PageInfo,
  ProjectDeletionAuditRecord,
  ProjectRecord,
  ProjectDataExportScope,
  ProjectDataImportInput,
  ProjectDataImportPreview,
  ProjectDataImportResult,
  ProjectStatus,
  ReportPeriod,
  WorkReportPeriod,
  ReportExportFormat,
  ReportExportResult,
  ReportQueryResult,
  ReportSynthesisScopeType,
  ReportSummaryQueryResult,
  ReportSynthesisRequestListQueryResult,
  RetryReportSynthesisRequestResult,
  SessionDetail,
  SessionListResult,
  SessionVoidedFilter,
  SetEvidenceVoidInput,
  SetEvidenceVoidResult,
  SetSessionVoidInput,
  SetSessionVoidResult,
  SystemStatus,
  UpdateKnowledgeInput,
  UpdateKnowledgeResult,
  UpdateSessionSummaryInput,
  UpdateSessionVerificationResult,
  VerificationSummary,
  UpdateSessionSummaryResult,
  UpdateSessionWorkSummaryInput,
  UpdateSessionWorkSummaryResult,
} from "@work-intelligence/core";

import type { Locale } from "../i18n";
import type {
  KnowledgeQuery,
  ListOutstandingItemsInput,
  ReportPeriod,
  SessionVerificationFilter,
  SessionVoidedFilter,
} from "@work-intelligence/core";

export type ApiHealth = {
  ok: boolean;
  app: string;
  version: string;
  schemaVersion: number;
  policy: string;
  database: "connected" | "unavailable";
};

export type SessionListRequest = {
  q?: string;
  projectId?: string;
  agent?: string;
  voided?: SessionVoidedFilter;
  verification?: SessionVerificationFilter;
  /** Only the work with a next step still open. */
  openItems?: "only";
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number | "all";
};

/** The Sessions list's filters, without its page. */
export type SessionListFilter = Omit<SessionListRequest, "page" | "pageSize">;

export type ReportRequest = {
  period: ReportPeriod;
  date?: string;
  /** An explicit calendar range; the server then ignores period and date. */
  from?: string;
  to?: string;
  projectId?: string;
  evidenceKind?: string;
  evidenceQuery?: string;
  /** Also count what the period did to Knowledge; asked only by the read that shows it. */
  knowledgeCounts?: true;
  /** The language of the text the server writes into the answer; unset leaves it to the request header. */
  locale?: Locale;
};

export type KnowledgeRequest = Omit<KnowledgeQuery, "pageSize"> & { pageSize?: number | "all" };

export type OutstandingItemsRequest = Omit<ListOutstandingItemsInput, "pageSize"> & { pageSize?: number | "all" };
