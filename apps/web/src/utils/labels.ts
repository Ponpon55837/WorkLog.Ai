import type {
  ChangedFileChangeStatus,
  ChangedFileSource,
  DatabaseBackupKind,
  GraphNode,
  ImportDifferenceField,
  ImportTakenCounts,
  KnowledgeAuditAction,
  KnowledgeCandidateOverlap,
  OutstandingItemStatus,
  SessionDecisionRecord,
  SessionDecisionReviewStatus,
  ProjectDataCounts,
  ProjectDataTable,
  ProjectDeletionCounts,
  ReportEvidence,
  SessionLinkDirection,
  SessionVoidedFilter,
  WorkReportPeriod,
  WorkSummarySections,
} from "@work-intelligence/core";
import { formatCount } from "./format";
import type { DifferenceCounts } from "./import-differences";
import { ownEntry } from "./own-entry";
import { countedTables, totalCount } from "./project-data-import";
import {
  knowledgeKindVisual,
  knowledgeStatusVisual,
  outstandingItemStatusVisual,
  trackingStatus,
  type StatusVisual,
} from "./status";
import { t, translatedOptions, translatedRecord } from "../i18n";

function labelsOf<K extends string>(visuals: Record<K, StatusVisual>): Record<K, string> {
  const labels = {} as Record<K, string>;
  for (const key of Object.keys(visuals) as K[]) {
    // A getter, so the label follows the locale like the StatusVisual it reads.
    Object.defineProperty(labels, key, { enumerable: true, get: () => visuals[key].label });
  }
  return labels;
}

export const statusLabels = labelsOf(trackingStatus);
export const knowledgeKindLabels = labelsOf(knowledgeKindVisual);
export const knowledgeStatusLabels = labelsOf(knowledgeStatusVisual);
export const outstandingItemStatusLabels: Record<OutstandingItemStatus, string> = labelsOf(outstandingItemStatusVisual);

export const databaseBackupKindLabels: Record<DatabaseBackupKind, string> = translatedRecord({
  automatic: "labels.dailyAutomatic",
  manual: "labels.manual",
  migration: "labels.beforeDatabaseMigration",
  deletion: "labels.beforeProjectDeletion",
  session_deletion: "labels.beforeSessionDeletion",
  maintenance: "labels.beforeDataMaintenance",
  restore: "labels.beforeRestore",
  import: "labels.beforeProjectDataImport",
});

export const projectDataTableLabels: Record<ProjectDataTable, string> = translatedRecord({
  projects: "labels.dataTable.projects",
  sessions: "labels.dataTable.sessions",
  work_events: "labels.dataTable.workEvents",
  raw_snapshots: "labels.dataTable.rawSnapshots",
  evidence: "labels.dataTable.evidence",
  void_audit: "labels.dataTable.voidAudit",
  session_verification_updates: "labels.dataTable.sessionVerificationUpdates",
  session_links: "labels.dataTable.sessionLinks",
  knowledge: "labels.dataTable.knowledge",
  session_decisions: "labels.dataTable.sessionDecisions",
  knowledge_pages: "labels.dataTable.knowledgePages",
  knowledge_page_versions: "labels.dataTable.knowledgePageVersions",
  knowledge_page_update_requests: "labels.dataTable.knowledgePageUpdateRequests",
  session_diagrams: "labels.dataTable.sessionDiagrams",
  knowledge_audit: "labels.dataTable.knowledgeAudit",
  knowledge_feedback: "labels.dataTable.knowledgeFeedback",
  knowledge_candidate_requests: "labels.dataTable.knowledgeCandidateRequests",
  knowledge_candidates: "labels.dataTable.knowledgeCandidates",
  report_synthesis_requests: "labels.dataTable.reportSynthesisRequests",
  report_summaries: "labels.dataTable.reportSummaries",
  report_presentations: "labels.dataTable.reportPresentations",
  report_summary_replacements: "labels.dataTable.reportSummaryReplacements",
  attention_preferences: "labels.dataTable.attentionPreferences",
  metadata_backfill_requests: "labels.dataTable.metadataBackfillRequests",
  session_summary_updates: "labels.dataTable.sessionSummaryUpdates",
  session_work_summary_updates: "labels.dataTable.sessionWorkSummaryUpdates",
  outstanding_items: "labels.dataTable.outstandingItems",
  outstanding_item_events: "labels.dataTable.outstandingItemEvents",
  outstanding_cleanup_requests: "labels.dataTable.outstandingCleanupRequests",
  outstanding_cleanup_submissions: "labels.dataTable.outstandingCleanupSubmissions",
  outstanding_cleanup_request_items: "labels.dataTable.outstandingCleanupRequestItems",
  outstanding_cleanup_proposals: "labels.dataTable.outstandingCleanupProposals",
  outstanding_cleanup_proposal_evidence: "labels.dataTable.outstandingCleanupProposalEvidence",
  agent_review_requests: "labels.dataTable.agentReviewRequests",
  agent_review_submissions: "labels.dataTable.agentReviewSubmissions",
  agent_review_request_items: "labels.dataTable.agentReviewRequestItems",
});

const NAMED_TABLES: ReadonlySet<ProjectDataTable> = new Set(["sessions", "knowledge", "knowledge_pages"]);

/** How many rows of each record type, by name: "Session 2、知識頁 1". */
export function tableCountsText(counts: ReadonlyArray<{ table: ProjectDataTable; count: number }>): string {
  return counts.map(({ table, count }) => `${projectDataTableLabels[table]} ${count}`).join(t("common.listSeparator"));
}

/** The records an import leaves out, naming those a person knows by name: "9 筆（Session 3、知識頁 1）". */
export function leftOutText(counts: ProjectDataCounts): string {
  const count = totalCount(counts);
  const kinds = tableCountsText(countedTables(counts).filter(({ table }) => NAMED_TABLES.has(table)));
  return kinds ? t("importPutBack.recordsOfKinds", { count, kinds }) : t("importPutBack.records", { count });
}

/** What an import left out because it was permanently deleted here, with its project or alone; empty for none. */
export function importLeftOutText(withProjects: number, alone: number): string {
  const counts = { projects: formatCount(withProjects), alone: formatCount(alone) };
  if (withProjects > 0 && alone > 0) return t("importPutBack.historyLeftOut", counts);
  if (withProjects > 0) return t("importPutBack.historyProjectsOut", counts);
  return alone > 0 ? t("importPutBack.historyAloneOut", counts) : "";
}

/** What an import will do with the differences: "換成檔案的 3 筆、保留本機 2 筆", and the rows not chosen if any. */
export function differencesText({ file, local, undecided, waiting }: DifferenceCounts): string {
  const open = undecided - waiting;
  const counts = { file: formatCount(file), local: formatCount(local) };
  if (waiting > 0 && open > 0)
    return t("importDifferences.willTakeSomeWaiting", {
      ...counts,
      undecided: formatCount(open),
      waiting: formatCount(waiting),
    });
  if (waiting > 0) return t("importDifferences.willTakeWaiting", { ...counts, waiting: formatCount(waiting) });
  if (open > 0) return t("importDifferences.willTakeSome", { ...counts, undecided: formatCount(open) });
  return t("importDifferences.willTake", counts);
}

/** What the last question before an import says of the differences, and what of this computer's copies only the backup keeps. */
export function differencesToConfirm(taken: DifferenceCounts): string[] {
  return [differencesText(taken), ...(taken.file > 0 ? [t("importDifferences.onlyInBackup")] : [])];
}

/** `differencesText` once the import is done. */
export function differencesResultText({ file, local, undecided }: ImportTakenCounts): string {
  const counts = { file: formatCount(file), local: formatCount(local), undecided: formatCount(undecided) };
  return undecided > 0 ? t("importDifferences.tookSome", counts) : t("importDifferences.took", counts);
}

export const importDifferenceFieldLabels: Record<ImportDifferenceField, string> = translatedRecord({
  title: "importDifferences.field.title",
  direction: "importDifferences.field.direction",
  question: "importDifferences.field.question",
  summary: "importDifferences.field.summary",
  outcomes: "importDifferences.field.outcomes",
  decisions: "importDifferences.field.decisions",
  open_items: "importDifferences.field.openItems",
  diagrams: "importDifferences.field.diagrams",
  body: "importDifferences.field.body",
  sections: "importDifferences.field.sections",
  tags: "importDifferences.field.tags",
  applies_to: "importDifferences.field.appliesTo",
  references: "importDifferences.field.references",
  changed_files: "importDifferences.field.changedFiles",
  verification: "importDifferences.field.verification",
  commit: "importDifferences.field.commit",
  branch: "importDifferences.field.branch",
  started_at: "importDifferences.field.startedAt",
  completed_at: "importDifferences.field.completedAt",
  kind: "importDifferences.field.kind",
  status: "importDifferences.field.status",
  void_state: "importDifferences.field.voidState",
  review: "importDifferences.field.review",
  other: "importDifferences.field.other",
});

export const projectDeletionCountLabels: Record<keyof ProjectDeletionCounts, string> = translatedRecord({
  projects: "common.project",
  sessions: "labels.sessions",
  workEvents: "labels.workEvents",
  rawSnapshots: "labels.rawSnapshots",
  evidence: "labels.evidenceTerm",
  knowledge: "labels.knowledge",
  knowledgeAudit: "labels.knowledgeAuditRecords",
  voidAudit: "labels.voidAuditRecords",
  sessionVerificationUpdates: "labels.verificationUpdates",
  sessionLinks: "labels.sessionLinks",
  knowledgeCandidateRequests: "labels.knowledgeCandidateRequests",
  knowledgeCandidates: "common.knowledgeCandidates",
  reportSynthesisRequests: "labels.reportSynthesisRequests",
  reportSummaries: "labels.reportSummaries",
  reportPresentations: "labels.reportPresentations",
  reportSummaryReplacements: "labels.reportSummaryReplacements",
  attentionPreferences: "labels.attentionPreferences",
  metadataBackfillRequests: "labels.metadataBackfillRequests",
  sessionSummaryUpdates: "labels.sessionSummaryUpdates",
  sessionWorkSummaryUpdates: "labels.worksummaryUpdates",
  sessionDecisions: "labels.sessionDecisions",
  outstandingItems: "common.openItems",
  outstandingCleanupRequests: "common.cleanupRequests",
  outstandingCleanupRequestItems: "labels.cleanupItemSnapshots",
  outstandingCleanupSubmissions: "labels.cleanupSubmissions",
  outstandingCleanupProposals: "common.suggestions",
  outstandingCleanupProposalEvidence: "labels.suggestionEvidence",
  outstandingItemEvents: "labels.openItemStatusAuditRecords",
  agentReviewRequests: "labels.agentReviewRequests",
  agentReviewRequestItems: "labels.agentReviewRequestItems",
  agentReviewSubmissions: "labels.agentReviewSubmissions",
  knowledgePages: "common.knowledgePages",
  knowledgePageVersions: "labels.knowledgePageVersions",
  knowledgePageUpdateRequests: "labels.dataTable.knowledgePageUpdateRequests",
  knowledgeFeedback: "labels.knowledgeConfirmationAndContradictionRecords",
  sessionDiagrams: "labels.sessionDiagrams",
  searchChunks: "labels.searchIndexChunks",
  searchFts: "labels.fullTextSearchIndex",
  searchPaths: "labels.searchPaths",
});

export const listPageSizeOptions = [
  { value: 10, label: "10" },
  { value: 20, label: "20" },
  { value: 50, label: "50" },
  { value: 100, label: "100" },
  { value: "all", label: "All" },
] as const;
export type ListPageSize = (typeof listPageSizeOptions)[number]["value"];

type OverlapKind = `${KnowledgeCandidateOverlap["relation"]}:${KnowledgeCandidateOverlap["type"]}`;

/** How a stored candidate overlap reads; the server writes only these four relation and record pairs. */
export const knowledgeCandidateOverlapLabels: Partial<Record<OverlapKind, string>> = translatedRecord({
  "possible_duplicate:knowledge": "labels.overlapDuplicateKnowledge",
  "possible_duplicate:candidate": "labels.overlapDuplicateCandidate",
  "overlaps_archived:knowledge": "labels.overlapArchivedKnowledge",
  "overlaps_rejected:candidate": "labels.overlapRejectedCandidate",
});

export const sessionLinkDirectionLabels: Record<SessionLinkDirection, string> = translatedRecord({
  continues: "labels.continues",
  continued_by: "labels.continuedBy",
  related: "labels.relatedOption",
});

/** Link choices from the open Session's point of view; `reverse` stores the link on the other Session. */
export const sessionLinkOptions = translatedOptions(
  [
    { value: "continues", label: "labels.thisSessionContinuesTheSelected" },
    { value: "continued_by", label: "labels.theSelectedSessionContinuesThis" },
    { value: "related", label: "labels.related" },
  ] as const satisfies ReadonlyArray<{ value: SessionLinkDirection; label: string }>,
  "label",
);

export const voidedFilterOptions: Array<{ value: SessionVoidedFilter; label: string }> = translatedOptions(
  [
    { value: "exclude", label: "labels.excludeVoided" },
    { value: "include", label: "labels.includeVoided" },
    { value: "only", label: "labels.voidedOnly" },
  ],
  "label",
);

export function pageSizeToQuery(value: ListPageSize): number {
  return value === "all" ? 0 : value;
}

export type ReportTab = "overview" | "work" | "trend" | "risks" | "raw" | "evidence";
export const reportTabOptions: Array<{ id: ReportTab; label: string; shortLabel: string }> = translatedOptions(
  [
    { id: "overview", label: "labels.reportOverview", shortLabel: "common.overview" },
    { id: "work", label: "labels.outcomesAndVerification", shortLabel: "labels.work" },
    { id: "trend", label: "labels.trendsAndProjects", shortLabel: "labels.trend" },
    { id: "risks", label: "labels.risksAndDecisions", shortLabel: "labels.risks" },
    { id: "raw", label: "common.rawWorkRecords", shortLabel: "labels.rawRecords" },
    { id: "evidence", label: "common.sourceEvidence", shortLabel: "labels.evidence" },
  ],
  "label",
  "shortLabel",
);

export const workSummarySectionLabels: Array<{ key: keyof WorkSummarySections; label: string }> = translatedOptions(
  [
    { key: "outcomes", label: "labels.outcomes" },
    { key: "scope", label: "labels.scope" },
    { key: "decisions", label: "common.decisions" },
    { key: "verification", label: "common.verification" },
    { key: "nextSteps", label: "session.nextUp" },
  ],
  "label",
);

export const changedFileSourceLabels: Record<ChangedFileSource, string> = translatedRecord({
  agent: "labels.agent",
  handoff: "labels.handoff",
  git: "labels.git",
  worktree: "labels.worktree",
});

export const changedFileChangeStatusLabels: Record<ChangedFileChangeStatus, string> = translatedRecord({
  added: "common.added",
  modified: "labels.modified",
  deleted: "labels.delete",
  renamed: "labels.renamed",
});

/** What a report is called over its title, as against the period picked in the list column. */
export const reportPeriodNames: Record<WorkReportPeriod, string> = translatedRecord({
  day: "reports.periodDay",
  week: "reports.periodWeek",
  month: "reports.periodMonth",
  quarter: "reports.periodQuarter",
  year: "reports.periodYear",
  custom: "reports.periodCustom",
});

export const evidenceKindLabels: Record<ReportEvidence["kind"], string> = translatedRecord({
  handoff: "labels.handoff",
  verification: "labels.verification",
  "changed-files": "labels.changedFilesTerm",
  event: "labels.event",
  attached: "labels.attachedEvidenceTerm",
});

const attachedKinds: Readonly<Record<string, string>> = translatedRecord({
  test: "session.kindTest",
  screenshot: "session.kindScreenshot",
  command: "session.kindCommand",
});

/** The kind an Agent gave attached evidence; one the page has no words for reads as it was given. */
export const attachedKindLabel = (kind: string): string => ownEntry(attachedKinds, kind, kind);

export const decisionOrigins: Readonly<Record<string, string>> = translatedRecord({
  unspecified: "session.sourceNotMarked",
  user_requested: "session.requestedByYou",
  agent_autonomous: "session.agentSOwnChoice",
});

export const decisionOriginLabel = (origin: string): string =>
  ownEntry(decisionOrigins, origin, t("session.sourceNotMarked"));

export const knowledgeAuditActionLabels: Record<KnowledgeAuditAction, string> = translatedRecord({
  created: "labels.create",
  updated: "labels.updated",
  archived: "common.archive",
  restored: "labels.restored",
});

export const graphNodeKindLabels: Record<GraphNode["kind"], string> = translatedRecord({
  project: "common.project",
  session: "labels.workSession",
  knowledge: "common.workKnowledge",
  evidence: "labels.evidence",
  file: "labels.changedFiles",
});

/** A person reads a rejected decision as one overturned. */
export const decisionReviewLabels: Record<SessionDecisionReviewStatus, string> = translatedRecord({
  pending: "session.decisionPending",
  confirmed: "common.confirmed",
  rejected: "status.decisionOverturned",
  promoted: "session.turnedIntoKnowledge",
});

/** What to do first about a decision whose Knowledge is in force. The `reason` of the API is worded for its callers. */
export function decisionPromotedText({ reviewedBy }: Pick<SessionDecisionRecord, "reviewedBy">): string {
  return reviewedBy === "agent" ? t("knowledge.decisionPromotedByAgent") : t("knowledge.decisionPromotedByUser");
}
