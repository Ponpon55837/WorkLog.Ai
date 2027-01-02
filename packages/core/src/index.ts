import { requestStatuses } from "./request-statuses.js";
import type { WorkReportProblem } from "./report-works.js";
import type { AttentionCursorRefusal, PutAwayRecord } from "./attention.js";
import type { ReportSectionKey } from "./report-presentation.js";
import type { Unreadable } from "./stored-cell.js";
import type { KnowledgePageSize, KnowledgePageSplitSuggestion } from "./knowledge-page-limits.js";
import type { CalendarRangeIssue } from "./calendar-range.js";
import type { Completeness, CountedPage, Page, PendingCompleteness, ScanCompleteness } from "./query-contract.js";
import type { AnswerBudget, AnswerId, AnswerLabel, CountedSources, ListFrame } from "./agent-answer.js";

export * from "./agent-answer.js";
export * from "./applies-to.js";
export * from "./calendar-range.js";
export * from "./day-boundaries.js";
export * from "./report-calendar.js";
export * from "./attention.js";
export * from "./bounded-text.js";
export * from "./json-width.js";
export * from "./file-history.js";
export * from "./instant.js";
export * from "./request-statuses.js";
export * from "./keyset-cursor.js";
export * from "./knowledge-page-limits.js";
export * from "./fold-for-search.js";
export * from "./list-search-terms.js";
export * from "./missing-project.js";
export * from "./outstanding-item-matching.js";
export * from "./outstanding-item-relevance.js";
export * from "./path-key.js";
export * from "./private-selection.js";
export * from "./project-data-columns.js";
export * from "./version-vector.js";
export * from "./project-data-limits.js";
export * from "./query-contract.js";
export * from "./related-work.js";
export * from "./report-presentation.js";
export * from "./report-works.js";
export * from "./report-works-text.js";
export * from "./report-works-reading.js";
export * from "./safe-text.js";
export * from "./stored-cell.js";
export * from "./stored-json-shape.js";
export * from "./time-columns.js";
export * from "./usage.js";
export * from "./lowercase-offsets.js";
export * from "./whole-characters.js";
export * from "./change-position.js";

/** The request header naming the language the user picked in the web app ("zh-TW" or "en-US"). */
export const DISPLAY_LANGUAGE_HEADER = "x-work-intelligence-locale";

/** How long the server asks a refused event stream to wait (`Retry-After`), and the web app waits before it reconnects. */
export const EVENT_STREAM_RETRY_SECONDS = 5;

export const PROJECT_STATUSES = ["unregistered", "tracked", "paused", "ignored"] as const;

export const API_ERROR_CODES = [
  "invalid_input",
  "not_found",
  "conflict",
  "payload_too_large",
  "stored_value_too_large",
  "unsupported_media_type",
  "host_not_allowed",
  "origin_not_allowed",
  "service_unavailable",
  "internal_error",
  "project_not_found",
  "invalid_bundle",
  "unsupported_schema",
  "invalid_project_deletion_confirmation",
  "project_location_confirmation_required",
  "project_location_conflict",
  "project_location_invalid",
  "project_repository_url_changed",
  "git_source_not_checkout",
  "git_source_not_containing",
  "git_source_not_witnessed",
  "follow_requires_own_checkout",
  "backup_unavailable",
  "backup_worker_out_of_memory",
  "database_busy",
  "database_read_only",
  "database_disk_full",
  "server_restart_required",
  "project_name_mismatch",
  "project_backup_failed",
  "import_plan_changed",
  "import_choices_required",
  "export_incomplete",
  "project_delete_failed",
  "session_not_found",
  "session_not_voided",
  "session_cited_by_pending_cleanup",
  "session_backup_failed",
  "session_delete_failed",
  "report_unreadable",
  "knowledge_page_not_found",
  "knowledge_page_default",
  "knowledge_page_changed",
  "convention_limit_reached",
  "knowledge_fork_changed",
  "usage_timeout",
  "usage_cancelled",
  "usage_failed",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type PolicyStatus = ProjectStatus | "unregistered";

export const WORK_EVENT_TYPES = ["planning", "execution", "verification", "closing", "note", "finalized"] as const;

export type WorkEventType = (typeof WORK_EVENT_TYPES)[number];
export const VERIFICATION_STATUSES = ["passed", "failed", "in_progress", "not_run"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export const VERIFICATION_GAPS_MAX_ITEMS = 10;
export const VERIFICATION_GAP_MAX_LENGTH = 300;
export type ReportVerificationStatus = VerificationStatus | "not_supplied";

/** What a Session list filters by: the verification a screen shows. `partial` is `passed` with gaps. */
export const SESSION_VERIFICATION_FILTERS = [
  "passed",
  "partial",
  "failed",
  "in_progress",
  "not_run",
  "not_supplied",
] as const;
export type SessionVerificationFilter = (typeof SESSION_VERIFICATION_FILTERS)[number];
/** What is stored of a Session's verification, as every answer says it: nothing is `not_supplied`. */
export type StoredVerificationState = SessionVerificationFilter | "unreadable";

/** The verification of a listed Session: the status it was recorded with, marked when it is a pass with gaps. */
export interface RecordedVerification {
  verificationStatus: ReportVerificationStatus | "unreadable";
  /** Passed with at least one verification gap. */
  partiallyVerified?: true;
}
export const CHANGED_FILE_SOURCES = ["agent", "handoff", "git", "worktree"] as const;
export type ChangedFileSource = (typeof CHANGED_FILE_SOURCES)[number];
export const CHANGED_FILES_MODES = ["replace", "merge"] as const;
export type ChangedFilesMode = (typeof CHANGED_FILES_MODES)[number];
export const CHANGED_FILE_CHANGE_STATUSES = ["added", "modified", "deleted", "renamed"] as const;
export type ChangedFileChangeStatus = (typeof CHANGED_FILE_CHANGE_STATUSES)[number];
export type ExecutionStatus = "completed";
export const KNOWLEDGE_KINDS = ["decision", "pattern", "gotcha", "procedure", "skill"] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];
export const KNOWLEDGE_STATUSES = ["active", "archived"] as const;
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number];

export const SENSITIVE_DATA_KINDS = [
  "github_token",
  "openai_token",
  "anthropic_token",
  "slack_token",
  "google_api_key",
  "aws_access_key",
  "aws_secret_key",
  "private_key",
  "jwt",
  "connection_string_password",
  "environment_secret",
  "private_block",
] as const;
export type SensitiveDataKind = (typeof SENSITIVE_DATA_KINDS)[number];

/** Counts only: never the matched value or a token fragment. */
export interface RedactionSummary {
  total: number;
  byKind: Partial<Record<SensitiveDataKind, number>>;
}

export interface ChangedFileProvenance {
  path: string;
  sources: ChangedFileSource[];
  references?: string[];
}

export interface ChangedFileChange {
  path: string;
  status: ChangedFileChangeStatus;
  previousPath?: string;
}

export interface SessionFileEntry {
  path: string;
  status?: ChangedFileChangeStatus;
  previousPath?: string;
  sources?: ChangedFileSource[];
  references?: string[];
}

export interface ProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
  lastIngestedAt?: string;
  repositoryUrl?: string;
}

export interface MatchingProject {
  name: string;
  rootPath: string;
  status: "tracked" | "paused";
}

/** The first few registered projects a folder may have meant, of `total`. */
export interface MatchingProjects {
  items: MatchingProject[];
  total: number;
}

/**
 * https with a host and no embedded credentials: a token in `https://token@host/...` would be stored and shown in plain
 * text.
 */
export function isSafeRepositoryUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export type ProjectFolderStatus = "found" | "missing" | "unavailable";

/**
 * Where the Git facts of a project come from, for the user who grants it (REST only: no answer to an Agent has it).
 * `own`: the project's folder is a checkout. `granted`: it is inside the checkout the user named, `subtree` says where,
 * as the files showed it just now (Git itself is asked at each observation). `invalid`: the grant is stored and does not
 * hold now. `none`: no checkout and no grant. A project that is not tracked has no `state`: its folder is not read.
 */
export interface ProjectGitSource {
  state?: "own" | "granted" | "invalid" | "none";
  checkoutRoot?: string;
  subtree?: string;
  followWorktrees: boolean;
}

/** Derived by the local API from `stat` and small files under `.git`; never persisted or exported. */
export interface ProjectListRecord extends ProjectRecord {
  folderStatus: ProjectFolderStatus;
  gitSource: ProjectGitSource;
}

export interface ProjectDeletionCounts {
  projects: number;
  sessions: number;
  workEvents: number;
  rawSnapshots: number;
  evidence: number;
  knowledge: number;
  knowledgeAudit: number;
  voidAudit: number;
  sessionVerificationUpdates: number;
  sessionLinks: number;
  knowledgeCandidateRequests: number;
  knowledgeCandidates: number;
  reportSynthesisRequests: number;
  reportSummaries: number;
  reportPresentations: number;
  /** Records of which report version replaced which, in the project's report groups. */
  reportSummaryReplacements: number;
  attentionPreferences: number;
  metadataBackfillRequests: number;
  sessionSummaryUpdates: number;
  sessionWorkSummaryUpdates: number;
  sessionDecisions: number;
  outstandingItems: number;
  outstandingItemEvents: number;
  outstandingCleanupRequests: number;
  outstandingCleanupRequestItems: number;
  outstandingCleanupSubmissions: number;
  outstandingCleanupProposals: number;
  outstandingCleanupProposalEvidence: number;
  agentReviewRequests: number;
  agentReviewSubmissions: number;
  agentReviewRequestItems: number;
  knowledgePages: number;
  knowledgePageVersions: number;
  knowledgePageUpdateRequests: number;
  knowledgeFeedback: number;
  sessionDiagrams: number;
  searchChunks: number;
  searchFts: number;
  searchPaths: number;
}

export interface DeleteProjectResult {
  outcome: "project_deleted";
  projectId: string;
  deletedAt: string;
  backupFileName: string;
  deletedCounts: ProjectDeletionCounts;
  /** The earlier databases a restore kept beside this one, which may still hold the project; absent when there is none. */
  keptByRestore?: { folder: string; count: number };
  /** Reports over all projects that were kept: whether they cite the project cannot be told. Absent when there is none. */
  undeterminedReports?: UndeterminedReports;
  /** False: the deletion is committed, but the file and its `-wal` may still hold fragments of what was removed. */
  fileRewritten: boolean;
}

export interface SessionDeletionCounts {
  sessions: number;
  workEvents: number;
  rawSnapshots: number;
  evidence: number;
  voidAudit: number;
  sessionLinks: number;
  sessionDecisions: number;
  sessionDiagrams: number;
  sessionSummaryUpdates: number;
  sessionWorkSummaryUpdates: number;
  sessionVerificationUpdates: number;
  outstandingItems: number;
  knowledgeFeedback: number;
  agentReadRecords: number;
}

export interface DeleteSessionResult {
  outcome: "session_deleted";
  sessionId: string;
  projectId: string;
  deletedAt: string;
  backupFileName: string;
  deletedCounts: SessionDeletionCounts;
  /** False: the deletion is committed, but the file and its `-wal` may still hold fragments of what was removed. */
  fileRewritten: boolean;
}

export interface ProjectDeletionAuditRecord extends Unreadable<"deletedCounts"> {
  deletedAt: string;
  projectId: string;
  /** Left out where nobody can read what was stored. */
  deletedCounts?: ProjectDeletionCounts;
}

export interface VerificationSummary {
  status: VerificationStatus;
  summary?: string;
  /** Coverage left unverified; omitted means not declared, [] means no gaps. */
  gaps?: string[];
}

export interface GitSummary {
  branch?: string;
  commitSha?: string;
  dirty?: boolean;
}

export interface WorkSummarySections {
  outcomes: string[];
  scope: string[];
  decisions: string[];
  verification: string[];
  nextSteps: string[];
}

export type WorkSummaryDecisionOrigin = "user_requested" | "agent_autonomous";
export const WORK_SUMMARY_DECISION_ORIGINS = ["user_requested", "agent_autonomous"] as const;
export const SESSION_DECISION_ORIGINS = [...WORK_SUMMARY_DECISION_ORIGINS, "unspecified"] as const;
export const SESSION_DECISION_REVIEW_STATUSES = ["pending", "confirmed", "rejected", "promoted"] as const;
export type SessionDecisionOrigin = WorkSummaryDecisionOrigin | "unspecified";
export type SessionDecisionReviewStatus = "pending" | "confirmed" | "rejected" | "promoted";

/** A place in the project a decision covers. `nextStep` is the index of the `nextSteps` entry of one still to do. */
export interface WorkSummaryDecisionPlace {
  place: string;
  nextStep?: number;
}

export interface WorkSummaryDecisionInput {
  text: string;
  origin: WorkSummaryDecisionOrigin;
  /** Every place the decision covers. The names are asked for so that none is missed, and are not stored. */
  places?: WorkSummaryDecisionPlace[];
  /** The decision also governs later work. */
  rule?: true;
}

export type WorkSummaryDecisionEntry = string | WorkSummaryDecisionInput;

export interface WorkSummaryInputSections extends Omit<WorkSummarySections, "decisions"> {
  decisions: WorkSummaryDecisionEntry[];
}

export type ReviewActor = "user" | "agent";

/**
 * What became of a decision the user made: the furthest from done of every part it left. `unknown` is not told apart
 * (nobody said what is left, or nobody knows what became of it); `rule` has nothing left to do and governs later work.
 */
export const DECISION_FOLLOW_UP_STATES = ["open", "unknown", "done", "not_needed", "rule"] as const;
export type DecisionFollowUpState = (typeof DECISION_FOLLOW_UP_STATES)[number];

/**
 * Why nobody knows what became of a part: `unsaid` = no save said what is left; `unreadable` = what a save said is
 * damaged; `missing` = its item is not here;
 * `voided` = the Session that closed it, or one a cleanup review closed it on, was voided or deleted; `dropped` = its own
 * Session took it off `nextSteps`; `replaced` = a later Session closed it as not needed, without saying whether it was
 * done.
 */
export type DecisionUnknownReason = "unsaid" | "unreadable" | "missing" | "voided" | "dropped" | "replaced";

/** One part a decision left: an outstanding item of its Session, or what nobody spoke for. */
export interface DecisionFollowUpPart {
  state: DecisionFollowUpState;
  reason?: DecisionUnknownReason;
  itemId?: string;
  text?: string;
  /** The Session whose write gave the item its status; none where a person or a cleanup review did. */
  closedBySession?: { id: string; title: string };
  /** The verification of a Session it was closed on failed, or nobody can read it. That only marks it; its state is as it would be. */
  sourceState?: Exclude<KnowledgeSourceState, "voided">;
}

export interface DecisionFollowUp {
  state: DecisionFollowUpState;
  /** `done` on the word of the Agent that saved the decision alone: no later work confirms it. */
  selfReported?: true;
  /** As on a part, for an answer with nothing open or unknown: of a part it left, or with none of its own Session. */
  sourceState?: Exclude<KnowledgeSourceState, "voided">;
  parts: DecisionFollowUpPart[];
}

export interface SessionDecisionRecord {
  id: string;
  sessionId: string;
  projectId: string;
  position: number;
  text: string;
  origin: SessionDecisionOrigin;
  reviewStatus: SessionDecisionReviewStatus;
  reviewedAt?: string;
  knowledgeId?: string;
  /** Rows reviewed before Agent review existed read as "user". */
  reviewedBy?: ReviewActor;
  reviewReason?: string;
  reviewRequestId?: string;
  /** Set when a rewrite of the Session summary no longer contains this reviewed decision; the verdict is kept. */
  retiredAt?: string;
  sessionTitle?: string;
  sessionCompletedAt?: string;
  /** What became of it, in the reads that list decisions; only a decision the user made has one. */
  followUp?: DecisionFollowUp;
}

export const OUTSTANDING_ITEM_STATUSES = ["pending", "completed", "not_needed"] as const;
export const MAX_OUTSTANDING_ITEM_BATCH_SIZE = 100;
export type OutstandingItemStatus = (typeof OUTSTANDING_ITEM_STATUSES)[number];
export type OutstandingItemEventSource = "agent" | "web" | "migration";
/**
 * Who gave a closed item its status: source_session = its own Session dropped it from its nextSteps; self_reported = its
 * own Session said that it completed it; later_session = another Session; user = the web UI; cleanup_review = an Agent
 * cleanup verdict; migration = a backfill; unknown = no record, or records of one instant that disagree.
 */
export const OUTSTANDING_ITEM_CLOSED_BY = [
  "source_session",
  "self_reported",
  "later_session",
  "user",
  "cleanup_review",
  "migration",
  "unknown",
] as const;
export type OutstandingItemClosedBy = (typeof OUTSTANDING_ITEM_CLOSED_BY)[number];

/**
 * Why the record of a closed item names no closer to rely on: `no_event` = it names none; `several` = two computers
 * closed it in one instant; `closer_not_here` = the Session is not stored on this computer; `voided` = the Session was
 * voided, or what the cleanup verdict rests on no longer stands. Without one, nothing is said of whether it was tested.
 */
export type ClosingDoubt = "no_event" | "several" | "closer_not_here" | "voided";

/** The Session that closed an item, as it is now. */
export interface ClosingSession {
  id: string;
  title: string;
  completedAt: string;
  verification: StoredVerificationState;
}

/** Who gave an item the status it has, read from the records each time; nothing of a pending one. */
export interface ItemClosing {
  closedBy?: OutstandingItemClosedBy;
  /** Of `later_session` and `self_reported`, where the one Session that all records name is stored here. */
  closedBySession?: ClosingSession;
  /** Of `cleanup_review`: whether it noted a known limitation, and the Sessions it was given. */
  closedByReview?: { acknowledged: boolean; evidenceCount: number };
  closingDoubt?: ClosingDoubt;
}

export interface OutstandingItem extends ItemClosing {
  id: string;
  sourceSessionId: string;
  projectId: string;
  projectName: string;
  sourceSessionTitle: string;
  sourceSessionCompletedAt: string;
  position: number;
  text: string;
  status: OutstandingItemStatus;
  createdAt: string;
  updatedAt: string;
}

/** An item as the web shows it. */
export interface ShownOutstandingItem extends OutstandingItem {
  /** Another one whenever the text or the status was written, also when the status was put back. */
  version: string;
}

/** What a person's write of items says of what their screen showed. Without it nothing is compared. */
export interface OutstandingItemSeen {
  expectedStatus?: OutstandingItemStatus;
  /** The `version` of each item by its id; one it leaves out is taken for changed. */
  versions?: Record<string, string>;
}

/** An item changed since it was shown, which stops the whole write; `items` are the changed ones as they are now. */
export interface OutstandingItemStatusConflict {
  outcome: "rejected";
  reason: "status_conflict";
  invalidItemIds: string[];
  items: ShownOutstandingItem[];
}

export interface ListOutstandingItemsInput {
  projectRoot?: string;
  projectId?: string;
  status?: OutstandingItemStatus;
  sourceSessionId?: string;
  closedBy?: readonly OutstandingItemClosedBy[];
  page?: number;
  pageSize?: number;
  /** Inclusive calendar dates of the source Session's completion, in `timeZone`. */
  from?: string;
  to?: string;
  /** IANA zone of `from` and `to`; without it, the server's zone. */
  timeZone?: string;
  /** Only the items with every word of it in the text or the source Session's title, by `parseListSearchTerms`. */
  q?: string;
}

export interface OutstandingItemListResult<Item extends OutstandingItem = ShownOutstandingItem> {
  outcome: "outstanding_items";
  items: Item[];
  pageInfo: PageInfo;
  /** The zone of `from` and `to`, when the read had either. */
  timeZone?: string;
  /** The words of `q` that were cut or not used. */
  warnings?: string[];
}

export interface ContextOutstandingItem extends OutstandingItem {
  textTruncated?: true;
}

export type OutstandingItemListQueryResult =
  | OutstandingItemListResult
  | (Refused & {
      outcome: "skipped";
      projectId?: string;
      projectRoot?: string;
      projectStatus: PolicyStatus;
      reason?: string;
    })
  /** `sourceSessionId` names no Session, or a Session of another project than the one the read names. */
  | { outcome: "not_found"; argument: "sourceSessionId"; sourceSessionId: string; hint?: string }
  | CalendarRangeIssue;

/** The list's filters without paging; `cursor` continues a walk and `limit` caps one page (default and maximum 5,000). */
export type ListOutstandingItemIdsInput = Omit<ListOutstandingItemsInput, "page" | "pageSize"> & {
  cursor?: string;
  limit?: number;
};

/** What frames a page of the items' walk; `warnings` names the words of `q` that were cut or not used, on every page. */
export type OutstandingItemFrame = ListFrame & { warnings?: string[] };

/**
 * The items' walk with each page cut by its answer's budget: `capacity` is B, `frame` gives F for what the page is framed
 * with (the scoped read's project, the first page's total, the words not used) and `weigh` an item's size in the answer.
 */
export type ListOutstandingItemWalkInput = ListOutstandingItemIdsInput & {
  budget?: AnswerBudget<OutstandingItem, OutstandingItemFrame>;
};

/**
 * The items in walk order (arrival, oldest first): a walk that follows `completeness.nextCursor` lists every item that
 * matched throughout it exactly once. `project` names a scoped read's project; `total` comes with the first page only.
 */
export type OutstandingItemWalkResult =
  | ({
      outcome: "outstanding_items";
      items: OutstandingItem[];
      completeness: Completeness;
      timeZone?: string;
    } & OutstandingItemFrame)
  | { outcome: "invalid_cursor"; reason: string }
  | Exclude<OutstandingItemListQueryResult, OutstandingItemListResult>;

/** Item IDs in ID order: an ID never changes, so a walk that follows `completeness.nextCursor` reaches every item that matched throughout the walk. */
export type OutstandingItemIdsResult =
  | {
      outcome: "outstanding_item_ids";
      itemIds: string[];
      /** The `version` of each item by its id. */
      versions: Record<string, string>;
      completeness: Completeness;
      timeZone?: string;
      warnings?: string[];
    }
  | { outcome: "invalid_cursor"; reason: string }
  | Exclude<OutstandingItemListQueryResult, OutstandingItemListResult>;

export interface UpdateOutstandingItemStatusInput extends OutstandingItemSeen {
  itemId: string;
  status: OutstandingItemStatus;
}

export type UpdateOutstandingItemStatusResult =
  | { outcome: "outstanding_item_updated"; item: ShownOutstandingItem; duplicate: boolean }
  | OutstandingItemStatusConflict
  | { outcome: "not_found"; itemId: string }
  | (Refused & { outcome: "skipped"; itemId: string; projectStatus: PolicyStatus; reason?: string });

export interface BatchUpdateOutstandingItemStatusInput extends OutstandingItemSeen {
  itemIds: string[];
  status: OutstandingItemStatus;
}

export type BatchUpdateOutstandingItemStatusResult =
  | {
      outcome: "outstanding_items_updated";
      items: ShownOutstandingItem[];
      updatedItemIds: string[];
      duplicate: boolean;
    }
  | { outcome: "rejected"; reason: "invalid_batch" | "invalid_items"; invalidItemIds: string[] }
  | OutstandingItemStatusConflict
  | (Refused & { outcome: "skipped"; projectStatus: PolicyStatus; reason?: string });

/** Why a Session replaces no item: it has no next steps, or nobody can read which it has. */
export type NextStepsLack = "no_next_steps" | "next_steps_unreadable";

export type OutstandingItemRejectionCode =
  | "not_found"
  | "other_project"
  | "already_completed"
  | "already_not_needed"
  /** The Session closed it before and a person opened it again: it stays open until another Session or a person closes it. */
  | "reopened"
  | "source_voided"
  | "held_by_cleanup"
  | "not_earlier"
  | NextStepsLack
  | "both_lists";

/** The argument an item was named in. */
export type OutstandingItemList = "resolvedOutstandingItemIds" | "supersededOutstandingItemIds";

export interface OutstandingItemRejectionReason {
  id: string;
  list: OutstandingItemList;
  code: OutstandingItemRejectionCode;
  /** Set with `held_by_cleanup`: the pending request that holds the item. */
  requestId?: string;
}

/**
 * Why a finalize's answer still lists an item it did not close. `not_saved`: what refused it no longer does, and
 * nothing else stands in the way.
 */
export type FinalizeItemReason =
  OutstandingItemRejectionReason | { id: string; list: OutstandingItemList; code: "not_saved"; requestId?: never };

/**
 * Why a finalize did not write a link it was asked for. A finalize fills only a pair that has no link yet, so a pair that
 * has one of another relation stays as it is: `relation` is that one, seen from the Session.
 */
export type FinalizeLinkRefusal =
  | { code: InvalidLinkCode | "removed_by_person"; relation?: never }
  | { code: "linked_otherwise"; relation: SessionLinkDirection };

/**
 * A link or a Knowledge id a finalize named that the Session still does not hold, by the argument it came in and what
 * stands in its way now (`not_saved`: nothing); or the slug of a page it did not confirm as maintained because nobody
 * can read its sections.
 */
export type FinalizeReferenceReason =
  | ({ id: string; list: "parentSessionId" | "relatedSessionIds"; requestId?: never } & (
      FinalizeLinkRefusal | { code: "not_saved"; relation?: never }
    ))
  | {
      id: string;
      list: "appliedKnowledgeIds" | "contradictedKnowledgeIds";
      code: "not_found" | "already_corrected" | "not_saved";
      requestId?: never;
    }
  | { id: string; list: "maintainedKnowledgePages"; code: "sections_unreadable"; requestId?: never };

export interface ResolveOutstandingItemsInput {
  sessionId: string;
  resolvedOutstandingItemIds?: string[];
  supersededOutstandingItemIds?: string[];
}

export type ResolveOutstandingItemsResult =
  | {
      outcome: "outstanding_items_resolved";
      sessionId: string;
      resolvedOutstandingItemIds: string[];
      supersededOutstandingItemIds: string[];
      alreadyAppliedIds?: string[];
      duplicate?: true;
      outstandingItemWarnings?: {
        unresolvedIds: string[];
        unsupersededIds: string[];
        message: string;
        reasons: OutstandingItemRejectionReason[];
        hint?: string;
      };
    }
  | { outcome: "not_found"; sessionId: string; argument: "sessionId"; hint?: string }
  | (Refused & {
      outcome: "skipped";
      sessionId: string;
      projectStatus: PolicyStatus;
      reason: string;
      /** Set when the project is recorded and the Session itself is what refuses. */
      code?: "session_voided" | "session_not_finalized";
    });

/** What a decision list can be narrowed to: a review status as it reads, or the decisions an Agent review judged. */
export const SESSION_DECISION_LIST_STATUSES = [...SESSION_DECISION_REVIEW_STATUSES, "agent_reviewed", "all"] as const;
export type SessionDecisionListStatus = (typeof SESSION_DECISION_LIST_STATUSES)[number];

export interface ListSessionDecisionsInput {
  projectRoot?: string;
  projectId?: string;
  origin?: SessionDecisionOrigin;
  /** `pending` when absent, or `all` beside `followUp`. */
  status?: SessionDecisionListStatus;
  /** Only the user's decisions in this state now. */
  followUp?: DecisionFollowUpState;
  /** Decisions no longer in their Session summary: left out by default. */
  retired?: "exclude" | "include" | "only";
  /** Calendar dates of the Session's completion, both inclusive. */
  from?: string;
  to?: string;
  timeZone?: string;
  /** Words the decision's own text must all hold (`parseListSearchTerms`). */
  q?: string;
  cursor?: string;
  limit?: number;
}

/** A listed decision, with the project and the open items of the Session it came from. */
export interface ListedSessionDecision extends SessionDecisionRecord {
  projectName: string;
  /** The Session's nextSteps items that are pending now. None says nothing of whether the decision was carried out. */
  sessionOpenItemCount: number;
}

/** A decision as the Agent's list gives it; its project is named only when the read did not name one. */
export interface AgentSessionDecision {
  id: string;
  text: string;
  textTruncated?: true;
  origin: SessionDecisionOrigin;
  reviewStatus: SessionDecisionReviewStatus;
  sessionId: string;
  sessionTitle: string;
  completedAt: string;
  sessionOpenItemCount: number;
  /** `left` holds only the parts that are open or unknown. */
  followUp?: Omit<DecisionFollowUp, "parts"> & { left?: DecisionFollowUpPart[] };
  projectId?: string;
  projectName?: string;
}

/**
 * The user's decisions in each state; `doneSelfReported` are those of `done` nobody but their own Session spoke for, and
 * `unreadable` those of `unknown` where nobody can read what the decision left.
 */
export type DecisionFollowUpCounts = Record<DecisionFollowUpState | "doneSelfReported", number> & {
  unreadable?: number;
};

/** What frames a decision list beside its items; the counts come with the first page only. */
export interface SessionDecisionListFrame extends ListFrame {
  /** Of a list of the user's decisions: those in each state, among those every filter but `followUp` matches. */
  followUpCounts?: DecisionFollowUpCounts;
  /** Decisions whose origin nobody recorded, among those every other filter of the list matches. */
  unspecifiedOriginCount?: number;
  warnings?: string[];
}

export interface SessionDecisionPage extends SessionDecisionListFrame {
  outcome: "session_decisions";
  items: ListedSessionDecision[];
  completeness: Completeness;
  timeZone?: string;
}

/** The page of a list, and the waiting decisions of its project (or of every tracked one) whatever its filters. */
export interface SessionDecisionListResult extends SessionDecisionPage {
  pendingCount: number;
}

type SessionDecisionListRefusal =
  | { outcome: "invalid_cursor"; reason: string }
  | CalendarRangeIssue
  | (Refused & {
      outcome: "skipped";
      projectRoot?: string;
      projectId?: string;
      projectStatus: PolicyStatus;
      reason?: string;
    });

export type SessionDecisionPageResult = SessionDecisionPage | SessionDecisionListRefusal;
export type SessionDecisionListQueryResult = SessionDecisionListResult | SessionDecisionListRefusal;

export type ReviewSessionDecisionInput = {
  decisionId: string;
  projectRoot: string;
  /** The review the person's screen showed. Without it nothing is compared. */
  expectedStatus?: SessionDecisionReviewStatus;
} & (
  | { reviewStatus: "confirmed" | "rejected" }
  | { reviewStatus: "promoted"; knowledgeId: string }
  | PromoteDecisionToNewKnowledge
);

/** Records the Knowledge and links the decision to it in one transaction: both are stored, or neither. */
export interface PromoteDecisionToNewKnowledge {
  reviewStatus: "promoted";
  /** Its project and source Session are the decision's. */
  knowledge: Omit<RecordKnowledgeInput, "projectRoot" | "sessionId" | "supersedesId" | "review">;
  expectedStatus: SessionDecisionReviewStatus;
}

export type ReviewSessionDecisionResult =
  | {
      outcome: "session_decision_reviewed";
      decision: SessionDecisionRecord;
      duplicate: boolean;
      /** What recording the Knowledge sent along answered. */
      recorded?: RecordedKnowledgeResult;
    }
  /** Why the Knowledge sent along was not recorded; nothing was written. */
  | Exclude<RecordKnowledgeResult, RecordedKnowledgeResult>
  /** Somebody else reviewed it since; nothing was written. */
  | { outcome: "version_conflict"; decision: SessionDecisionRecord }
  /** It became Knowledge that is in force, which another verdict would leave without its decision; nothing was written. */
  | { outcome: "decision_promoted"; reason: string; decision: SessionDecisionRecord }
  | { outcome: "not_found"; decisionId: string }
  | (Refused & { outcome: "skipped"; decisionId?: string; projectStatus: PolicyStatus; reason?: string });

/** The fields of a Session stored in one JSON cell each. */
export type SessionCellField =
  "workSummary" | "changedFiles" | "changedFilesProvenance" | "changedFileChanges" | "verification";

export interface WorkSessionRecord extends Unreadable<SessionCellField> {
  id: string;
  projectId: string;
  projectName?: string;
  externalSessionId?: string;
  idempotencyKey: string;
  title: string;
  summary: string;
  workSummary?: WorkSummarySections;
  /**
   * The row's write stamp on this database, where one Session was read by id or key: what a private selection is made
   * against. It changes on every write of the Session and never returns to an earlier value.
   */
  writeRevision?: string;
  redactionCount?: number;
  agentClient?: string;
  /** Model id as reported by the Agent when it chose to; never guessed. */
  agentModel?: string;
  status: "finalized";
  executionStatus: ExecutionStatus;
  /** When the work began, if the Agent reported it or an event predates completion; never guessed. */
  startedAt?: string;
  completedAt: string;
  createdAt: string;
  updatedAt: string;
  commitSha?: string;
  gitBranch?: string;
  /** Where `commitSha` and `gitBranch` were observed by the server. Absent when nothing was observed: they are then only what an Agent claimed or an older version stored (rule I_src). */
  checkout?: SessionCheckout;
  changedFiles: string[];
  changedFilesProvenance: ChangedFileProvenance[];
  changedFileChanges: ChangedFileChange[];
  verification?: VerificationSummary;
  /** Set when the Session was voided (recorded by mistake or as a test); voided Sessions are hidden by default. */
  voided?: VoidState;
}

/** `main`: the project's own checkout; `linked:<name>`: a linked worktree of it. A read leaves the key out when nothing was observed (the column is NULL). */
export type SessionCheckout = "main" | `linked:${string}`;

/** A Session's `checkout` in an Agent's answer: always there, `unknown` when nothing was observed (an old record, an imported one, or what an Agent claimed). */
export type SessionSource = SessionCheckout | "unknown";

/** Where the request that starts work stands now, as a finalize sent from the same folder would find it. */
export interface WorkPosition {
  /** `unconfirmed`: which checkout the Agent works in cannot be told (`gitOmitted` says why); `none`: no Git checkout. */
  checkout: SessionCheckout | "unconfirmed" | "none";
  /** Absent for a project that is a folder of the checkout. */
  checkoutRoot?: string;
  /** Absent with a `head`: the HEAD is detached. */
  branch?: string;
  /** Absent without a `gitOmitted`: there is no commit yet. */
  head?: string;
  gitOmitted?: Exclude<NonNullable<FinalizedSessionResult["gitOmitted"]>, "backfill">;
}

export interface VoidState {
  at: string;
  reason: string;
}

export interface WorkEventRecord extends Unreadable<"details"> {
  id: string;
  sessionId: string;
  type: WorkEventType;
  summary: string;
  details?: Record<string, unknown>;
  occurredAt: string;
}

export interface RawSnapshotRecord {
  id: string;
  sessionId: string;
  projectId: string;
  kind: "handoff";
  sourcePath?: string;
  content: string;
  capturedAt: string;
}

/** Ids only, never content; `errorCode` is a machine-readable code, never an error message. */
export interface AgentReadAuditItem extends Unreadable<"sessionIds" | "knowledgeIds"> {
  id: string;
  at: string;
  tool: string;
  agentClient?: string;
  projectId?: string;
  projectName?: string;
  outcome: string;
  returnedCount: number;
  sessionIds: string[];
  knowledgeIds: string[];
  omittedSessionCount: number;
  omittedKnowledgeCount: number;
  /** Wall time of the read in whole milliseconds; absent for rows recorded before timing existed. */
  durationMs?: number;
  /** Characters (UTF-16 code units) of the MCP response sent for this read; absent when unknown (older rows). */
  responseChars?: number;
  errorCode?: string;
}

export interface AgentReadAuditPage {
  items: AgentReadAuditItem[];
  pageInfo: PageInfo;
  agents: string[];
}

export interface AgentReadReference {
  at: string;
  tool: string;
  agentClient?: string;
}

export interface AgentReadResponseCharsStats {
  count: number;
  /** Nearest-rank percentiles in characters; null when count is 0. */
  p50: number | null;
  p95: number | null;
  total: number;
}

export interface AgentReadToolStats {
  tool: string;
  count: number;
  errorCount: number;
  timedCount: number;
  /** Nearest-rank percentiles and maximum in milliseconds; null when no row has a duration. */
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  responseChars: AgentReadResponseCharsStats;
  errorCodes: Record<string, number>;
}

export interface AgentReadStats {
  tools: AgentReadToolStats[];
}

export interface AgentReadReferences {
  total: number;
  items: AgentReadReference[];
}

/** What became of one next step. `unknown`: no item holds these words. */
export interface NextStepStatus extends ItemClosing {
  status: OutstandingItemStatus | "unknown";
}

export interface SessionDetail {
  session: WorkSessionRecord;
  project: ProjectRecord;
  events: WorkEventRecord[];
  rawSnapshots: RawSnapshotRecord[];
  evidence: EvidenceRecord[];
  knowledge: KnowledgeRecord[];
  decisions: SessionDecisionRecord[];
  voidHistory: VoidAuditRecord[];
  verificationHistory: VerificationUpdateRecord[];
  /** The first page of the Session's links in the order they were made; `GET /api/sessions/:id/links` continues it. */
  links: CountedPage<SessionLinkRecord>;
  diagrams: SessionDiagramRecord[];
  /** Present only when what later work says of `knowledge` could not be told in full. */
  completeness?: PendingCompleteness;
  /** The status now of each `session.workSummary.nextSteps` item and who gave it, by position. */
  nextStepStatuses?: NextStepStatus[];
}

export const SESSION_DIAGRAM_KINDS = ["mermaid", "architecture"] as const;
export type SessionDiagramKind = (typeof SESSION_DIAGRAM_KINDS)[number];

export interface SessionDiagramRecord extends Unreadable<"source"> {
  id: string;
  sessionId: string;
  projectId: string;
  title: string;
  kind: SessionDiagramKind;
  formatVersion: number;
  source: string;
  createdAt: string;
  voided?: VoidState;
}

export interface DiagramContentInput {
  title: string;
  source: string;
  kind: "architecture";
  formatVersion: 1;
}

export interface AttachDiagramInput extends DiagramContentInput {
  sessionId: string;
  idempotencyKey: string;
}

export type AttachDiagramResult =
  | { outcome: "diagram_attached"; duplicate: boolean; diagram: SessionDiagramRecord; redactions?: RedactionSummary }
  /** The key names this very diagram, voided: it stays voided and nothing is written. */
  | { outcome: "diagram_voided"; diagram: SessionDiagramRecord; reason: string }
  | { outcome: "not_found"; sessionId: string }
  /** The Session is voided (`cause: session_voided`): it takes nothing until it is restored. */
  | (Refused & { outcome: "skipped"; sessionId: string; projectStatus: PolicyStatus; reason: string })
  | { outcome: "idempotency_conflict"; reason: string }
  | SkippedResult;

export interface SetDiagramVoidInput {
  diagramId: string;
  voided: boolean;
  reason?: string;
}

export type SetDiagramVoidResult =
  | { outcome: "diagram_void_updated"; duplicate: boolean; diagram: SessionDiagramRecord }
  | { outcome: "not_found"; diagramId: string }
  | SkippedResult;

export type SessionLinkRelation = "continues" | "related";

export type SessionLinkDirection = "continues" | "continued_by" | "related";

export interface SessionLinkRecord {
  sessionId: string;
  title: string;
  projectName?: string;
  completedAt: string;
  relation: SessionLinkDirection;
  voided?: boolean;
}

/** A page of a Session's links: the Session is not found (or not of a tracked project), or the cursor no longer applies. */
export type SessionLinkPageResult =
  | ({ outcome: "session_links_page"; sessionId: string } & CountedPage<SessionLinkRecord>)
  | { outcome: "not_found"; sessionId: string }
  | { outcome: "invalid_cursor"; reason: string };

/** Where a Session's Git facts were observed: the main checkout, a linked worktree by its name, or nothing recorded. */
export type ThreadWorkspace = { kind: "main" } | { kind: "worktree"; name: string } | { kind: "unrecorded" };

/** 0 first and latest, 1 still owes something, 2 overturned a decision, 3 continued twice, 4 left Knowledge, 9 other. */
export type ThreadLayer = 0 | 1 | 2 | 3 | 4 | 9;

export interface ThreadSessionRef {
  sessionId: string;
  title: string;
}

export interface ThreadMember extends ThreadSessionRef {
  completedAt: string;
  projectId: string;
  projectName: string;
  verificationStatus: StoredVerificationState;
  layer: ThreadLayer;
  openItemCount: number;
  pendingDecisionCount: number;
  /** The latest member's verification gaps, only when the first page of what the thread owes cannot hold them all. */
  gapCount?: number;
  rejectedDecisionCount: number;
  continuedByCount: number;
  knowledgeCount: number;
  workspace: ThreadWorkspace;
  /** The other Sessions this one continues, besides the one the thread follows. */
  alsoContinues: ThreadSessionRef[];
}

/** Members between two shown ones that are not listed. */
export interface ThreadFold {
  afterSessionId: string;
  beforeSessionId: string;
  count: number;
  owedCount: number;
  /** Members whose verification failed or that hold an overturned decision; an unreadable one is in `unreadableSessions`. */
  setbackCount: number;
  unreadableSessions?: number;
  lastAt: string;
  allSmooth: boolean;
}

export type ThreadRow = ({ kind: "session" } & ThreadMember) | ({ kind: "fold" } & ThreadFold);

export interface ThreadOwedThing extends ThreadSessionRef {
  completedAt: string;
  /** `gap`: one thing the thread's latest Session said it left unverified. */
  kind: "verification" | "gap" | "decision" | "outstanding";
  /** The verification status (`unreadable` where nobody can read it), or the gap's, the decision's or the item's text. */
  text: string;
}

/** A thread with its counts, over all its members. */
export interface ThreadSummary {
  startSessionId: string;
  startTitle: string;
  latestSessionId: string;
  latestTitle: string;
  latestAt: string;
  latestVerificationStatus: StoredVerificationState;
  projectId: string;
  projectName: string;
  sessionCount: number;
  voidedCount: number;
  owedCount: number;
  /** How many of its Sessions have a verification nobody can read; each is one of `owedCount`. */
  unreadableSessions?: number;
}

export type ThreadListResult =
  /** `total`: every thread of the filter, in the snapshot of this page. */
  ({ outcome: "threads_page"; total: number } & Page<ThreadSummary>) | { outcome: "invalid_cursor"; reason: string };

export type ThreadResult =
  | {
      outcome: "thread";
      sessionId: string;
      thread: ThreadSummary & { rows: ThreadRow[] };
      /** The first page of what the thread still owes, whatever the rows show. */
      owed: Page<ThreadOwedThing>;
    }
  | { outcome: "no_thread"; sessionId: string }
  | { outcome: "not_found"; sessionId: string };

export type ThreadOwedPageResult =
  | ({ outcome: "thread_owed_page"; sessionId: string; total: number } & Pick<ThreadSummary, "unreadableSessions"> &
      Page<ThreadOwedThing>)
  | { outcome: "not_found"; sessionId: string }
  | { outcome: "invalid_cursor"; reason: string };

export type ThreadSegmentPageResult =
  | ({ outcome: "thread_segment_page"; sessionId: string } & Page<ThreadMember>)
  | { outcome: "not_found"; sessionId: string }
  | { outcome: "invalid_cursor"; reason: string };

export interface LinkSessionsInput {
  sessionId: string;
  relatedSessionId: string;
  /** Absent: a pair that has a link keeps it as it is, and one that has none becomes `related`. */
  relation?: SessionLinkRelation;
  linked: boolean;
}

/** Why two Sessions cannot be linked, given with the sentence (`reason`) that says it. */
export const INVALID_LINK_CODES = ["same_session", "related_not_found", "related_not_tracked"] as const;
export type InvalidLinkCode = (typeof INVALID_LINK_CODES)[number];

export type LinkSessionsResult =
  | {
      outcome: "session_link_updated";
      duplicate: boolean;
      sessionId: string;
      /** The pair's link as stored now, seen from `sessionId`; absent when the pair has none. */
      relation?: SessionLinkDirection;
      /** The first page of the Session's links, with how many all its pages hold. */
      links: Page<SessionLinkRecord> & { total: number };
      /** `sessionId` is voided: the link is stored, and no list shows it. */
      voided?: true;
    }
  | { outcome: "not_found"; sessionId: string }
  | { outcome: "invalid_link"; sessionId: string; code: InvalidLinkCode; reason: string }
  | (Refused & { outcome: "skipped"; sessionId: string; projectStatus: PolicyStatus; reason: string });

export type VerificationUpdateSource = "web" | "agent";

export interface VerificationUpdateRecord extends Unreadable<"previous" | "resulting"> {
  id: string;
  source: VerificationUpdateSource;
  previous?: VerificationSummary;
  /** Left out only where nobody can read it. */
  resulting?: VerificationSummary;
  createdAt: string;
}

export interface EvidenceRecord {
  id: string;
  sessionId: string;
  projectId: string;
  kind: string;
  reference: string;
  summary?: string;
  capturedAt: string;
  voided?: VoidState;
}

export type VoidTargetType = "session" | "evidence";

export type SessionVoidedFilter = "exclude" | "include" | "only";

export interface VoidAuditRecord {
  id: string;
  targetType: VoidTargetType;
  targetId: string;
  action: "voided" | "restored";
  reason?: string;
  occurredAt: string;
}

export interface SetSessionVoidInput {
  sessionId: string;
  voided: boolean;
  /** Required when voiding. */
  reason?: string;
}

export interface UpdateSessionTitleInput {
  sessionId: string;
  title: string;
}

export type UpdateSessionTitleResult =
  | (SessionSideEffects & {
      outcome: "title_updated";
      duplicate: boolean;
      session: WorkSessionRecord;
      previousTitle: string;
      redactions?: RedactionSummary;
      privateTagWarnings?: PrivateTagWarnings;
    })
  | { outcome: "not_found"; sessionId: string }
  | (Refused & { outcome: "skipped"; sessionId: string; projectStatus: PolicyStatus; reason: string });

export interface SetEvidenceVoidInput {
  evidenceId: string;
  voided: boolean;
  reason?: string;
}

/** What voiding a Session leaves of the pending items it touched: nothing of it is written with the void. */
export interface SessionVoidItems {
  /** Its own items still to do: they leave the pending list with it, and come back when it is restored. */
  pending: number;
  /**
   * Items of other Sessions that are closed on its word, an item once: it was the last to close them, or a cleanup
   * review closed them on evidence it is part of. Voiding it leaves them closed, by a closer that stands no more.
   */
  closed: number;
}

export type SetSessionVoidResult =
  | (SessionSideEffects & {
      outcome: "session_void_updated";
      duplicate: boolean;
      session: WorkSessionRecord;
      redactions?: RedactionSummary;
      /** Where the call asked for a void, also one sent again. */
      outstandingItems?: SessionVoidItems;
    })
  | { outcome: "not_found"; sessionId: string }
  | (Refused & { outcome: "skipped"; sessionId: string; projectStatus: PolicyStatus; reason: string });

export interface VoidImpactPage {
  id: string;
  slug: string;
  title: string;
  /** The headings of the sections that cite the Session. */
  sections: string[];
}

export interface VoidImpactReport {
  id: string;
  /** Absent for a report over all projects. */
  projectId?: string;
  title: string;
  period: WorkReportPeriod;
  rangeFrom: string;
  rangeTo: string;
}

/** The active Knowledge that came from a Session: at most 50 items, `total` holds them all. */
export interface SourcedKnowledge {
  /** `forked`: on an undecided fork. `replaced`: what its review will name once the Session is voided. */
  items: Array<Pick<KnowledgeRecord, "id" | "title"> & { forked?: true } & Pick<KnowledgeReview, "replaced">>;
  total: number;
}

/**
 * What cites a Session that can be voided: the answer of the void itself when it would be refused or change nothing.
 * Each list holds at most 50 items; `total` and `count` hold them all.
 */
export type SessionVoidImpactResult =
  | {
      outcome: "session_void_impact";
      sessionId: string;
      pages: { items: VoidImpactPage[]; total: number };
      reports: { items: VoidImpactReport[]; count: number };
      /** The pages and reports in neither list because what they cite cannot be read; absent when every one could be. */
      unreadable?: { pages: number; reports: number };
      knowledge: SourcedKnowledge;
      /** The Knowledge candidates that came from it and wait: they wait no more until it is restored. */
      candidates: number;
      outstandingItems: SessionVoidItems;
    }
  | SetSessionVoidResult;

export type SessionDeletionImpactResult =
  | { outcome: "session_deletion_impact"; sessionId: string; knowledge: SourcedKnowledge }
  | { outcome: "not_found"; sessionId: string };

/** Reports whose stored source list cannot be read: at most 50 items, `count` holds them all. */
export interface UndeterminedReports {
  items: VoidImpactReport[];
  count: number;
}

/** What a permanent deletion of the project would leave because nobody can tell whether it cites the project. */
export type ProjectDeletionImpactResult =
  | { outcome: "project_deletion_impact"; projectId: string; undeterminedReports: UndeterminedReports }
  | { outcome: "not_found"; projectId: string };

export type SetEvidenceVoidResult =
  | { outcome: "evidence_void_updated"; duplicate: boolean; evidence: EvidenceRecord; redactions?: RedactionSummary }
  | { outcome: "not_found"; evidenceId: string }
  | (Refused & { outcome: "skipped"; evidenceId: string; projectStatus: PolicyStatus; reason: string });

export interface AttachEvidenceInput {
  sessionId: string;
  kind: string;
  reference: string;
  summary?: string;
  /** Corrects the voided record of this reference: the `voided.at` the caller read. */
  correctsVoidedAt?: string;
}

export interface AttachedEvidenceResult {
  outcome: "evidence_attached";
  duplicate: boolean;
  evidence: EvidenceRecord;
  redactions?: RedactionSummary;
}

/** The reference names a voided record: it stays voided and the text sent is not stored. */
export interface EvidenceVoidedResult {
  outcome: "evidence_voided";
  evidence: EvidenceRecord;
  reason: string;
}

export interface EvidenceNotFoundResult {
  outcome: "not_found";
  sessionId: string;
}

export interface EvidenceSkippedResult extends Refused {
  outcome: "skipped";
  sessionId: string;
  projectStatus: PolicyStatus;
  reason: string;
}

export interface ReplayConflictResult {
  outcome: "idempotency_conflict";
  /** What the key stored cannot be read, so nobody can tell whether this is the same request. */
  cause?: "unconfirmed";
  reason: string;
}

export type AttachEvidenceResult =
  AttachedEvidenceResult | EvidenceVoidedResult | EvidenceNotFoundResult | ReplayConflictResult | EvidenceSkippedResult;

/** The fields of a Knowledge record stored in one JSON cell each. */
export type KnowledgeCellField = "tags" | "references" | "appliesTo" | "review" | "conventionWithdrawal";

export interface KnowledgeRecord extends Unreadable<KnowledgeCellField> {
  id: string;
  projectId: string;
  projectName?: string;
  sessionId?: string;
  idempotencyKey: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags: string[];
  references: string[];
  status: KnowledgeStatus;
  createdAt: string;
  updatedAt: string;
  appliesTo: string[];
  lastConfirmedAt?: string;
  lastConfirmedSessionId?: string;
  supersedesId?: string;
  review?: KnowledgeReview;
  /** Computed on read, never stored; absent while the source is in order, unknown or permanently deleted. */
  sourceState?: KnowledgeSourceState;
  /** Set only by the user; cleared (and `conventionWithdrawal` written) when the item changes under the Agent's hands. */
  conventionConfirmedAt?: string;
  conventionWithdrawal?: KnowledgeConventionWithdrawal;
  /** Computed on read, never stored. */
  possiblyStale?: KnowledgeStaleness;
  /** Later Sessions with more than 20 changed files; they flag nothing. Only on a record opened by itself. */
  broadChangesSince?: number;
  evidence?: KnowledgeEvidence;
  forkedWith?: KnowledgeForkMark;
}

/** What an active item says while other active items replaced the same one and the user has not decided. */
export interface KnowledgeForkMark {
  /** The nearest replaced item the user has to decide about. */
  sourceId: string;
  /** Up to 3 of the active items on its other branches, then of the undecided forks before it. */
  ids: string[];
  /** All of them. */
  total: number;
}

export const KNOWLEDGE_FEEDBACK_KINDS = ["applied", "contradicted", "manual_confirm"] as const;
export type KnowledgeFeedbackKind = (typeof KNOWLEDGE_FEEDBACK_KINDS)[number];

export interface KnowledgeEvidence {
  confirmed: number;
  contradicted: number;
  lastConfirmedAt?: string;
  lastContradictedAt?: string;
}

export interface KnowledgeFeedbackRecord {
  id: string;
  kind: KnowledgeFeedbackKind;
  sessionId?: string;
  sessionTitle?: string;
  occurredAt: string;
  /** Set when a person withdrew it; it is listed for the record and counts for nothing. */
  reversedAt?: string;
}

/** What is wrong with the Session an item came from, the first that holds. `unreadable`: its verification may have failed. */
export type KnowledgeSourceState = "voided" | "verification_failed" | "unreadable";

/**
 * `contradicted`: the Session named reported that the item does not hold. `source_voided`: the Session named is the
 * item's source, it is voided, and neither a counted confirmation nor a convention mark supports the item; this one is
 * computed on read and never stored.
 */
export interface KnowledgeReview {
  reason: "contradicted" | "source_voided";
  sessionId?: string;
  at: string;
  /** With `source_voided`: the rule this one replaced, still archived. Nothing makes it active again by itself. */
  replaced?: { id: string; title: string };
  /** With more than one contradiction that stands: their Sessions by id, the first `KNOWLEDGE_REVIEW_SESSIONS_MAX`. */
  sessionIds?: string[];
}

export const KNOWLEDGE_REVIEW_SESSIONS_MAX = 20;

/** The Sessions whose contradictions a read of the record showed, for `UpdateKnowledgeInput.seenContradictions`. */
export function contradictionsShown(review: KnowledgeReview | undefined): string[] {
  if (review?.reason !== "contradicted") return [];
  return review.sessionIds ?? (review.sessionId ? [review.sessionId] : []);
}

export const KNOWLEDGE_CONVENTION_LIMIT = 5;
export const KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS = [
  "unmarked",
  "archived",
  "superseded",
  "needs_review",
  "agent_edit",
  "import_cap",
  "import_changed",
] as const;
export type KnowledgeConventionWithdrawalReason = (typeof KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS)[number];
export const KNOWLEDGE_CONVENTION_ACTORS = ["user", "agent", "system"] as const;
export type KnowledgeConventionActor = (typeof KNOWLEDGE_CONVENTION_ACTORS)[number];

export interface KnowledgeConventionWithdrawal {
  at: string;
  by: KnowledgeConventionActor;
  reason: KnowledgeConventionWithdrawalReason;
}

/**
 * What a withdrawal says of the mark: a `person` wants none, a `doubt` waits for a person, and a `consequence` of
 * something else says nothing of it, so the mark may come back with what it went with.
 */
export type KnowledgeConventionAnswer = "person" | "doubt" | "consequence";

const ANSWER_BY_REASON: Record<KnowledgeConventionWithdrawalReason, KnowledgeConventionAnswer> = {
  unmarked: "person",
  needs_review: "doubt",
  archived: "consequence",
  superseded: "consequence",
  agent_edit: "consequence",
  import_cap: "consequence",
  import_changed: "consequence",
};
/** A person's withdrawal is their answer whatever the reason; of the others the reason tells. */
const ANSWER_BY_ACTOR: Record<KnowledgeConventionActor, KnowledgeConventionAnswer | "by_reason"> = {
  user: "person",
  agent: "by_reason",
  system: "by_reason",
};

const answerIn = <Word extends string, Answer>(table: Record<Word, Answer>, word: string | undefined) =>
  word !== undefined && Object.hasOwn(table, word) ? table[word as Word] : "person";

/** The one reading of a withdrawal. A word only a newer version knows, from its file, brings no mark back by itself. */
export function conventionAnswer(withdrawal: Partial<Record<"by" | "reason", string>>): KnowledgeConventionAnswer {
  const answer = answerIn(ANSWER_BY_ACTOR, withdrawal.by);
  return answer === "by_reason" ? answerIn(ANSWER_BY_REASON, withdrawal.reason) : answer;
}

export const KNOWLEDGE_STALENESS_REASONS = ["applies_to_changed", "broad_applies_to"] as const;
export type KnowledgeStalenessReason = (typeof KNOWLEDGE_STALENESS_REASONS)[number];

export interface KnowledgeAppliesToBreadth {
  /** Touching Sessions divided by `sessions`, rounded to 3 decimals. */
  share: number;
  /** The Sessions compared: the project's newest (up to `windowLimit`) with 1-20 changed files, not only later ones. */
  sessions: number;
  /** How many of the newest the share is of by definition: more in the project do not make it a cut answer. */
  windowLimit: number;
  /** Of those newest, the Sessions whose changed files nobody can read: they are in no other number here. */
  unreadable?: number;
}

export interface KnowledgeWriteBreadth extends KnowledgeAppliesToBreadth {
  broad: boolean;
}

export interface KnowledgeStaleness {
  /** The newest later Session with at most 20 changed files that touched a matching path. */
  sessionId: string;
  sessionTitle: string;
  completedAt: string;
  paths: string[];
  /** How many later Sessions with at most 20 changed files touched matching paths. Only on a record opened by itself. */
  sessionCount?: number;
  /** Of `sessionCount`, the Sessions that changed a path this Knowledge mentions. Labels only; never part of the flag decision. */
  directSessions?: number;
  /** Of `sessionCount`, the Sessions that changed only other paths its `appliesTo` covers. */
  areaSessions?: number;
  reason: KnowledgeStalenessReason;
  appliesToBreadth?: KnowledgeAppliesToBreadth;
}

export const KNOWLEDGE_AUDIT_ACTIONS = ["created", "updated", "archived", "restored"] as const;
export type KnowledgeAuditAction = (typeof KNOWLEDGE_AUDIT_ACTIONS)[number];

/**
 * What became of the convention mark a restored item had lost with its archive: back, or why not. `unreadable`:
 * nobody can read what was marked, or who took the mark; `text_changed`: the text is not the one that was marked.
 */
export const KNOWLEDGE_CONVENTION_PUT_BACKS = [
  "restored",
  "unreadable",
  "text_changed",
  "not_active",
  "needs_review",
  "convention_limit_reached",
] as const;
export type KnowledgeConventionPutBack = (typeof KNOWLEDGE_CONVENTION_PUT_BACKS)[number];

/** An item as its history keeps it after a change. */
export interface KnowledgeSnapshot extends KnowledgeRecord {
  /** Who wrote it; absent on a change of its state alone and on one from before this was kept. */
  writer?: KnowledgeConventionActor;
  /** What a person's restore was answered of the mark, so that the same restore sent again is answered the same. */
  conventionPutBack?: KnowledgeConventionPutBack;
}

/** A change of a Knowledge record; `unreadable` when the snapshot it left does not read as a record. */
export type KnowledgeAuditRecord = {
  id: string;
  knowledgeId: string;
  projectId: string;
  action: KnowledgeAuditAction;
  changedFields: string[];
  occurredAt: string;
} & (
  | { unreadable: true; before?: never; after?: never }
  | {
      unreadable?: Array<"before" | "changedFields">;
      /** Missing on a creation, and where `unreadable` names it. */
      before?: KnowledgeRecord;
      after: KnowledgeSnapshot;
    }
);

export interface RecordKnowledgeInput {
  projectRoot: string;
  idempotencyKey: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  sessionId?: string;
  tags?: string[];
  references?: string[];
  appliesTo?: string[];
  supersedesId?: string;
  review?: KnowledgeVerdictInput;
}

/** What an Agent sends to archive, replace or confirm Knowledge a person stands behind: the state it read, and why. */
export interface KnowledgeVerdictInput {
  seen: string;
  reason: string;
}

/** Why a general Knowledge tool did not touch Knowledge a person stands behind. */
export const KNOWLEDGE_VERDICT_REFUSALS = [
  "review_needed",
  "read_again",
  "person_only",
  "overturned_by_person",
] as const;
export type KnowledgeVerdictRefusal = (typeof KNOWLEDGE_VERDICT_REFUSALS)[number];

export interface KnowledgeVerdictRefusedResult {
  outcome: "rejected";
  reason: KnowledgeVerdictRefusal;
  /** The Knowledge a person stands behind. */
  knowledgeId: string;
  fix: string;
}

/** Why a Knowledge write asks for attention. */
export const KNOWLEDGE_WARNING_CODES = [
  "supersedes_not_found",
  "convention_withdrawn",
  "applies_to_broad",
  "breadth_unchecked",
  "contradictions_not_named",
] as const;
export type KnowledgeWarningCode = (typeof KNOWLEDGE_WARNING_CODES)[number];

export interface RecordedKnowledgeResult {
  outcome: "knowledge_recorded";
  duplicate: boolean;
  knowledge: KnowledgeRecord;
  /** Present only while `possiblyStale` could not be told. */
  completeness?: PendingCompleteness;
  warnings?: string[];
  /** The code of each warning, in the same order. */
  warningCodes?: KnowledgeWarningCode[];
  appliesToBreadth?: KnowledgeWriteBreadth;
  redactions?: RedactionSummary;
}

/** Every field an edit of a Knowledge record can change, as an audit names them: what a person reads and judges. */
export const KNOWLEDGE_CONTENT_FIELDS = ["kind", "title", "body", "tags", "references", "status", "appliesTo"] as const;
export type KnowledgeContentField = (typeof KNOWLEDGE_CONTENT_FIELDS)[number];
export type KnowledgeContent = Pick<KnowledgeRecord, KnowledgeContentField>;

export function knowledgeContentOf(record: KnowledgeContent): KnowledgeContent {
  const { kind, title, body, tags, references, status, appliesTo } = record;
  return { kind, title, body, tags, references, status, appliesTo };
}

/**
 * What a person's screen shows of a record: its content, and whether it is a convention with the time of that mark or
 * of its withdrawal, so a mark set and taken away again is told from one nobody touched.
 */
export type KnowledgeSeen = KnowledgeContent & Pick<KnowledgeRecord, "conventionConfirmedAt" | "conventionWithdrawal">;

export function knowledgeSeenOf(record: KnowledgeSeen): KnowledgeSeen {
  const { conventionConfirmedAt, conventionWithdrawal } = record;
  return {
    ...knowledgeContentOf(record),
    ...(conventionConfirmedAt ? { conventionConfirmedAt } : {}),
    ...(conventionWithdrawal ? { conventionWithdrawal } : {}),
  };
}

/**
 * What each judgement of a person rests on: it is stored only while these are as their screen showed them. An edit
 * rests on the fields it writes over. The table in docs/rest-api.md is this one.
 */
export const KNOWLEDGE_WRITE_BASIS = {
  confirm: ["title", "body", "appliesTo"],
  status: ["title", "body", "status"],
  convention: ["title", "body", "appliesTo", "conventionConfirmedAt", "conventionWithdrawal"],
} as const satisfies Record<string, ReadonlyArray<keyof KnowledgeSeen>>;

/** What a person's write of a Knowledge record says of itself. */
export interface KnowledgePersonWrite {
  /** The record as their screen showed it. Without it nothing is compared. */
  basedOn?: KnowledgeSeen;
  /** A UUID of this one operation, sent again when its answer was lost. It becomes the id of its audit row. */
  operationId?: string;
}

/** The record no longer holds what the write was based on; nothing was written. */
export interface KnowledgeVersionConflictResult {
  outcome: "version_conflict";
  reason: string;
  /** The record as it is now. */
  knowledge: KnowledgeRecord;
}

export interface UpdateKnowledgeInput {
  projectRoot: string;
  knowledgeId: string;
  kind?: KnowledgeKind;
  title?: string;
  body?: string;
  tags?: string[];
  references?: string[];
  status?: KnowledgeStatus;
  appliesTo?: string[];
  confirm?: boolean;
  /** With `confirm`: what the reader was shown (`contradictionsShown`). A contradiction it does not name still stands. */
  seenContradictions?: string[];
  review?: KnowledgeVerdictInput;
}

export interface UpdatedKnowledgeResult {
  outcome: "knowledge_updated";
  knowledge: KnowledgeRecord;
  /** The fields an Agent's update replaced whose text may be the user's; the item's history keeps it. */
  replaced?: ReplacedText[];
  /** On a person's restore of an item that had lost its convention mark, unless a person had taken the mark away. */
  convention?: KnowledgeConventionPutBack;
  /** Present only while `possiblyStale` could not be told. */
  completeness?: PendingCompleteness;
  redactions?: RedactionSummary;
  warnings?: string[];
  /** The code of each warning, in the same order. */
  warningCodes?: KnowledgeWarningCode[];
  appliesToBreadth?: KnowledgeWriteBreadth;
}

/** Why a record cannot be marked as a project convention now. */
export type KnowledgeConventionRefusal = Exclude<
  KnowledgeConventionPutBack,
  "restored" | "unreadable" | "text_changed"
>;

export interface SetKnowledgeConventionInput extends KnowledgePersonWrite {
  projectRoot: string;
  knowledgeId: string;
  confirmed: boolean;
}

export type SetKnowledgeConventionResult =
  | {
      outcome: "knowledge_updated";
      /** This operation was stored before; the record is as it is now. */
      duplicate?: true;
      knowledge: KnowledgeRecord;
      conventionCount: number;
      /** Present only while `possiblyStale` could not be told. */
      completeness?: PendingCompleteness;
    }
  | { outcome: "not_found"; knowledgeId: string }
  | { outcome: "rejected"; reason: KnowledgeConventionRefusal; knowledgeId: string }
  | KnowledgeVersionConflictResult
  | ReplayConflictResult
  | KnowledgeSkippedResult;

/** The replacements of one Knowledge item, for the user who decides which of them holds. */
export interface KnowledgeForkResult {
  outcome: "knowledge_fork";
  /** The replaced item. */
  replaced: KnowledgeRecord;
  /** Two branches or more with an active item, and no decision to keep them all. */
  open: boolean;
  /** The direct replacements with an active item, themselves or later in their line, and those active items. */
  branches: Array<{ id: string; ruleIds: string[] }>;
  /** The active items of every branch: what "keep them all" has to name. */
  ruleIds: string[];
  /** The first 20 of `ruleIds` in full. */
  rules: KnowledgeRecord[];
  /** `rules` does not hold all of `ruleIds`: read the others one by one. */
  rulesTruncated?: true;
  /** Why the records carry no `possiblyStale` although one may be stale; absent when they say all there is. */
  completeness?: PendingCompleteness;
}

export type KnowledgeForkQueryResult = KnowledgeForkResult | KnowledgeUpdateNotFoundResult | KnowledgeSkippedResult;

export interface KeepKnowledgeForkInput {
  projectRoot: string;
  knowledgeId: string;
  /** Every active rule the person was shown. */
  ruleIds: string[];
  /** Those rules as their screen showed them. Without it only the ids are compared. */
  seenRules?: (KnowledgeContent & { id: string })[];
}

export type KeepKnowledgeForkResult =
  | { outcome: "knowledge_fork_kept"; knowledgeId: string; ruleIds: string[]; duplicate: boolean }
  /** `ruleIds` is what holds now; nothing was written. */
  | { outcome: "rejected"; reason: "fork_changed"; knowledgeId: string; ruleIds: string[] }
  | KnowledgeUpdateNotFoundResult
  | KnowledgeSkippedResult;

export interface KnowledgeRestoreRejectedResult {
  outcome: "rejected";
  reason: "superseded_by_active";
  knowledgeId: string;
  successorId: string;
}

export interface KnowledgeUpdateNotFoundResult {
  outcome: "not_found";
  knowledgeId: string;
}

export type UpdateKnowledgeResult =
  | UpdatedKnowledgeResult
  | KnowledgeUpdateNotFoundResult
  | KnowledgeRestoreRejectedResult
  | KnowledgeVerdictRefusedResult
  | KnowledgeSkippedResult;

export interface UpdateKnowledgeByPersonInput extends UpdateKnowledgeInput, KnowledgePersonWrite {}

/** This operation was stored before; the record is as it is now. */
export interface StoredBeforeResult extends UpdatedKnowledgeResult {
  duplicate: true;
}

/** What a person's write is answered besides what every update is. */
export type KnowledgePersonWriteAnswer = StoredBeforeResult | KnowledgeVersionConflictResult | ReplayConflictResult;

export type UpdateKnowledgeByPersonResult = UpdateKnowledgeResult | KnowledgePersonWriteAnswer;

export interface KnowledgeSessionNotFoundResult {
  outcome: "not_found";
  sessionId: string;
}

export interface KnowledgeSkippedResult extends Refused {
  outcome: "skipped";
  projectRoot: string;
  projectStatus: PolicyStatus;
  reason: string;
}

export type RecordKnowledgeResult =
  | RecordedKnowledgeResult
  | KnowledgeSessionNotFoundResult
  | ReplayConflictResult
  | KnowledgeVerdictRefusedResult
  | KnowledgeSkippedResult;

export interface KnowledgeQuery {
  projectRoot?: string;
  projectId?: string;
  q?: string;
  query?: string;
  kind?: KnowledgeKind;
  status?: KnowledgeStatus;
  limit?: number;
  page?: number;
  pageSize?: number;
  view?: "full" | "compact";
  convention?: boolean;
  /**
   * Only the Knowledge in doubt: a pending review, or later Sessions that changed its appliesTo. The attention list
   * holds a reminder for each of them, and others besides, such as two rules that replace the same item.
   */
  possiblyStale?: boolean;
  /** Only active Knowledge with no live usage report or confirmation (no `evidence`). */
  unreported?: boolean;
}

export interface PageInfo {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  from: number;
  to: number;
  hasPrevious: boolean;
  hasNext: boolean;
  truncated: boolean;
}

/**
 * What frames a page of the Agent's Session list besides its items: the scoped read's project, the filter's warnings
 * and the scan windows its search can hit (their widest form, `widestCompleteness`, is reserved before rows are read).
 */
export interface SessionListFrame {
  project?: { id: string; name: string };
  warnings: string[];
  windows: string[];
}

/** A page read by cursor: the same rows and order as `SessionListResult`, continued from `completeness.nextCursor`. */
export interface SessionCursorListResult {
  outcome: "sessions";
  /** An Agent read scoped to one project names it once here. */
  project?: { id: string; name: string };
  items: WorkSessionRecord[];
  /** REST only: Knowledge whose source is a Session of this page, by Session ID; Sessions with none are left out. */
  createdKnowledge?: Record<string, number>;
  completeness: Completeness;
  /** The Agent's first page only: how many Sessions all pages hold. */
  total?: number;
  /** The zone of the calendar-date filters, when the list had one. */
  timeZone?: string;
  warnings?: string[];
  searchSkippedRecords?: number;
  /** As `SessionListResult.unreadableSessions`, on the first page. */
  unreadableSessions?: SessionListResult["unreadableSessions"];
}

export interface SessionListResult {
  outcome: "sessions";
  items: WorkSessionRecord[];
  /** REST only: Knowledge whose source is a Session of this page, by Session ID; Sessions with none are left out. */
  createdKnowledge?: Record<string, number>;
  pageInfo: PageInfo;
  /** The zone of the calendar-date filters, when the list had one. */
  timeZone?: string;
  warnings?: string[];
  /**
   * Sessions the list may miss because nobody can read a part of them, by what left them out: the filter by verification,
   * or the searched words, which can be in the unreadable part. Absent for none.
   */
  unreadableSessions?: { verification?: number; searchedText?: number };
}

/**
 * Where one Session stands in a filtered Sessions list, in the list's order across all its pages: `position` is 1 for
 * the first row.
 */
export interface AdjacentSessions {
  outcome: "adjacent";
  previousId: string | null;
  nextId: string | null;
  position: number;
  total: number;
  warnings?: string[];
  /** As that of the list. */
  unreadableSessions?: SessionListResult["unreadableSessions"];
}

/** `not_found`: no such Session, or the filter does not list it, perhaps as it is one of `unreadableSessions`. */
export type AdjacentSessionsResult =
  AdjacentSessions | ({ outcome: "not_found" } & Pick<AdjacentSessions, "unreadableSessions">) | ProjectIdSkippedResult;

export interface CompactKnowledgeItem {
  id: string;
  projectId: string;
  projectName?: string;
  kind: KnowledgeKind;
  status: KnowledgeStatus;
  title: string;
  updatedAt: string;
  appliesToCount?: number;
  needsReview?: true;
  sourceState?: KnowledgeSourceState;
  /** Another active item replaced the same one and the user has not decided; work_get_knowledge_history names it. */
  forked?: true;
}

export interface KnowledgeQueryResult<Item = KnowledgeRecord> {
  outcome: "knowledge";
  project?: ProjectRecord;
  projects: ProjectRecord[];
  items: Item[];
  pageInfo: PageInfo;
  warnings?: string[];
  /** Present only while the answer lacks something: `possiblyStale` could not be told of every record. */
  completeness?: PendingCompleteness;
}

export type KnowledgeSearchResult = KnowledgeQueryResult | KnowledgeSkippedResult;

export type KnowledgeSearchMatch = "strict" | "relaxed" | "none";

export interface RelaxedKnowledgeMatch {
  id: string;
  projectId: string;
  projectName?: string;
  kind: KnowledgeKind;
  status: KnowledgeStatus;
  title: string;
  /** At most 3 entries; appliesToOmittedCount counts the rest. */
  appliesTo?: string[];
  appliesToOmittedCount?: number;
  matchedTerms: string[];
  matchedPaths?: string[];
  /** Up to 400 characters of the body around the matched terms; excerptTruncated marks a cut body. */
  excerpt: string;
  excerptTruncated?: true;
  possiblyStale?: true;
  staleReason?: "broad_applies_to";
  forked?: true;
  needsReview?: true;
  sourceState?: KnowledgeSourceState;
}

/**
 * What frames a page of the Agent's Knowledge list besides its items: the scoped read's project, the projects it reads
 * and the filter's warnings (with a query, the longest skipped-records warning is reserved before rows are read).
 */
export interface KnowledgeListFrame {
  project?: ProjectRecord;
  projects: ProjectRecord[];
  warnings: string[];
  /** The scan windows its search can hit, as `SessionListFrame.windows`. */
  windows: string[];
  /** A query's answer: how it matched (a page with items is a strict match) and the cut query it used. */
  match?: "strict";
  effectiveQuery?: string;
}

/** The Agent's Knowledge list, by cursor only; with `budget`, each page is the longest prefix that fits the answer. */
export interface KnowledgeCursorQuery<Item = KnowledgeRecord> extends Omit<
  KnowledgeQuery,
  "page" | "pageSize" | "view"
> {
  cursor?: string;
  budget?: AnswerBudget<Item, KnowledgeListFrame>;
}

/** A page of the Agent's Knowledge list: display order (newest edit first); `completeness.nextCursor` continues. */
export interface KnowledgeCursorResult<Item = KnowledgeRecord> {
  outcome: "knowledge";
  project?: ProjectRecord;
  projects: ProjectRecord[];
  items: Item[];
  completeness: Completeness;
  /** First page only: how many records `items` holds over all pages. Absent when a filter by doubt could not be told in full. */
  total?: number;
  warnings?: string[];
  searchSkippedRecords?: number;
}

export interface AgentKnowledgeQueryResult<Item = KnowledgeRecord> extends KnowledgeCursorResult<Item> {
  match?: KnowledgeSearchMatch;
  relaxedMatches?: RelaxedKnowledgeMatch[];
  otherStatusMatches?: Partial<Record<KnowledgeStatus, number>>;
  otherStatusFullMatches?: Partial<Record<KnowledgeStatus, number>>;
  effectiveQuery?: string;
  queryTruncated?: true;
  termHits?: RecallTermHits[];
  termHitsTruncated?: true;
  hint?: string;
}

export type AgentKnowledgeQueryAnswer<Item = KnowledgeRecord> =
  AgentKnowledgeQueryResult<Item> | KnowledgeSkippedResult | { outcome: "invalid_cursor"; reason: string };

export interface KnowledgeHistoryQuery {
  /** Left out, the Knowledge's own project is the one checked. */
  projectRoot?: string;
  knowledgeId: string;
  /** Rows per list and page (1–200, default 100). */
  limit?: number;
  /** A `nextCursor` from either list; the answer is then that list's next page alone. */
  cursor?: string;
  /** `current` answers with the record as it is, `changes` with what each audit row changed; default `full`. */
  view?: "full" | "current" | "changes";
}

/** The record as it is now, with its trust; no audit row is read. */
export interface KnowledgeCurrentResult {
  outcome: "knowledge_current";
  project: Pick<ProjectRecord, "id" | "name">;
  knowledge: KnowledgeRecord;
  /** Present only when what later work says of the record could not be told in full. */
  completeness?: PendingCompleteness;
  /** The record's state as read, for an Agent's `review.seen`. */
  seen: string;
}

/**
 * One audit row without what it left as it was: `before` and `after` hold the fields of `changedFields` (a field the
 * snapshot does not carry is left out), and a creation holds the whole first record as `after`. A snapshot that cannot
 * be read is treated as in `KnowledgeAuditRecord`.
 */
export type KnowledgeChange = {
  id: string;
  action: KnowledgeAuditAction;
  occurredAt: string;
  changedFields: string[];
} & (
  | { unreadable: true; before?: never; after?: never }
  | {
      /** With `changedFields`, which fields changed is not known, and neither snapshot names one. */
      unreadable?: Array<"before" | "changedFields">;
      before?: Partial<KnowledgeRecord>;
      after: Partial<KnowledgeRecord>;
    }
);

/** The changes, newest first, paged by the cursor of the audit history. */
export interface KnowledgeChangesResult {
  outcome: "knowledge_changes";
  knowledgeId: string;
  changes: CountedPage<KnowledgeChange>;
}

export interface KnowledgeHistoryQueryResult {
  outcome: "knowledge_history";
  project: ProjectRecord;
  knowledge: KnowledgeRecord;
  /** Present only when what later work says of the record could not be told in full. */
  completeness?: PendingCompleteness;
  /** Audit rows, newest first. */
  history: CountedPage<KnowledgeAuditRecord>;
  /** Confirmations and contradictions, newest first; a withdrawn one carries `reversedAt` and counts for nothing. */
  feedback: CountedPage<KnowledgeFeedbackRecord>;
}

/** The next page of one list, answering a `cursor`. */
export type KnowledgeHistoryPageResult =
  | { outcome: "knowledge_history_page"; list: "history"; items: KnowledgeAuditRecord[]; completeness: Completeness }
  | {
      outcome: "knowledge_history_page";
      list: "feedback";
      items: KnowledgeFeedbackRecord[];
      completeness: Completeness;
    };

export interface KnowledgeHistoryNotFoundResult {
  outcome: "not_found";
  knowledgeId: string;
}

/** `projectRoot` is there only when the read named one: a read by Knowledge id alone is told no folder. */
export interface KnowledgeHistorySkippedResult extends Omit<KnowledgeSkippedResult, "projectRoot"> {
  projectRoot?: string;
  knowledgeId: string;
}

export type KnowledgeHistoryResult =
  | KnowledgeHistoryQueryResult
  | KnowledgeHistoryPageResult
  | KnowledgeCurrentResult
  | KnowledgeChangesResult
  | KnowledgeHistoryNotFoundResult
  | KnowledgeHistorySkippedResult
  | { outcome: "invalid_cursor"; reason: string };

export const GRAPH_NODE_KINDS = ["project", "session", "knowledge", "evidence", "file"] as const;
export type GraphNodeKind = (typeof GRAPH_NODE_KINDS)[number];
export const GRAPH_EDGE_KINDS = [
  "contains",
  "changed_file",
  "has_knowledge",
  "has_evidence",
  "session_link",
  "co_changed",
] as const;
export type GraphEdgeKind = (typeof GRAPH_EDGE_KINDS)[number];

export interface GraphNode extends Unreadable<"changedFiles"> {
  id: string;
  kind: GraphNodeKind;
  label: string;
  projectId?: string;
  sessionId?: string;
  /** `verification` is a Session node's, as the screens show it; `sourceState` a Knowledge node's. */
  metadata: Record<string, string | number | boolean> & {
    verification?: StoredVerificationState;
    sourceState?: KnowledgeSourceState;
  };
}

export type GraphEdgeProvenance = "recorded" | "derived";

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: GraphEdgeKind;
  provenance: GraphEdgeProvenance;
  reason?: string;
}

export type GraphNodeTotals = Record<GraphNodeKind, number>;

export interface GraphQuery {
  projectRoot?: string;
  projectId?: string;
  limit?: number;
  maxNodes?: number;
  maxEdges?: number;
  pageSize?: number;
  cursor?: string;
  /** Adds derived co_changed edges between loaded files (hidden by default). */
  includeDerived?: boolean;
  /** Sessions two files must share to get a co_changed edge (default 3). */
  coChangeMinSessions?: number;
}

export interface GraphPathQuery {
  projectRoot?: string;
  projectId?: string;
  from: string;
  to: string;
  includeDerived?: boolean;
  /** Of the reasons in the answer; zh-TW when absent. */
  language?: "zh-TW" | "en-US";
}

export interface GraphPathStep {
  from: GraphNode;
  to: GraphNode;
  edge: GraphEdge;
  reason: string;
}

export type GraphPathResult =
  | {
      outcome: "graph_path";
      found: boolean;
      steps: GraphPathStep[];
      searchedNodes: number;
      reason?: string;
      /**
       * `partial` when a budget stopped the search before it proved the answer: `found: false` is then not evidence of
       * absence, and a found path is real but not proven shortest. `unresumable` names the budget that cut it.
       */
      completeness: Completeness;
    }
  | GraphSkippedResult;

export interface GraphPageInfo {
  unit: "sessions";
  /** The part of the walk the next page resumes in (the last part when there is none). */
  phase: "projects" | "sessions" | "project_knowledge";
  /** The most Sessions a page starts. */
  pageSize: number;
  hasNext: boolean;
}

export interface GraphTruncation {
  nodeLimit: number;
  edgeLimit: number;
  nodesTruncated: boolean;
  edgesTruncated: boolean;
}

/**
 * One page of the graph walk: projects, then Sessions newest first (each with its files, Knowledge, Evidence and
 * links), then Knowledge without a Session in the scope. A request without a cursor is the first page.
 */
export interface GraphResult {
  outcome: "graph";
  project?: ProjectRecord;
  projects: ProjectRecord[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** First page only (no cursor): counts over the whole scope, not the page. */
  totalNodes?: number;
  totalEdges?: number;
  totalNodesByKind?: GraphNodeTotals;
  /** First page only: Sessions whose list of files nobody can read, so the totals lack what it names; none where all can. */
  unreadableSessions?: { changedFiles: number };
  sourceProjectIds: string[];
  sourceSessionIds: string[];
  /** Either flag is set exactly when `completeness` is partial: the walk continues on a later page. */
  truncation: GraphTruncation;
  pageInfo: GraphPageInfo;
  /** `partial` with `nextCursor` while the walk has more pages; a page may be short, even empty, and still carry one. */
  completeness: Completeness;
  cursor?: string;
  nextCursor?: string;
}

export interface GraphSkippedResult extends Refused {
  outcome: "skipped";
  projectRoot: string;
  projectStatus: PolicyStatus;
  reason: string;
}

export type GraphQueryResult = GraphResult | GraphSkippedResult | { outcome: "invalid_cursor"; reason: string };

export interface DashboardSummary {
  trackedProjects: number;
  activeProjects: number;
  finalizedSessions: number;
  recentSessions: WorkSessionRecord[];
}

export const REPORT_PERIODS = ["day", "week", "month", "quarter", "year"] as const;

export type ReportPeriod = (typeof REPORT_PERIODS)[number];
export const WORK_REPORT_PERIODS = [...REPORT_PERIODS, "custom"] as const;
export type WorkReportPeriod = (typeof WORK_REPORT_PERIODS)[number];
export type ReportTrendGranularity = "day" | "month";
export const REPORT_EXPORT_FORMATS = ["json", "markdown"] as const;
export type ReportExportFormat = (typeof REPORT_EXPORT_FORMATS)[number];
export const REPORT_SYNTHESIS_STATUSES = requestStatuses("report_synthesis_requests");
export type ReportSynthesisStatus = (typeof REPORT_SYNTHESIS_STATUSES)[number];
export const REPORT_SYNTHESIS_SCOPE_TYPES = ["all", "project"] as const;
export type ReportSynthesisScopeType = (typeof REPORT_SYNTHESIS_SCOPE_TYPES)[number];
export const METADATA_BACKFILL_REQUEST_STATUSES = requestStatuses("metadata_backfill_requests");
export type MetadataBackfillRequestStatus = (typeof METADATA_BACKFILL_REQUEST_STATUSES)[number];
export const METADATA_BACKFILL_SCOPE_TYPES = ["all", "project"] as const;
export type MetadataBackfillScopeType = (typeof METADATA_BACKFILL_SCOPE_TYPES)[number];

export interface ReportRange {
  from: string;
  to: string;
}

export interface ReportProjectSummary {
  projectId: string;
  projectName: string;
  sessionCount: number;
  eventCount: number;
  /** The project's Sessions among the listed ones; `sessionCount` counts all of the period's. */
  sourceSessionIds: string[];
}

export interface ReportMetricComparison {
  current: number;
  previous: number;
  delta: number;
  direction: "up" | "down" | "flat";
}

export interface ReportComparison {
  sessions: ReportMetricComparison;
  events: ReportMetricComparison;
  /** `previousUnreadable`: Sessions of the period before whose files nobody can read, so `previous` counts none of them. */
  changedFiles: ReportMetricComparison & { previousUnreadable?: number };
}

export interface ReportTrendPoint {
  date: string;
  sessions: number;
  events: number;
}

/** A four-hour slot of the local day (startHour 0, 4, … 20), counted by Session completion time. */
export interface ReportTimeSlot {
  startHour: number;
  sessions: number;
  events: number;
}

export type ReportInsightKind = "verification" | "metadata" | "event" | "hotspot";

export interface ReportInsight {
  kind: ReportInsightKind;
  label: string;
  detail: string;
  /** Every Session of the period the insight counts; `sourceSessionIds` names those among the listed ones. */
  sourceSessionCount: number;
  sourceSessionIds: string[];
}

/** A closing or note an Agent wrote with its work; what the server noted of itself is none. */
export interface ReportNote {
  sessionId: string;
  sessionTitle: string;
  projectName?: string;
  summary: string;
  occurredAt: string;
}

/** The notes of the period's finished work, the newest first. */
export interface ReportNotes {
  /** How many the period has; more than `items` when a report lists only the newest of them. */
  total: number;
  items: ReportNote[];
}

/** The decisions of the period's finished work, the ones that wait for the user too, newest work first. */
export interface ReportDecisions {
  /** How many the period has; more than `items` when a report lists only the first of them. */
  total: number;
  items: SessionDecisionRecord[];
}

export const REPORT_EVIDENCE_KINDS = ["handoff", "verification", "changed-files", "event", "attached"] as const;
export type ReportEvidenceKind = (typeof REPORT_EVIDENCE_KINDS)[number];

export interface ReportEvidence {
  sessionId: string;
  sessionTitle: string;
  projectName?: string;
  kind: ReportEvidenceKind;
  label: string;
  detail: string;
  reference?: string;
  /**
   * The attachment's own id (`evidence.id`), on `attached` evidence only: it names one attachment even when another of
   * the Session has the same kind or the same text. No upgrade rewrites it and an export writes it as is; an import keeps
   * it, unless this database already holds the same attachment (Session, kind, reference), whose own id then stands.
   */
  evidenceId?: string;
}

export interface ReportSpanningSession {
  id: string;
  title: string;
  projectName?: string;
  startedAt?: string;
  completedAt: string;
  updatedAt: string;
}

export type ReportSpanningList = "startedEarlier" | "continuedLater" | "updatedInPeriod";

export type ReportSpanningSessions = Record<ReportSpanningList, ReportSpanningSession[]> & {
  /** How many Sessions each list that is cut has over the whole period; a list not named here is whole. */
  total?: Partial<Record<ReportSpanningList, number>>;
};

export interface ReportInProgressSessions {
  total: number;
  sessions: ReportSpanningSession[];
}

/** What a report period did to Knowledge, in the report's project scope. */
export interface ReportKnowledgeCounts {
  /** Items created in the period, whatever became of them since. */
  created: number;
  /**
   * Items revised in the period, each counted once: superseded (archived, with a successor of its project created in
   * the period) or contradicted (a feedback of the period that was not withdrawn).
   */
  revised: number;
}

/** Sessions a report's totals count, but not this part of them, because nobody can read it. */
export interface UnreadableReportSessions {
  changedFiles?: number;
  /** In no count of `verification`. */
  verification?: number;
}

export interface WorkReport {
  outcome: "report";
  period: WorkReportPeriod;
  range: ReportRange;
  previousRange: ReportRange;
  /** IANA time zone of the host that computed the calendar-date range. */
  timezone: string;
  project?: ProjectRecord;
  periodSummary: string;
  sourceSessionIds: string[];
  sessions: WorkSessionRecord[];
  /** Partial (window report.sessions) when the period has more Sessions than the listed newest 200. */
  completeness: ScanCompleteness;
  completedWork: WorkSessionRecord[];
  projects: ReportProjectSummary[];
  totals: {
    sessions: number;
    events: number;
    changedFiles: number;
    changedFilesOversizedSessions: number;
    /** The in_progress count is always 0: start records are listed under `inProgress`. */
    verification: Record<ReportVerificationStatus, number>;
    /** Sessions counted under passed that list verification gaps. */
    passedWithGaps: number;
    /** Left out where everything was read. */
    unreadableSessions?: UnreadableReportSessions;
  };
  comparison: ReportComparison;
  /** Includes up to five "hotspot" risks: files that at least two of the period's Sessions changed. */
  risks: ReportInsight[];
  decisions: ReportDecisions;
  notes: ReportNotes;
  agentAutonomousDecisions: {
    total: number;
    pending: number;
    pendingItems: SessionDecisionRecord[];
  };
  trendGranularity: ReportTrendGranularity;
  trends: ReportTrendPoint[];
  /** Six slots for a day report, counted over every Session of the day; empty for other periods. */
  timeSlots: ReportTimeSlot[];
  spanning: ReportSpanningSessions;
  /** Start records (verification in_progress) of the period; they are not counted as completed work. */
  inProgress: ReportInProgressSessions;
  evidence: ReportEvidence[];
}

export interface SkippedReportResult extends Refused {
  outcome: "skipped";
  projectId?: string;
  projectStatus: PolicyStatus;
  reason: string;
}

export type ReportQueryResult = WorkReport | SkippedReportResult | CalendarRangeIssue;

/** How many rows a list of a report has over the whole period, and where it is read on when more than the ones given. */
export interface ReportListHead {
  total: number;
  /** For `GET /api/reports/lists/:list`. */
  nextCursor?: string;
}

/** The lists whose first rows a report page holds itself. */
export type ReportHeadList = "sessions" | ReportSpanningList | "inProgress";

export type ReportRiskCode = "not_supplied" | "not_run" | "failed" | "gaps" | "no_handoff" | "no_files";

/** A risk of a report page: what the page needs to say it in its own words and to open the work behind it. */
export interface ReportPageRisk extends Omit<ReportInsight, "sourceSessionIds"> {
  code: ReportRiskCode | "hotspot";
  /** The newest Session it holds for. */
  newestSessionId?: string;
  /** Not on a hotspot: how many of its Sessions changed no file, so the `unverified` list leaves them out. */
  withoutFiles?: number;
  /** Only on a hotspot: how many of its Sessions failed verification. */
  failedCount?: number;
}

/**
 * The report as the Web reads it: every number counts the whole period, and each list holds its first rows with its
 * total and the cursor of the rest. The lists of `ReportListItems` that are not here are read on their own.
 */
export type ReportPage = Omit<
  WorkReport,
  "sourceSessionIds" | "completedWork" | "evidence" | "projects" | "risks" | "spanning" | "decisions"
> & {
  spanning: Omit<ReportSpanningSessions, "total">;
  projects: Array<Omit<ReportProjectSummary, "sourceSessionIds">>;
  risks: ReportPageRisk[];
  lists: Record<ReportHeadList, ReportListHead>;
  /** The period's days with finished Sessions. */
  days: TimelineDayTotal[];
  /** Only when the reader asked for it. */
  knowledge?: ReportKnowledgeCounts;
};

export type ReportPageResult = ReportPage | SkippedReportResult | CalendarRangeIssue;

/** What a row of each list of a report is. */
export interface ReportListItems {
  sessions: WorkSessionRecord;
  /** The Sessions that changed files and did not verify all of it. */
  unverified: WorkSessionRecord;
  startedEarlier: ReportSpanningSession;
  continuedLater: ReportSpanningSession;
  updatedInPeriod: ReportSpanningSession;
  inProgress: ReportSpanningSession;
  /** An Agent's decisions that wait for the user. */
  pendingDecisions: SessionDecisionRecord;
  /** Every other decision of the period's work. */
  decidedDecisions: SessionDecisionRecord;
  /** The Sessions that have evidence the filter keeps, each with that evidence. */
  evidence: ReportSource;
}

export const REPORT_LISTS = [
  "sessions",
  "unverified",
  "startedEarlier",
  "continuedLater",
  "updatedInPeriod",
  "inProgress",
  "pendingDecisions",
  "decidedDecisions",
  "evidence",
] as const satisfies readonly (keyof ReportListItems)[];
export type ReportListName = (typeof REPORT_LISTS)[number];

/** One page of a list of a report, newest completion first. */
export interface ReportListPage<Name extends ReportListName = ReportListName> {
  outcome: "report_list";
  list: Name;
  items: ReportListItems[Name][];
  /** On the first page: how many rows the whole period has; for `evidence`, the pieces of evidence. */
  total?: number;
  /** On the first page: the Sessions this list may lack or `total` count short, as nobody can read what it asks of them. */
  unreadableSessions?: UnreadableReportSessions;
  completeness: Completeness;
}

export type ReportListResult<Name extends ReportListName = ReportListName> =
  ReportListPage<Name> | AttentionCursorRefusal | SkippedReportResult | CalendarRangeIssue;

export interface ReportExport {
  outcome: "report_export";
  format: ReportExportFormat;
  filename: string;
  contentType: "application/json; charset=utf-8" | "text/markdown; charset=utf-8";
  content: string;
  /** `evidenceFilter` is present only when `evidence` was filtered; the JSON file is this object. */
  report: WorkReport & { evidenceFilter?: { kind?: ReportEvidenceKind; query?: string } };
}

export type ReportExportResult = ReportExport | SkippedReportResult | CalendarRangeIssue;

export interface ReportSynthesisRequest extends Unreadable<"sourceSessionIds"> {
  id: string;
  idempotencyKey: string;
  scopeType: ReportSynthesisScopeType;
  projectId?: string;
  projectName?: string;
  period: WorkReportPeriod;
  range: ReportRange;
  /**
   * The zone the request's calendar was computed in when it was created: a label. Every later read uses the stored
   * calendar, never this zone's rules. Absent when not recorded (a request from before stored calendars).
   */
  timeZone?: string;
  /**
   * The identity of the request's calendar: its group is (project, period, dates, calendarKey). Absent when not
   * recorded. Compare it, never the zone label: two labels can name one calendar.
   */
  calendarKey?: string;
  status: ReportSynthesisStatus;
  requestedAt: string;
  startedAt?: string;
  completedAt?: string;
  failureReason?: string;
  sourceSessionIds: string[];
}

export interface ReportSummaryBlock {
  title: string;
  detail: string;
  sourceSessionIds: string[];
}

export interface ReportSummary extends Unreadable<ReportSectionKey | "sourceSessionIds"> {
  id: string;
  requestId: string;
  period: WorkReportPeriod;
  range: ReportRange;
  projectId?: string;
  projectName?: string;
  title: string;
  executiveSummary: string;
  themes: ReportSummaryBlock[];
  highlights: ReportSummaryBlock[];
  verification: ReportSummaryBlock[];
  comparison: ReportSummaryBlock[];
  risks: ReportSummaryBlock[];
  decisions: ReportSummaryBlock[];
  nextSteps: ReportSummaryBlock[];
  sourceSessionIds: string[];
  generatedByAgent: string;
  generatedByModel?: string;
  promptVersion: string;
  createdAt: string;
  /**
   * The zone label of its request's calendar; absent when not recorded. A summary is a version of the group (project,
   * period, dates, calendar) of its request, and at most one version of a group is current.
   */
  timeZone?: string;
  /** The key of its request's calendar, the last column of its group; absent when not recorded. */
  calendarKey?: string;
  /** No later version of the group replaces it, and it is the newest such version. */
  isCurrent: boolean;
}

export interface ReportSynthesisStateQuery {
  period: WorkReportPeriod;
  date?: string;
  from?: string;
  to?: string;
  /** Absent: the all-projects scope. */
  projectId?: string;
  /** The viewer's zone, whose calendar over the dates names the viewer's group; the server's zone when absent. */
  timeZone?: string;
}

/** What the report shows for one scope and dates, read for the viewer's group before any list limit. */
export interface ReportSynthesisState {
  outcome: "report_synthesis_state";
  /** The key of the viewer's calendar over these dates: the viewer's group. */
  calendarKey: string;
  /** The current version of the viewer's group; when it has none, the current version of the not-recorded group. */
  summary?: ReportSummary;
  /**
   * The open request of the viewer's group, else its latest request; when the group has no request, the latest
   * request of the not-recorded group.
   */
  request?: ReportSynthesisRequest;
  /** The current versions of every other group of these dates, newest first. */
  otherSummaries: ReportSummary[];
}

export type ReportSynthesisStateQueryResult = ReportSynthesisState | SkippedReportResult | CalendarRangeIssue;

export interface CreateReportSynthesisRequestInput {
  period: WorkReportPeriod;
  date?: string;
  from?: string;
  to?: string;
  /** The IANA zone whose calendar days the range names; the server's zone when absent. Stored on the request. */
  timeZone?: string;
  projectId?: string;
  idempotencyKey?: string;
}

export interface ReportSynthesisRequestQuery {
  period?: WorkReportPeriod;
  date?: string;
  from?: string;
  to?: string;
  projectId?: string;
  scopeType?: ReportSynthesisScopeType;
  status?: ReportSynthesisStatus;
  requestId?: string;
  limit?: number;
}

export interface ReportSynthesisRequestListResult {
  outcome: "report_synthesis_requests";
  requests: ReportSynthesisRequest[];
}

export interface ReportSynthesisRequestNotFoundResult {
  outcome: "not_found";
  requestId: string;
}

export type ReportSynthesisRequestListQueryResult = ReportSynthesisRequestListResult | SkippedReportResult;

/**
 * The Agent's read of the requests, by cursor only: `cursor` continues the list and `limit` caps one page, which
 * `budget` cuts by its answer's size (`AnswerBudget`; the list's frame holds no project).
 */
export interface ReportSynthesisRequestCursorQuery extends Omit<ReportSynthesisRequestQuery, "limit"> {
  cursor?: string;
  limit?: number;
  budget?: AnswerBudget<CountedSources<ReportSynthesisRequest>>;
}

/**
 * The requests newest first, `(requestedAt, walk_seq)` descending, each with the count of its source Sessions in place
 * of their IDs (the request's context reads them): a read that follows `completeness.nextCursor` lists
 * every request that stays in its filter exactly once (`requestedAt` is written once, `walk_seq` never changes).
 */
export type ReportSynthesisRequestCursorResult =
  | {
      outcome: "report_synthesis_requests";
      items: CountedSources<ReportSynthesisRequest>[];
      completeness: Completeness;
      /** First page only: how many requests all pages hold. */
      total?: number;
    }
  | { outcome: "invalid_cursor"; reason: string }
  | SkippedReportResult;

export interface ReportSynthesisRequestCreatedResult {
  outcome: "report_synthesis_request";
  duplicate: boolean;
  request: ReportSynthesisRequest;
}

/** The key already belongs to a request of another scope; nothing of that request is returned. */
export interface RequestIdempotencyConflictResult {
  outcome: "idempotency_conflict";
  idempotencyKey: string;
  reason: string;
}

export type CreateReportSynthesisRequestResult =
  ReportSynthesisRequestCreatedResult | RequestIdempotencyConflictResult | SkippedReportResult | CalendarRangeIssue;

export interface ReportSynthesisRequestDetailResult {
  outcome: "report_synthesis_request_detail";
  request: ReportSynthesisRequest;
  /** The newest version the request published, when it still exists. */
  summary?: ReportSummary;
  /** How many versions of the request exist. */
  summaryCount: number;
}

export type ReportSynthesisRequestLookupResult =
  ReportSynthesisRequestDetailResult | ReportSynthesisRequestNotFoundResult | SkippedReportResult;

export interface ReportSynthesisRequestRetriedResult {
  outcome: "report_synthesis_request_retried";
  /** True when the request had already been retried: `request` is that earlier retry, and nothing was created. */
  duplicate: boolean;
  previousRequestId: string;
  request: ReportSynthesisRequest;
}

export interface ReportSynthesisRequestCancelledResult {
  outcome: "report_synthesis_request_cancelled";
  duplicate: boolean;
  request: ReportSynthesisRequest;
}

export interface ReportSynthesisRequestCancelRejectedResult {
  outcome: "report_synthesis_cancel_rejected";
  requestId: string;
  status: ReportSynthesisStatus;
  reason: string;
}

export interface ReportSynthesisRequestRetryRejectedResult {
  outcome: "report_synthesis_retry_rejected";
  requestId: string;
  status: ReportSynthesisStatus;
  reason: string;
}

export type RetryReportSynthesisRequestResult =
  | ReportSynthesisRequestRetriedResult
  | ReportSynthesisRequestRetryRejectedResult
  | ReportSynthesisRequestNotFoundResult
  | SkippedReportResult;

export type CancelReportSynthesisRequestResult =
  | ReportSynthesisRequestCancelledResult
  | ReportSynthesisRequestCancelRejectedResult
  | ReportSynthesisRequestNotFoundResult
  | SkippedReportResult;

export interface ReportSynthesisContextHandoff {
  sessionId: string;
  sessionTitle: string;
  projectName?: string;
  sourcePath?: string;
  content: string;
}

/** A source Session as an Agent report read previews it: read the full Session with work_get_session. */
export interface ReportSourcePreview extends RecordedVerification {
  id: string;
  title: string;
  summary: string;
  completedAt: string;
  truncatedFields: string[];
  /** In a synthesis context, the same number for the Sessions that continuation links join; absent for the others. */
  continuation?: number;
}

/** The period's report without its source Sessions and their evidence, which a report read pages (`ReportSource`). */
export type ReportBlock = Omit<WorkReport, "sourceSessionIds" | "sessions" | "completedWork" | "evidence">;

/** A source Session of a report page with the evidence it carries: a page is cut between sources, never inside one. */
export interface ReportSource {
  session: WorkSessionRecord;
  evidence: ReportEvidence[];
}

/** The arguments that ask for the same report again: a named period by its first day, so not by today, or a custom one. */
export type ReportQueryArguments = ({ period: ReportPeriod; date: string } | ReportRange) & {
  projectId?: string;
  evidenceKind?: ReportEvidenceKind;
  evidenceQuery?: string;
};

/** What frames the sources of a report page: its query and, on the first page only, the period's report. */
export interface ReportPageFrame {
  query: ReportQueryArguments;
  report?: WorkReport;
}

/**
 * One page of a period's source Sessions with their evidence, newest completion first (the report's order). The first
 * page (no cursor) also carries the period's report, whose own Session list and evidence are not this page's.
 */
export interface ReportSourcesResult extends ReportPageFrame {
  outcome: "report_sources";
  sources: ReportSource[];
  completeness: Completeness;
}

export type ReportSourcesQueryResult =
  ReportSourcesResult | SkippedReportResult | CalendarRangeIssue | { outcome: "invalid_cursor"; reason: string };

export interface ReportSynthesisContextCoverage {
  requestSnapshotAt: string;
  /** This and the next two are left out where the request's source list cannot be read. */
  requestedSessions?: number;
  eligibleSessions?: number;
  unavailableSessions?: number;
  currentPeriodAsOf: string;
  currentPeriodSessions: number;
}

/**
 * One page of a request's fixed source list, in the order the request saved it (the key is the position). The first
 * page (no cursor) also carries the period's report block and the coverage; a cursor page carries its sources only.
 */
export interface ReportSynthesisContextResult {
  outcome: "report_context";
  request: ReportSynthesisRequest;
  /** As `KnowledgeCandidateContext.notice`. */
  notice?: string;
  report?: ReportBlock;
  coverage?: ReportSynthesisContextCoverage;
  sessions: Array<WorkSessionRecord & Pick<ReportSourcePreview, "continuation">>;
  /** The evidence of this page's Sessions, Session by Session. */
  evidence: ReportEvidence[];
  handoffSummaries: ReportSynthesisContextHandoff[];
  /** The page's raw handoffs were longer than `maxHandoffCharacters`; a content cut, not a list cut. */
  handoffCharactersTruncated: boolean;
  completeness: Completeness;
}

export interface ReportSynthesisRequestNotReadyResult {
  outcome: "report_synthesis_request_not_ready";
  request: ReportSynthesisRequest;
  reason: string;
}

export interface ReportSynthesisContextQuery {
  requestId: string;
  /** `completeness.nextCursor` of the previous page. */
  cursor?: string;
  limit?: number;
  maxHandoffCharacters?: number;
  /** The Agent's answer budget: the page is the longest prefix of sources that fits it. */
  budget?: AnswerBudget<ReportSource, ReportSynthesisContextFrame>;
}

/** What frames a context page's sources: the request and, on the first page, the block and the coverage. */
export type ReportSynthesisContextFrame = Pick<
  ReportSynthesisContextResult,
  "request" | "notice" | "report" | "coverage"
>;

export type ReportSynthesisContextQueryResult =
  | ReportSynthesisContextResult
  | { outcome: "invalid_cursor"; reason: string }
  | ReportSynthesisRequestNotFoundResult
  | ReportSynthesisRequestNotReadyResult
  | SkippedReportResult
  | CalendarRangeIssue;

export interface SaveReportSummaryInput {
  requestId: string;
  title: string;
  executiveSummary: string;
  themes?: ReportSummaryBlock[];
  highlights: ReportSummaryBlock[];
  verification?: ReportSummaryBlock[];
  comparison?: ReportSummaryBlock[];
  risks: ReportSummaryBlock[];
  decisions: ReportSummaryBlock[];
  nextSteps: ReportSummaryBlock[];
  sourceSessionIds: string[];
  generatedByAgent: string;
  generatedByModel?: string;
  promptVersion: string;
}

export interface ReportSummarySavedResult {
  outcome: "report_summary_saved";
  duplicate: boolean;
  summary: ReportSummary;
  /** The version this one took the place of holds words the user wrote in it; they stay there. */
  replacesManualText?: true;
  redactions?: RedactionSummary;
}

export interface ReportSummarySaveNotFoundResult {
  outcome: "not_found";
  requestId: string;
}

export interface ReportSummaryRequestNotReadyResult {
  outcome: "report_summary_request_not_ready";
  requestId: string;
  status: ReportSynthesisStatus;
  reason: string;
}

export interface ReportSummaryIncompleteSource {
  section: ReportSectionKey;
  blockIndex: number;
  missingSessionIds: string[];
}

export interface ReportSummarySourcesIncompleteResult {
  outcome: "report_summary_sources_incomplete";
  requestId: string;
  incompleteBlocks: ReportSummaryIncompleteSource[];
  reason: string;
}

/** Why a cited Session cannot be a source of the report. */
export type ReportSummarySourceProblem =
  "not_in_request" | "not_available" | "voided" | "in_progress" | "after_request" | "in_two_blocks";

/**
 * Everything wrong with a summary that was not saved: the blocks that do not divide its sources, the cited Sessions that
 * cannot be sources, and the blocks citing a Session its top-level list lacks.
 */
export interface ReportSummaryBlocksInvalidResult {
  outcome: "report_summary_blocks_invalid";
  requestId: string;
  problems: WorkReportProblem[];
  invalidSources: Array<{ sessionId: string; problem: ReportSummarySourceProblem }>;
  /** Those past the list's limit. */
  invalidSourcesOmitted: number;
  incompleteBlocks: ReportSummaryIncompleteSource[];
  reason: string;
}

export type SaveReportSummaryResult =
  | ReportSummarySavedResult
  | ReportSummarySaveNotFoundResult
  | ReportSummaryRequestNotReadyResult
  | ReportSummarySourcesIncompleteResult
  | ReportSummaryBlocksInvalidResult
  | StoredValueUnreadableResult<RequestListField>
  | SkippedReportResult;

export interface ReportSummaryQuery extends ReportSynthesisRequestQuery {
  currentOnly?: boolean;
  cursor?: string;
}

export interface ReportSummaryListResult {
  outcome: "report_summaries";
  summaries: ReportSummary[];
  completeness: Completeness;
  /** First page of every version (`currentOnly` false) only: how many versions all pages hold. */
  total?: number;
}

export interface ReportSummaryDeletedResult {
  outcome: "report_summary_deleted";
  summaryId: string;
  deleted: true;
}

export interface ReportSummaryDeleteNotFoundResult {
  outcome: "not_found";
  summaryId: string;
}

export type ReportSummaryQueryResult =
  ReportSummaryListResult | { outcome: "invalid_cursor"; reason: string } | SkippedReportResult;

export type DeleteReportSummaryResult =
  ReportSummaryDeletedResult | ReportSummaryDeleteNotFoundResult | SkippedReportResult;

export interface FinalizeEventInput {
  type: WorkEventType;
  summary: string;
  details?: Record<string, unknown>;
  occurredAt?: string;
}

export interface FinalizeSessionInput {
  projectRoot: string;
  idempotencyKey: string;
  title: string;
  summary: string;
  workSummary?: WorkSummaryInputSections;
  /** Where the call completes a start record in place: the blocks to hide in the fields it sends. */
  privateSelection?: PrivateSelection;
  externalSessionId?: string;
  /** Exact model id when the Agent knows it; omitted otherwise, never guessed. */
  agentModel?: string;
  handoffPath?: string;
  handoffContent?: string;
  events?: FinalizeEventInput[];
  changedFiles?: string[];
  baselineChangedFiles?: string[];
  /** Baseline paths this Agent edited itself during the work; honored only with a stored start fingerprint. */
  baselineReEditedFiles?: string[];
  changedFilesProvenance?: ChangedFileProvenance[];
  changedFileChanges?: ChangedFileChange[];
  verification?: VerificationSummary;
  git?: GitSummary;
  /** When the work began (e.g. the first message of the conversation); must not be after completedAt. */
  startedAt?: string;
  completedAt?: string;
  parentSessionId?: string;
  relatedSessionIds?: string[];
  appliedKnowledgeIds?: string[];
  contradictedKnowledgeIds?: string[];
  diagrams?: DiagramContentInput[];
  maintainedKnowledgePages?: string[];
  resolvedOutstandingItemIds?: string[];
  supersededOutstandingItemIds?: string[];
}

export interface UpdateSessionVerificationInput {
  sessionId: string;
  verification: VerificationSummary;
}

/** What a user allowed Git to be read for a project (#706 A4). It leaves the store only as `gitSource`, in a REST answer. */
export interface ProjectGrant {
  /** The checkout around the project's folder, or null when Git is read only in the folder itself. */
  checkoutRoot: string | null;
  followWorktrees: boolean;
}

export interface GrantedProject {
  project: ProjectRecord;
  grant: ProjectGrant;
}

/**
 * The `cause` of a skipped answer: why a folder that could name a tracked project does not, or `session_voided`, a
 * voided Session that takes no attachment until it is restored, or `path_outside_project`, a stored appliesTo entry that
 * no new Knowledge takes (their project is recorded).
 */
export const REFUSAL_CAUSES = [
  "ambiguous_checkout",
  "worktree_not_followed",
  "project_changed",
  "session_voided",
  "path_outside_project",
] as const;
export type RefusalCause = (typeof REFUSAL_CAUSES)[number];

/** What every `skipped` answer is: the brand that only the storage package's `refusal` gives, and its cause. */
export interface Refused {
  /** Type only, never in an answer. A string key, so the built and the source declarations of this package agree. */
  readonly __refused: true;
  cause?: RefusalCause;
}

interface DecidedFolder {
  projectStatus: PolicyStatus;
  canonicalRoot: string;
  /**
   * The folder is not registered: the project is the one that follows the worktrees of this repository. The other
   * checkouts of the repository, verified when the decision was made: a write for the folder takes the same decision
   * again inside its transaction, over these paths. For the store's own use: no answer carries it.
   */
  member?: readonly string[];
  /**
   * The folder is registered by another name: the root the project has. A write takes the decision again over it, as
   * over `member`. For the store's own use too.
   */
  registeredAs?: string;
}

export interface AllowedDecision extends DecidedFolder {
  allowed: true;
  project: ProjectRecord;
  /** For the store's own readers of Git: no answer carries it. */
  grant: ProjectGrant;
  reason?: undefined;
  cause?: undefined;
}

export interface RefusedDecision extends DecidedFolder {
  allowed: false;
  project?: ProjectRecord;
  reason?: string;
  /** With a refusal of a folder that is not itself registered. */
  cause?: RefusalCause;
}

export type PolicyDecision = AllowedDecision | RefusedDecision;

export type TransientNextStepCategory =
  | "uncommitted"
  | "not_pushed"
  | "pending_merge"
  | "ci_running"
  | "phase_not_started"
  | "scope_exclusion"
  | "unverified_platform"
  | "deferred_to_user";

export interface NextStepsWarnings {
  /** 0-based position in the stored nextSteps; item text is never repeated here. */
  items: { index: number; category: TransientNextStepCategory }[];
  message: string;
}

export interface PrivateTagWarnings {
  fields: string[];
  /**
   * Opening tags stored as text. A write of new text: those with no closing tag. A write that sends a stored field
   * whole: every opening tag the stored text holds, paired or not, since only a selected block is hidden.
   */
  unclosed: number;
  /** Closing tags stored as text, counted as `unclosed` counts opening ones. */
  stray?: number;
  message: string;
}

/** What a save asks about the decisions it sent, as they stand: 0-based places, each decision under one question. */
export interface DecisionQuestions {
  /** The user's decisions that no write said what is left of, or not all of it. */
  decisionsUnsaid?: number[];
  /** Sent as plain text, and nobody recorded who made them. */
  originUnsaid?: number[];
  /** The user's, with nothing left, where every place named is a file the work changed: others may be overlooked. */
  placesAllChanged?: number[];
}

/** A text field that an Agent's write replaced, where nothing here proves the text to be an Agent's. */
export interface ReplacedText {
  /** Of a Session `title`, `summary`, `workSummary.<section>` or `verification`; of a Knowledge item its own name. */
  field: string;
}

/**
 * What a write of a whole work summary left off its lists and kept, since nobody could read the summary it replaced:
 * items that are still pending, and decisions that are off the list.
 */
export interface KeptUnlisted {
  keptUnlisted?: { items: number; decisions: number };
}

/** What a write of an Agent did to a Session beside what it was asked, as far as it depends on what the Session held. */
export interface SessionSideEffects {
  replaced?: readonly ReplacedText[];
  /** Knowledge the user marked as a project convention, whose mark the write took away by putting it in doubt. */
  conventionsWithdrawn?: readonly string[];
  /** Knowledge whose mark a doubt took away: the write took back such a doubt, and the mark does not come back. */
  conventionsStillWithdrawn?: readonly string[];
}

export interface FinalizedSessionResult extends DecisionQuestions, SessionSideEffects, KeptUnlisted {
  outcome: "finalized";
  duplicate: boolean;
  session: WorkSessionRecord;
  /** Which kind of checkout the request named: the registered folder's own, a linked worktree, or none Git recognises. */
  position?: "main" | "linked" | "none";
  /** The record is stored as made in another checkout than the one this request named. */
  elsewhere?: true;
  /** The request named a folder that is not registered: the project is the one that follows its repository's worktrees. */
  attributed?: true;
  /** Why the write stored no Git facts when the request sent none. A repeat drops it once the record has a commit. */
  gitOmitted?: "backfill" | "multiple_worktrees" | "unreadable";
  /** Only in the answer of the call that writes. */
  startedAtSource?: "reported" | "events" | "server_observed";
  redactions?: RedactionSummary;
  /** The handoff was too long and repeated what looks like credentials, so all of it is stored masked. */
  handoffMaskedWhole?: true;
  verificationFollowUp?: VerificationFollowUp;
  changedFilesFollowUp?: ChangedFilesFollowUp;
  changedFileChangesFollowUp?: ChangedFileChangesFollowUp;
  changedFileChangesSource?: { serverObservedGit: number };
  baselineChangedFiles?: { excluded: number; reattributed: number };
  workSummaryFollowUp?: WorkSummaryFollowUp;
  referenceWarnings?: FinalizeReferenceReason[];
  knowledgeFeedback?: KnowledgeFeedbackCounts;
  unreportedKnowledge?: UnreportedKnowledge;
  timestampWarnings?: string[];
  /** The code of each sentence of `timestampWarnings`, in its order. */
  timestampWarningCodes?: FinalizeTimeWarningCode[];
  knowledgePagesAcknowledged?: string[];
  knowledgePageMaintenanceHint?: string;
  resolvedOutstandingItemIds?: string[];
  supersededOutstandingItemIds?: string[];
  relatedOutstandingItems?: RelatedOutstandingItems;
  continuedOutstandingItems?: RelatedOutstandingItems;
  knowledgeToReview?: KnowledgeReviewHint[];
  /** How many this Session put in doubt, of which `knowledgeToReview` holds the first few; at least that many when truncated. */
  knowledgeToReviewTotal?: number;
  knowledgeToReviewTruncated?: true;
  outstandingItemWarnings?: {
    unresolvedIds: string[];
    unsupersededIds?: string[];
    message: string;
    reasons: FinalizeItemReason[];
    hint?: string;
  };
  /** Present only when removing nextSteps closed this Session's own pending items; they are not_needed, not completed. */
  nextStepsRewrite?: {
    notNeededIds: string[];
    message: string;
  };
  /** How many of this Session's items the write took off nextSteps and left pending. */
  heldItems?: number;
  /** How many of them a cleanup request holds; the others a person added or opened again. */
  heldForReview?: number;
  privateTagWarnings?: PrivateTagWarnings;
  nextStepsWarnings?: NextStepsWarnings;
  verificationGapsHint?: string;
}

export interface KnowledgeFeedbackCounts {
  applied: number;
  contradicted: number;
}

export interface UnreportedKnowledge {
  items: { id: string; title: string; forked?: true }[];
  total: number;
}

export interface KnowledgeReviewHint {
  id: string;
  title: string;
  forked?: true;
  path: string;
  appliesTo?: string;
}

/**
 * The key a Session has where the key it was made under names another one, or was chosen on another computer:
 * `record:<id>`. A finalize under it means that Session and makes none, so no caller may choose such a key for new work.
 */
export const RECORD_KEY_PREFIX = "record:";

/** Why the key of a finalize does not say which record it is for. Nothing was written. */
export const FINALIZE_KEY_QUESTIONS = ["which_record", "record_not_here", "record_deleted"] as const;
export type FinalizeKeyQuestion = (typeof FINALIZE_KEY_QUESTIONS)[number];

/** A Session the key was used for, with what tells one piece of work from another; `idempotencyKey` means it alone. */
export interface FinalizeKeyCandidate {
  sessionId: string;
  idempotencyKey: string;
  title: string;
  /** The start of the summary. */
  summary: string;
  completedAt: string;
  inProgress: boolean;
  /** Made under this key on this computer, not brought in by an import. */
  madeHere: boolean;
  checkout: SessionSource;
}

/**
 * `sessionId`, `existingSummary` and `suggestedTool` describe a Session of the same project. A key held by another project
 * carries none of them (nothing of that record is disclosed) and nothing is written. `cause: "unconfirmed"`: the record
 * keeps no print of its request (completed before prints, or imported), so whether the content is the same is unknown.
 * `candidates` comes with `which_record`: the Sessions of the project the key was used for, the ones made here first,
 * then the latest; `total` counts them all, and `deleted` the permanently deleted ones beside them.
 */
export interface FinalizeIdempotencyConflictResult {
  outcome: "idempotency_conflict";
  idempotencyKey: string;
  sessionId?: string;
  existingSummary?: string;
  cause?: "unconfirmed" | FinalizeKeyQuestion;
  candidates?: { items: FinalizeKeyCandidate[]; total: number; deleted: number };
  reason: string;
  suggestedTool?: "work_update_session_summary";
}

export interface SkippedResult extends Refused {
  outcome: "skipped";
  projectRoot: string;
  projectStatus: PolicyStatus;
  reason: string;
}

/** Must return the requested project id, not the project root, which is the wrong identifier for registry callers. */
export interface ProjectIdSkippedResult extends Refused {
  outcome: "skipped";
  projectId: string;
  projectStatus: PolicyStatus;
  reason: string;
}

/**
 * Why a commit id an Agent sent was not stored: the prefix names more than one object, none, or no object that is a
 * commit in this repository, or the folder cannot be asked.
 */
export type GitRejectionCode = "commit_ambiguous" | "commit_not_found" | "commit_unresolvable";

export type FinalizeRejectionCode =
  | "both_lists"
  | "superseded_without_next_steps"
  | "knowledge_applied_and_contradicted"
  | "started_after_completed"
  | GitRejectionCode;

/** The input a rejected finalize names. */
export type FinalizeRejectionField =
  "supersededOutstandingItemIds" | "contradictedKnowledgeIds" | "startedAt" | "git.commitSha";

export interface FinalizeRejectedResult {
  outcome: "rejected";
  code: FinalizeRejectionCode;
  field: FinalizeRejectionField;
  ids?: string[];
  reason: string;
  fix: string;
}

export type FinalizeSessionResult =
  | FinalizedSessionResult
  | FinalizeIdempotencyConflictResult
  | FinalizeRejectedResult
  | PrivateSelectionRejectedResult
  | SkippedResult;

export interface VerificationFollowUp {
  required: true;
  sessionId: string;
  message: string;
}

export interface ChangedFilesFollowUp {
  required: true;
  sessionId: string;
  message: string;
}

export interface ChangedFileChangesFollowUp {
  required: true;
  sessionId: string;
  /** The first paths (at most 20) that no change entry covers, as path or previousPath. */
  missingPaths: string[];
  missingCount: number;
  message: string;
}

export interface WorkSummaryFollowUp {
  required: true;
  sessionId: string;
  message: string;
}

/** `previous` is missing where the record had none, and named in `unreadable` where nobody can read the one it had. */
export interface UpdatedSessionVerificationResult extends Unreadable<"previous"> {
  outcome: "updated";
  session: WorkSessionRecord;
  previous?: VerificationSummary;
  unchanged?: boolean;
  redactions?: RedactionSummary;
  privateTagWarnings?: PrivateTagWarnings;
}

export interface UpdateSessionMetadataInput {
  sessionId: string;
  changedFiles?: string[];
  changedFilesMode?: ChangedFilesMode;
  changedFilesProvenance?: ChangedFileProvenance[];
  changedFileChanges?: ChangedFileChange[];
  verification?: VerificationSummary;
  git?: GitSummary;
  startedAt?: string;
  completedAt?: string;
  /** The work continued and just finished: the server clock is recorded as completedAt. Exclusive with completedAt. */
  completedAtNow?: true;
  appliedKnowledgeIds?: string[];
  contradictedKnowledgeIds?: string[];
}

export type MetadataBackfillGap = "changed_files" | "verification";

export interface MetadataBackfillItem
  extends
    Omit<RecordedVerification, "partiallyVerified">,
    Unreadable<Exclude<SessionCellField, "workSummary" | "verification">> {
  sessionId: string;
  projectId: string;
  projectName: string;
  projectRoot: string;
  title: string;
  completedAt: string;
  changedFilesCount?: number;
  changedFilesProvenanceCount?: number;
  changedFileChangesCount?: number;
  changedFiles?: string[];
  changedFilesProvenance?: ChangedFileProvenance[];
  changedFileChanges?: ChangedFileChange[];
  verification?: VerificationSummary;
  rawSnapshotCount: number;
  gaps: MetadataBackfillGap[];
}

/** `MetadataBackfillItem` as an Agent is given it: REST keeps the other. */
export type AgentMetadataBackfillItem = MetadataBackfillItem & { checkout: SessionSource };

/** The Agent's read of the Sessions with gaps, by cursor only (see `MetadataBackfillPreviewCursorResult`). */
export interface MetadataBackfillPreviewCursorQuery {
  projectRoot?: string;
  cursor?: string;
  limit?: number;
  budget?: AnswerBudget<AgentMetadataBackfillItem>;
}

/**
 * The tracked Sessions with gaps, newest completion first, `(completedAt, walk_seq)` descending; `project` names a
 * scoped read's project and `total`, on the first page only, counts the Sessions of all pages.
 */
export type MetadataBackfillPreviewCursorResult =
  | ({ outcome: "backfill_preview"; items: AgentMetadataBackfillItem[]; completeness: Completeness } & ListFrame)
  | { outcome: "invalid_cursor"; reason: string }
  | SkippedResult;

export interface MetadataBackfillPreview {
  outcome: "backfill_preview";
  project?: ProjectRecord;
  scannedSessions: number;
  truncated: boolean;
  items: MetadataBackfillItem[];
  totals: {
    needsBackfill: number;
    changedFilesMissing: number;
    verificationMissing: number;
    verificationNotRun: number;
    /** Sessions with a list or a verification nobody can read, where there are any: in `needsBackfill`, in no other number. */
    changedFilesUnreadable?: number;
    verificationUnreadable?: number;
  };
}

export interface MetadataBackfillApplyInput {
  requestId?: string;
  updates: UpdateSessionMetadataInput[];
}

export interface MetadataBackfillRequest extends Unreadable<"sourceSessionIds"> {
  id: string;
  idempotencyKey: string;
  scopeType: MetadataBackfillScopeType;
  projectId?: string;
  projectName?: string;
  status: MetadataBackfillRequestStatus;
  requestedAt: string;
  startedAt?: string;
  completedAt?: string;
  failureReason?: string;
  sourceSessionIds: string[];
}

export interface CreateMetadataBackfillRequestInput {
  projectId?: string;
  idempotencyKey?: string;
}

export interface MetadataBackfillRequestQuery {
  scopeType?: MetadataBackfillScopeType;
  projectId?: string;
  status?: MetadataBackfillRequestStatus;
  requestId?: string;
  limit?: number;
}

export interface MetadataBackfillRequestCreatedResult {
  outcome: "metadata_backfill_request";
  duplicate: boolean;
  request: MetadataBackfillRequest;
  /** Gaps the request's scope has now that are not of this request: another request takes them once it has ended. */
  notCollected: number;
}

export interface MetadataBackfillRequestNotNeededResult {
  outcome: "metadata_backfill_not_needed";
  scannedSessions: number;
  reason: string;
}

export type CreateMetadataBackfillRequestResult =
  | MetadataBackfillRequestCreatedResult
  | MetadataBackfillRequestNotNeededResult
  | RequestIdempotencyConflictResult
  | SkippedResult
  | ProjectIdSkippedResult;

export interface MetadataBackfillRequestListResult {
  outcome: "metadata_backfill_requests";
  requests: MetadataBackfillRequest[];
}

export interface MetadataBackfillRequestCancelledResult {
  outcome: "metadata_backfill_request_cancelled";
  duplicate: boolean;
  request: MetadataBackfillRequest;
}

export interface MetadataBackfillRequestCancelRejectedResult {
  outcome: "metadata_backfill_cancel_rejected";
  requestId: string;
  status: MetadataBackfillRequestStatus;
  reason: string;
}

export type CancelMetadataBackfillRequestResult =
  | MetadataBackfillRequestCancelledResult
  | MetadataBackfillRequestCancelRejectedResult
  | MetadataBackfillRequestNotFoundResult
  | ProjectIdSkippedResult;

export type MetadataBackfillRequestListQueryResult = MetadataBackfillRequestListResult | ProjectIdSkippedResult;

/** The Agent's read of the requests, by cursor only (as `ReportSynthesisRequestCursorQuery`). */
export interface MetadataBackfillRequestCursorQuery extends Omit<MetadataBackfillRequestQuery, "limit"> {
  cursor?: string;
  limit?: number;
  budget?: AnswerBudget<CountedSources<MetadataBackfillRequest>>;
}

/** The requests newest first, `(requestedAt, walk_seq)` descending (as `ReportSynthesisRequestCursorResult`). */
export type MetadataBackfillRequestCursorResult =
  | {
      outcome: "metadata_backfill_requests";
      items: CountedSources<MetadataBackfillRequest>[];
      completeness: Completeness;
      /** First page only: how many requests all pages hold. */
      total?: number;
    }
  | { outcome: "invalid_cursor"; reason: string }
  | ProjectIdSkippedResult;

/**
 * A request's open gaps, by cursor: `cursor` continues the list and `limit` caps one page, which `budget` cuts by its
 * answer's size (its frame is the request).
 */
export interface MetadataBackfillRequestContextQuery {
  requestId: string;
  cursor?: string;
  limit?: number;
  budget?: AnswerBudget<AgentMetadataBackfillItem, { request: MetadataBackfillRequest }>;
}

/**
 * The request's saved Sessions that still have a gap, in the order the request saved them: the key is a Session's
 * position in that frozen list, so a read that follows `completeness.nextCursor` lists every Session that keeps a gap
 * exactly once while others are filled between its pages.
 */
export interface MetadataBackfillRequestContextResult {
  outcome: "metadata_backfill_context";
  request: MetadataBackfillRequest;
  items: MetadataBackfillItem[];
  completeness: Completeness;
  /** As `KnowledgeCandidateContext.notice`. */
  notice?: string;
  /** On the first page of a completed request, as `MetadataBackfillRequestCreatedResult`. */
  notCollected?: number;
}

export interface MetadataBackfillRequestNotFoundResult {
  outcome: "not_found";
  requestId: string;
}

export interface MetadataBackfillRequestNotReadyResult {
  outcome: "metadata_backfill_request_not_ready";
  request: MetadataBackfillRequest;
  reason: string;
}

/** `MetadataBackfillRequestContextQueryResult` in the Agent's form. */
export type AgentMetadataBackfillContextQueryResult =
  | (Omit<MetadataBackfillRequestContextResult, "items"> & { items: AgentMetadataBackfillItem[] })
  | Exclude<MetadataBackfillRequestContextQueryResult, MetadataBackfillRequestContextResult>;

export type MetadataBackfillRequestContextQueryResult =
  | MetadataBackfillRequestContextResult
  | { outcome: "invalid_cursor"; reason: string }
  | MetadataBackfillRequestNotFoundResult
  | MetadataBackfillRequestNotReadyResult
  | SkippedResult
  | ProjectIdSkippedResult;

export const METADATA_BACKFILL_FAILURE_CODES = [
  "duplicate_session",
  "not_found",
  "invalid_path",
  "commit_unconfirmed",
  "stored_value_unreadable",
  "failed",
] as const;
export type MetadataBackfillFailureCode = (typeof METADATA_BACKFILL_FAILURE_CODES)[number];

export interface MetadataBackfillFailure {
  sessionId: string;
  /** Given where the refusal arises; `reason` is its sentence. */
  code: MetadataBackfillFailureCode;
  reason: string;
}

/** What a successful update of a batch says beside its Session: everything a single update's result holds of it. */
export type MetadataBackfillNotice = { sessionId: string } & Omit<UpdatedSessionMetadataResult, "outcome" | "session">;

export interface MetadataBackfillSkipped {
  sessionId: string;
  projectStatus: PolicyStatus;
  reason: string;
  /** Why, when the project's status does not say it. */
  cause?: RefusalCause;
}

export interface MetadataBackfillResult {
  outcome: "backfill_applied";
  requestedCount: number;
  updated: WorkSessionRecord[];
  skipped: MetadataBackfillSkipped[];
  failures: MetadataBackfillFailure[];
  /** One entry for each updated Session that has something to say. */
  notices: MetadataBackfillNotice[];
  request?: MetadataBackfillRequest;
  remainingItems?: MetadataBackfillItem[];
  /** Once `request` is completed, as `MetadataBackfillRequestCreatedResult`. */
  notCollected?: number;
}

export type MetadataBackfillPreviewResult = MetadataBackfillPreview | SkippedResult;
/** `skipped`: the project of the request the batch names is not recorded now; nothing was written. */
export type MetadataBackfillBatchResult =
  MetadataBackfillResult | MetadataBackfillRequestNotReadyResult | ProjectIdSkippedResult;

export const HANDOFF_IMPORT_DECISIONS = ["eligible", "excluded", "already_imported", "error"] as const;
export type HandoffImportDecision = (typeof HANDOFF_IMPORT_DECISIONS)[number];
export type HandoffImportChangedFilesStatus = "detected" | "not_found" | "not_read";
export type HandoffImportReason =
  | "excluded_by_user"
  | "blocked"
  | "pending"
  | "planning_only"
  | "no_explicit_completion"
  | "invalid_date"
  | "already_imported"
  | "changed_since_import"
  | "record_deleted"
  | "unreadable"
  | "not_regular_file"
  | "invalid_path"
  | "source_not_found"
  | "import_failed";

export interface HandoffImportOptions {
  projectRoot: string;
  handoffDirectory?: string;
  excludePaths?: string[];
  maxFiles?: number;
}

export interface HandoffImportApplyInput extends HandoffImportOptions {
  sourcePaths: string[];
}

export interface HandoffImportPreviewItem {
  sourcePath: string;
  title: string;
  summaryPreview?: string;
  recordedDate?: string;
  decision: HandoffImportDecision;
  reason?: HandoffImportReason;
  detail?: string;
  verificationStatus?: VerificationStatus;
  changedFiles: string[];
  changedFilesStatus: HandoffImportChangedFilesStatus;
  existingSessionId?: string;
}

export interface HandoffImportPreview {
  outcome: "preview";
  project: ProjectRecord;
  projectStatus: "tracked";
  handoffDirectory: string;
  directoryFound: boolean;
  truncated: boolean;
  items: HandoffImportPreviewItem[];
  totals: {
    discovered: number;
    eligible: number;
    excluded: number;
    alreadyImported: number;
    errors: number;
  };
}

export interface HandoffImportFailure {
  sourcePath: string;
  reason: HandoffImportReason;
  detail: string;
}

export interface HandoffImportResult {
  outcome: "imported";
  project: ProjectRecord;
  selectedCount: number;
  imported: WorkSessionRecord[];
  skipped: HandoffImportPreviewItem[];
  failures: HandoffImportFailure[];
  /**
   * For each entry of the three lists, in step with it, the 0-based places in `sourcePaths` it is the result of: paths
   * that name one file are one entry. Every place is in exactly one.
   */
  positions: { imported: number[][]; skipped: number[][]; failures: number[][] };
}

export type HandoffImportPreviewResult = HandoffImportPreview | SkippedResult;
export type HandoffImportBatchResult = HandoffImportResult | SkippedResult;

/** What a metadata update warns of in a time: the first two were not applied, a long segment is stored as sent. */
export const TIMESTAMP_WARNING_CODES = ["completed_before_started", "started_after_completed", "long_segment"] as const;
export type TimestampWarningCode = (typeof TIMESTAMP_WARNING_CODES)[number];
/** What a finalize warns of in a time: only a start after the completion was not applied. */
export type FinalizeTimeWarningCode = "completed_long_ago" | "started_after_completed" | "long_segment";

/** Why a Knowledge id was not recorded as sent, or what recording it replaced; the code says which of the two lists holds it (`in_both_lists`: applied). */
export const KNOWLEDGE_FEEDBACK_WARNING_CODES = [
  "applied_not_found",
  "contradicted_not_found",
  "in_both_lists",
  "applied_already_corrected",
  "contradicted_already_corrected",
  "applied_replaced_contradiction",
  "contradicted_replaced_application",
] as const;
export type KnowledgeFeedbackWarningCode = (typeof KNOWLEDGE_FEEDBACK_WARNING_CODES)[number];

export interface UpdatedSessionMetadataResult extends SessionSideEffects {
  outcome: "updated";
  session: WorkSessionRecord;
  redactions?: RedactionSummary;
  privateTagWarnings?: PrivateTagWarnings;
  timestampWarnings?: string[];
  /** The code of each sentence of `timestampWarnings`, in its order. */
  timestampWarningCodes?: TimestampWarningCode[];
  changedFileChangesFollowUp?: ChangedFileChangesFollowUp;
  knowledgeWarningItems?: Array<{ id: string; code: KnowledgeFeedbackWarningCode }>;
  knowledgeFeedback?: KnowledgeFeedbackCounts;
  /** Why completing a start record stored no commit or branch, the codes of a finalize receipt (`FinalizedSessionResult`). */
  gitOmitted?: FinalizedSessionResult["gitOmitted"];
}

/** Why a used idempotencyKey is refused: for another request, or for one an earlier version kept too little of to compare. */
export const KEY_CONFLICT_CAUSES = ["content_differs", "unconfirmed"] as const;
export type KeyConflictCause = (typeof KEY_CONFLICT_CAUSES)[number];

export const SESSION_SUMMARY_UPDATE_MODES = ["replace", "append"] as const;
export type SessionSummaryUpdateMode = (typeof SESSION_SUMMARY_UPDATE_MODES)[number];

/**
 * A private block the writer selected in the text the field will hold after the write: `start` is the offset of its
 * opening tag and `end` the offset after its closing tag, in UTF-16 code units. For a list the text is its items
 * joined by a line break (`listTextOf`). `field` is one of `PRIVATE_SELECTION_FIELDS`; a request for one field may
 * leave it out (`privateSelectionFieldOf`).
 */
export interface PrivateBlockSelection {
  field?: string;
  start: number;
  end: number;
}

/**
 * The writer's authority to hide text in a field the write sends whole. Every tag of such a field is read as text; a
 * block is hidden only where the writer selected it whole, against the revision of the Session the writer read
 * (`WorkSessionRecord.writeRevision`). Any write of the Session since then, even one that was undone, ends the selection.
 */
export interface PrivateSelection {
  baseVersion: string;
  blocks: PrivateBlockSelection[];
}

/** The write was refused whole: nothing of it was stored, and its idempotencyKey is still free. */
export interface PrivateSelectionRejectedResult {
  outcome: "private_selection_rejected";
  sessionId: string;
  idempotencyKey: string;
  /**
   * `stale_version`: the Session was written since the revision the selection names. `not_a_block`: a range is not one
   * whole block of the text its field would hold, or two ranges of a field overlap or are out of order.
   * `field_not_written`: a range names a field this write does not send, or no field at all. `version_required`: the
   * write sends a field whole that would still hold a private tag as text, and names no revision: a field sent whole
   * with such a tag may be a stale read written back over text the user hid.
   */
  reason: "stale_version" | "not_a_block" | "field_not_written" | "version_required";
  /**
   * The Session's revision as it is now: read it again and select again. Not given for `version_required`: the writer
   * must read the Session to have a revision, and one handed back would be resent without reading the text.
   */
  currentVersion?: string;
  message: string;
}

/** One save of a Session's text from an editor: every part given is stored, or none is. */
export interface SaveSessionEditsInput {
  sessionId: string;
  idempotencyKey: string;
  title?: string;
  summary?: string;
  /** The sections given replace the stored ones; the others stay. */
  workSummary?: Partial<WorkSummaryInputSections>;
  verification?: VerificationSummary;
  /**
   * The `writeRevision` of the Session the editor showed. Every save is made against it: a Session written since
   * then is not saved over, whether or not the save selects a block.
   */
  baseVersion: string;
  /** The private blocks the editor's user chose to hide, in the text the fields sent will hold. */
  privateBlocks?: PrivateBlockSelection[];
}

/** A save made against a Session that was written since its editor read it. Nothing was stored. */
export interface SessionEditsStaleResult {
  outcome: "session_edits_stale";
  sessionId: string;
  idempotencyKey: string;
  /** The Session's `writeRevision` now: read the Session again and make the edit on what it holds. */
  currentVersion: string;
  message: string;
}

export type SaveSessionEditsResult =
  | (KeptUnlisted & {
      outcome: "session_edits_saved";
      duplicate: boolean;
      session: WorkSessionRecord;
      idempotencyKey: string;
      /** Markers this save added, by kind. */
      redactions?: RedactionSummary;
      privateTagWarnings?: PrivateTagWarnings;
    })
  | {
      outcome: "session_edits_idempotency_conflict";
      sessionId: string;
      idempotencyKey: string;
      cause: KeyConflictCause;
      reason: string;
    }
  | SessionEditsStaleResult
  | StoredValueUnreadableResult
  | PrivateSelectionRejectedResult
  | SessionVerificationNotFoundResult
  | SessionVerificationSkippedResult;

/** The stored values a write can change a part of: the sections of a summary or a page, the files of a list. */
export type PartlyWrittenField =
  "workSummary" | "changedFiles" | "changedFilesProvenance" | "changedFileChanges" | "sections";

/** The lists of Knowledge that accepting a candidate or replacing an item copies where the call names none. */
export type CopiedListField = "tags" | "references" | "appliesTo";

/** The list of a request that says which Sessions may be a source of what is written for it. */
export type RequestListField = "sourceSessionIds";

/** A write that needs what a stored value nobody can read says. Nothing was written: it would have been lost. */
export interface StoredValueUnreadableResult<Field extends string = PartlyWrittenField> {
  outcome: "stored_value_unreadable";
  /** The value to send whole; one of a request cannot be sent: the user makes a new request. */
  field: Field;
  reason: string;
}

export interface UpdateSessionSummaryInput {
  sessionId: string;
  idempotencyKey: string;
  summary: string;
  mode?: SessionSummaryUpdateMode;
  privateSelection?: PrivateSelection;
}

export interface UpdatedSessionSummaryResult extends SessionSideEffects {
  outcome: "summary_updated";
  duplicate: boolean;
  session: WorkSessionRecord;
  idempotencyKey: string;
  mode: SessionSummaryUpdateMode;
  /** Absent on a replay: the update log keeps no text. */
  previousSummary?: string;
  appliedSummary: string;
  /** The text this request sent as the operation masks it, on its own; a replay computes the same value again. */
  maskedRequest: string;
  redactions?: RedactionSummary;
  privateTagWarnings?: PrivateTagWarnings;
}

export interface SessionSummaryUpdateIdempotencyConflictResult {
  outcome: "summary_update_idempotency_conflict";
  sessionId: string;
  idempotencyKey: string;
  cause: KeyConflictCause;
  reason: string;
}

export interface SessionVerificationNotFoundResult {
  outcome: "not_found";
  sessionId: string;
}

export interface SessionVerificationSkippedResult extends Refused {
  outcome: "skipped";
  sessionId: string;
  projectStatus: PolicyStatus;
  reason: string;
}

export type UpdateSessionVerificationResult =
  UpdatedSessionVerificationResult | SessionVerificationNotFoundResult | SessionVerificationSkippedResult;

/** A write that sent a commit id the repository cannot confirm: nothing was written. */
export interface GitRejectedResult {
  outcome: "rejected";
  code: GitRejectionCode;
  field: "git.commitSha";
  reason: string;
  fix: string;
}

export type UpdateSessionMetadataResult =
  | UpdatedSessionMetadataResult
  | SessionVerificationNotFoundResult
  | SessionVerificationSkippedResult
  | StoredValueUnreadableResult
  | GitRejectedResult;

export type UpdateSessionSummaryResult =
  | UpdatedSessionSummaryResult
  | SessionSummaryUpdateIdempotencyConflictResult
  | PrivateSelectionRejectedResult
  | SessionVerificationNotFoundResult
  | SessionVerificationSkippedResult;

export const WORK_SUMMARY_UPDATE_MODES = ["replace", "patch"] as const;
export type WorkSummaryUpdateMode = (typeof WORK_SUMMARY_UPDATE_MODES)[number];

export interface UpdateSessionWorkSummaryInput {
  sessionId: string;
  idempotencyKey: string;
  mode?: WorkSummaryUpdateMode;
  workSummary: WorkSummaryInputSections | Partial<WorkSummaryInputSections>;
  privateSelection?: PrivateSelection;
}

export interface OutstandingItemSyncSummary {
  created: number;
  retained: number;
  reworded: number;
  closed: number;
  /** Left out of the list by this write and still pending; absent when there is none. */
  held?: number;
  /** How many of them a cleanup request holds; the others a person added or opened again. */
  heldForReview?: number;
}

/** The items off a Session's list that are open all the same, however long: a person wants them, or a review holds them. */
export interface ItemsLeftOpen {
  held: number;
  /** How many of them a cleanup request holds. */
  heldForReview: number;
}

/** `previousWorkSummary` is named in `unreadable` where the record had one that nobody can read. */
export interface UpdatedSessionWorkSummaryResult
  extends DecisionQuestions, SessionSideEffects, KeptUnlisted, Unreadable<"previousWorkSummary"> {
  outcome: "work_summary_updated";
  duplicate: boolean;
  session: WorkSessionRecord;
  idempotencyKey: string;
  mode: WorkSummaryUpdateMode;
  previousWorkSummary?: WorkSummarySections;
  appliedWorkSummary: WorkSummarySections;
  /** The sections this request sent as the operation masks them, on their own; a replay computes the same again. */
  maskedRequest: Partial<WorkSummarySections>;
  redactions?: RedactionSummary;
  privateTagWarnings?: PrivateTagWarnings;
  outstandingItems?: OutstandingItemSyncSummary;
  nextStepsWarnings?: NextStepsWarnings;
  /** For an Agent that sent nextSteps, whether or not this call wrote. */
  leftOpen?: ItemsLeftOpen;
}

export interface SessionWorkSummaryUpdateIdempotencyConflictResult {
  outcome: "work_summary_update_idempotency_conflict";
  sessionId: string;
  idempotencyKey: string;
  cause: KeyConflictCause;
  reason: string;
}

export type UpdateSessionWorkSummaryResult =
  | UpdatedSessionWorkSummaryResult
  | SessionWorkSummaryUpdateIdempotencyConflictResult
  | StoredValueUnreadableResult
  | PrivateSelectionRejectedResult
  | SessionVerificationNotFoundResult
  | SessionVerificationSkippedResult;

export interface SessionDigest extends RecordedVerification, Unreadable<"workSummary" | "changedFiles"> {
  id: string;
  projectId: string;
  projectName?: string;
  title: string;
  summary: string;
  summaryTruncated?: boolean;
  startedAt?: string;
  completedAt: string;
  updatedAt: string;
  gitBranch?: string;
  checkout?: SessionCheckout;
  changedFilesCount?: number;
  openItems: string[];
}

export interface KnowledgeDigest extends Unreadable<"tags"> {
  id: string;
  projectId: string;
  projectName?: string;
  sessionId?: string;
  kind: KnowledgeKind;
  title: string;
  excerpt: string;
  excerptTruncated?: boolean;
  tags: string[];
  updatedAt: string;
  possiblyStale?: boolean;
  staleReason?: "broad_applies_to";
  forked?: true;
  needsReview?: boolean;
  sourceState?: KnowledgeSourceState;
}

export interface DecisionDigest {
  sessionId: string;
  sessionTitle: string;
  completedAt: string;
  text: string;
  truncated?: boolean;
}

/**
 * In a list, a Session's decisions are consecutive and only the first one carries its title and completion time. Where
 * nobody can read what a Session decided, it has one entry, `unreadable` and without a text.
 */
export type RelevantDecisionDigest = Omit<DecisionDigest, "sessionTitle" | "completedAt"> &
  Partial<Pick<DecisionDigest, "sessionTitle" | "completedAt">> & { unreadable?: true };

export const KNOWLEDGE_CANDIDATE_REQUEST_STATUSES = requestStatuses("knowledge_candidate_requests");
export type KnowledgeCandidateRequestStatus = (typeof KNOWLEDGE_CANDIDATE_REQUEST_STATUSES)[number];
export type KnowledgeCandidateStatus = "proposed" | "accepted" | "rejected";

export interface KnowledgeCandidateRequest extends Unreadable<"sourceSessionIds"> {
  id: string;
  projectId: string;
  projectName?: string;
  status: KnowledgeCandidateRequestStatus;
  requestedAt: string;
  startedAt?: string;
  completedAt?: string;
  failureReason?: string;
  sourceSessionIds: string[];
  candidateCount: number;
}

export interface KnowledgeCandidateBacklogCounts {
  uncoveredSessions: number;
  highValueSessions: number;
  /** Requests whose source list cannot be read, only where there are some: what they covered is counted as uncovered. */
  unreadableRequests?: number;
}

export interface KnowledgeCandidateBacklog extends KnowledgeCandidateBacklogCounts {
  projectId: string;
}

export interface KnowledgeCandidateInput {
  sourceSessionId: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags?: string[];
  references?: string[];
  appliesTo?: string[];
  rationale: string;
}

export interface KnowledgeCandidate extends Unreadable<"tags" | "references" | "appliesTo" | "overlaps"> {
  id: string;
  requestId: string;
  projectId: string;
  projectName?: string;
  sessionId?: string;
  sessionTitle?: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags: string[];
  references: string[];
  appliesTo: string[];
  rationale: string;
  status: KnowledgeCandidateStatus;
  knowledgeId?: string;
  createdAt: string;
  decidedAt?: string;
  /** Candidates decided before Agent review existed read as "user". */
  reviewedBy?: ReviewActor;
  reviewReason?: string;
  reviewRequestId?: string;
  overlaps?: KnowledgeCandidateOverlap[];
}

/** A source Session in the candidate context, in the share of the answer it was given. */
export interface KnowledgeCandidateSourceSession extends Unreadable<"workSummary"> {
  id: string;
  title: string;
  completedAt: string;
  checkout: SessionSource;
  /** How many items each section stores, whatever `workSummary` shows of them. */
  sections?: Record<KnowledgeCandidateSection, number>;
  /** A handoff text exists; `work_get_session` reads it. */
  hasHandoff: boolean;
  /** The longest prefix of decisions, then outcomes, then nextSteps that fits, its last item cut if need be. */
  workSummary?: Record<KnowledgeCandidateSection, string[]>;
  /** The start of the summary, when none of the three sections has an item. */
  summary?: string;
  /** Something shown is cut, or an item is not shown. */
  truncated?: true;
}

export type KnowledgeCandidateSection = "decisions" | "outcomes" | "nextSteps";

export type ExistingKnowledge = Partial<
  // `forked` holds the active items on an undecided fork; they are not listed under `active` again.
  Record<"active" | "forked" | "archived" | "rejected" | "proposed", Partial<Record<KnowledgeKind, string[]>>>
>;

/** How many titles `existingKnowledge` leaves out, by status, only where some are; those on a fork count as active. */
export type ExistingKnowledgeOmitted = Partial<Record<Exclude<keyof ExistingKnowledge, "forked">, number>>;

/** A candidate request as its context gives it: sources counted, an id too wide for an answer marked, names cut. */
export type KnowledgeCandidateContextRequest = Omit<
  CountedSources<KnowledgeCandidateRequest>,
  "id" | "projectId" | "projectName" | "failureReason"
> &
  AnswerId<"id" | "projectId"> &
  AnswerLabel<"projectName" | "failureReason">;

export interface KnowledgeCandidateContextQuery {
  requestId?: string;
  projectRoot?: string;
  /** B, and F of an answer with what the caller adds to it; without it, the answer as this read returns it. */
  budget?: Pick<AnswerBudget<never, object>, "capacity" | "frame">;
}

export interface KnowledgeCandidateContext {
  outcome: "knowledge_candidate_context";
  /** `sourceSessionCount` = listed + `unlistedSessionCount` + `unavailableSessionCount`. */
  request: KnowledgeCandidateContextRequest;
  sessions: KnowledgeCandidateSourceSession[];
  /** Sources left out: past the tenth, or with an id too wide for an answer. */
  unlistedSessionCount?: number;
  /** Sources voided or deleted since the request. */
  unavailableSessionCount?: number;
  /** Where the request's source list cannot be read: that the empty list is no answer, and what to do. */
  notice?: string;
  omittedWorkSummarySections: Array<"scope" | "verification">;
  sessionReadWith: "work_get_session";
  existingKnowledge: ExistingKnowledge;
  existingKnowledgeOmitted?: ExistingKnowledgeOmitted;
}

export interface KnowledgeCandidateOverlap {
  relation: "possible_duplicate" | "overlaps_archived" | "overlaps_rejected";
  type: "knowledge" | "candidate";
  id: string;
  title?: string;
  status: "active" | "archived" | "proposed" | "rejected";
  /** Token overlap of title and body, 0–1, rounded to two decimals. */
  score: number;
  forked?: true;
}

export type KnowledgeCandidateSkippedResult = Refused & {
  outcome: "skipped";
  projectRoot?: string;
  projectStatus: PolicyStatus;
  reason: string;
};

export type RequestKnowledgeCandidatesResult =
  | {
      outcome: "knowledge_candidate_request";
      duplicate: boolean;
      request: KnowledgeCandidateRequest;
      remaining?: KnowledgeCandidateBacklogCounts;
    }
  | { outcome: "knowledge_candidates_not_needed"; reason: string }
  | KnowledgeCandidateSkippedResult;

export type CancelKnowledgeCandidateRequestResult =
  | { outcome: "knowledge_candidate_request_cancelled"; request: KnowledgeCandidateRequest; duplicate: boolean }
  | { outcome: "not_found"; requestId: string; reason: string }
  | { outcome: "request_not_open"; request: KnowledgeCandidateRequest; reason: string }
  | KnowledgeCandidateSkippedResult;

export type KnowledgeCandidateContextResult =
  | KnowledgeCandidateContext
  | { outcome: "not_found"; requestId?: string; reason: string }
  | { outcome: "request_not_open"; request: KnowledgeCandidateContextRequest; reason: string }
  | (KnowledgeCandidateSkippedResult & { projectRootTruncated?: true });

export interface SkippedKnowledgeCandidate {
  /** 0-based position in the candidates the request sent. */
  candidateIndex: number;
  sourceSessionId: string;
  outcome: "skipped_source_voided";
}

export type SubmitKnowledgeCandidatesResult =
  | {
      outcome: "knowledge_candidates_submitted";
      duplicate?: true;
      request: KnowledgeCandidateRequest;
      candidates: KnowledgeCandidate[];
      /** Sent candidates not stored because their source Session was void, or no longer in the project, at the write. */
      skippedCandidates?: SkippedKnowledgeCandidate[];
      /** Partial when the overlap check stopped at its work budget (window `candidates.overlap`); `overlaps` is then not exhaustive. */
      completeness: Completeness;
      redactions?: RedactionSummary;
      next?: { requestId: string; sourceSessions?: number; remaining: KnowledgeCandidateBacklogCounts };
    }
  | { outcome: "not_found"; requestId: string; reason: string }
  | { outcome: "request_not_open"; request: KnowledgeCandidateRequest; reason: string }
  | {
      outcome: "invalid_candidates";
      reason: string;
      code: "source_not_in_request";
      /** The 0-based index in `candidates` of every one refused, not only the one `reason` names. */
      candidateIndexes: number[];
    }
  | StoredValueUnreadableResult<RequestListField>
  | KnowledgeCandidateSkippedResult;

export const KNOWLEDGE_PAGE_DEFAULTS = [
  {
    slug: "architecture",
    title: "架構與慣例",
    question: "這個專案的架構、模組分工與開發慣例是什麼？",
  },
  {
    slug: "in-progress",
    title: "進行中的工作與未結項",
    question: "目前有哪些尚未完成或尚未驗證的事項與已知限制？",
  },
  {
    slug: "pitfalls",
    title: "常見陷阱",
    question: "在這個專案工作時，最常遇到的陷阱、錯誤與注意事項是什麼？",
  },
] as const;

/** Questions a default page had in an earlier version; a page asked for then still holds it. */
export const KNOWLEDGE_PAGE_EARLIER_QUESTIONS = [
  { slug: "in-progress", question: "目前進行中的工作、尚未完成的事項與已知限制有哪些？" },
] as const;

/** The default pages answer the fixed questions every project has, so they cannot be deleted. */
export function isDefaultKnowledgePageSlug(slug: string): boolean {
  return KNOWLEDGE_PAGE_DEFAULTS.some((page) => page.slug === slug);
}
export const KNOWLEDGE_PAGE_AUTHORS = ["agent", "web"] as const;
export type KnowledgePageAuthor = (typeof KNOWLEDGE_PAGE_AUTHORS)[number];
export type KnowledgePageStatus = "empty" | "fresh" | "has_new_data";
export const KNOWLEDGE_PAGE_INSUFFICIENT = "資料不足";
/** A section keeps its newest this many source Sessions; an agent save citing more is trimmed, not rejected. */
export const KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT = 20;

export interface KnowledgePageSection {
  heading: string;
  content: string;
  sourceSessionIds: string[];
}

export type KnowledgePageReviewReason =
  | "source_updated_after_save"
  | "source_voided_after_save"
  | "source_restored_after_save"
  | "source_missing"
  | "source_state_unknown";

export interface KnowledgePageReviewSource {
  sourceSessionId: string;
  title: string;
  reasons: KnowledgePageReviewReason[];
}

export interface KnowledgePageReviewSection {
  heading: string;
  sources: KnowledgePageReviewSource[];
  omittedSourceCount?: number;
  reasons?: KnowledgePageReviewReason[];
}

/** What of a page nobody can read: its text, or what it was compared with, without which all that can matter waits again. */
export type KnowledgePageUnreadable = "sections" | "reviewBasis";

export interface KnowledgePageRecord extends Unreadable<KnowledgePageUnreadable> {
  id: string;
  projectId: string;
  slug: string;
  title: string;
  question: string;
  sections: KnowledgePageSection[];
  version: number;
  status: KnowledgePageStatus;
  /** Sessions finished after the review cursor, plus the late ones. */
  newSessionCount: number;
  /** Sessions that reached this machine after the page was last reviewed, finished no later than the cursor and wait for the page. Included in newSessionCount. */
  lateSessionCount?: number;
  checkedThrough?: { sessionId: string; completedAt: string };
  needsReview?: boolean;
  reviewSections?: KnowledgePageReviewSection[];
  lastAuthor?: KnowledgePageAuthor;
  /** When the page was last written (its content reflects Sessions up to this time). */
  sourcedThrough?: string;
  /** The time of the newest request nothing has answered. */
  updateRequestedAt?: string;
  /** The oldest 10 requests nothing has answered, oldest first; absent when there is none. A write answers those it names. */
  updateRequests?: KnowledgePageUpdateRequest[];
  /** How many requests nothing has answered, shown or not; absent when there is none. */
  updateRequestsWaiting?: number;
  createdAt: string;
  updatedAt: string;
  /**
   * Where the first read of a written page started, in the page-context read only. Sessions before it were not read;
   * `unknown`: no record (a page first written before this was stored, or in the Web UI).
   */
  readFrom?: "start" | "unknown" | { completedAt: string; sessionId: string };
}

/** Sessions a read left out; a count appears only when there are any, and each is exact. */
export interface KnowledgePageNotListed {
  /** New and late Sessions that did not fit. They stay new, so the read after a save or a mark lists them. */
  waiting?: number;
  /** Cited sources that need a check and did not fit. */
  changedSources?: number;
  /** Older than those the read for a requested rewrite of a written page shows. */
  older?: number;
  /** Passed by the review progress and left out: no file or link with a source, and every section has sources to judge by. */
  confirmedUnrelated?: number;
  /** The same, where a cited Session has no file list, so whether they relate is not established. */
  partialEvidence?: number;
  /** Older than the first read of a page never written shows: not read, and not new data after the first save. */
  unreadHistory?: number;
  notes: string[];
}

export interface KnowledgePageVersionRecord extends Unreadable<"sections"> {
  id: string;
  pageId: string;
  version: number;
  title: string;
  question: string;
  sections: KnowledgePageSection[];
  author: KnowledgePageAuthor;
  createdAt: string;
}

export interface KnowledgePageSearchQuery {
  q: string;
}

export interface KnowledgePageListQuery {
  projectRoot?: string;
  projectId?: string;
}

/** The list by cursor: `limit` rows per page (default 20, at most 100). */
export interface KnowledgePageCursorListQuery extends KnowledgePageListQuery {
  cursor?: string;
  limit?: number;
}

export interface RequestKnowledgePageUpdateInput {
  projectRoot: string;
  slug: string;
  /** Required with question for a page that is not one of the defaults. */
  title?: string;
  question?: string;
}

export interface KnowledgePageContextQuery {
  projectRoot: string;
  slug: string;
  query?: string;
  headings?: string[];
  reviewOnly?: boolean;
  sessionsSeenIn?: string;
  /** The reviewToken of the last read of a page never written: reads the Sessions before those it showed. */
  cursor?: string;
}

export interface SaveKnowledgePageInput {
  projectRoot: string;
  slug: string;
  idempotencyKey: string;
  sections?: KnowledgePageSection[];
  upsertSections?: KnowledgePageSection[];
  removeHeadings?: string[];
  /**
   * The reviewToken of the page-context read, passed back unchanged. A changed page is refused with version_conflict;
   * without it, no version check is made.
   */
  reviewToken?: string;
  /** Section update only: also advance the review cursor to this Session, with the markChecked rules. */
  checkedThroughSessionId?: string;
}

export interface MarkKnowledgePageCheckedInput {
  projectRoot: string;
  slug: string;
  /** Moves the review cursor. Optional only with reviewToken, when the read listed late Sessions alone. */
  throughSessionId?: string;
  /** The reviewToken of the read, unchanged: the late Sessions that read listed count as reviewed. */
  reviewToken?: string;
}

/** What a save or a mark of a Knowledge page says beside its result. */
export const KNOWLEDGE_PAGE_WARNING_CODES = [
  "missing_review_token",
  "coverage_not_advanced",
  "progress_stale",
  "returned_not_listed",
  "unread_history",
  "sources_dropped",
] as const;
export type KnowledgePageWarningCode = (typeof KNOWLEDGE_PAGE_WARNING_CODES)[number];

/** Why a reviewToken was refused. */
export const KNOWLEDGE_PAGE_TOKEN_REFUSAL_CODES = [
  "token_missing",
  "not_this_page",
  "content_changed",
  "question_changed",
  "position_unknown",
] as const;
/** Why a review cursor was refused. */
export const KNOWLEDGE_PAGE_CURSOR_REFUSAL_CODES = ["not_a_finished_session", "past_read", "before_position"] as const;

export type KnowledgePageTokenRefusal = {
  outcome: "invalid_review_token";
  code: (typeof KNOWLEDGE_PAGE_TOKEN_REFUSAL_CODES)[number];
  reason: string;
  fix?: string;
};
export type KnowledgePageCursorRefusal = {
  outcome: "invalid_cursor";
  code: (typeof KNOWLEDGE_PAGE_CURSOR_REFUSAL_CODES)[number];
  reason: string;
  fix?: string;
};

export type MarkKnowledgePageCheckedResult =
  | {
      outcome: "knowledge_page_checked";
      page: KnowledgePageRecord;
      warnings?: string[];
      /** The code of each warning, in the same order. */
      warningCodes?: KnowledgePageWarningCode[];
    }
  | { outcome: "not_found"; slug: string; reason: string }
  | StoredValueUnreadableResult
  | KnowledgePageCursorRefusal
  | KnowledgePageTokenRefusal
  | KnowledgePageSkippedResult;

export interface KnowledgePageUpdateRequest {
  id: string;
  requestedAt: string;
}

export interface UpdateKnowledgePageInput {
  pageId: string;
  title?: string;
  sections: KnowledgePageSection[];
  baseVersion?: number;
  /** The ids of `updateRequests` the editor showed. The save answers these and no other. */
  seenRequestIds?: string[];
}

/** `checked`: the page still holds; `cancelled`: the request is withdrawn. Neither writes a version. */
export const KNOWLEDGE_PAGE_REQUEST_ANSWERS = ["checked", "cancelled"] as const;

export interface AnswerKnowledgePageRequestsInput {
  pageId: string;
  answer: (typeof KNOWLEDGE_PAGE_REQUEST_ANSWERS)[number];
  requestIds: string[];
}

export type AnswerKnowledgePageRequestsResult =
  | { outcome: "knowledge_page_requests_answered"; page: KnowledgePageRecord; answered: number }
  | { outcome: "not_found"; pageId: string; reason: string }
  /** Of "checked": nobody checked what nobody can read. */
  | StoredValueUnreadableResult
  | KnowledgePageSkippedResult;

export interface KnowledgePageContextSession extends Unreadable<"workSummary"> {
  id: string;
  title: string;
  completedAt: string;
  checkout: SessionSource;
  workSummary: Pick<WorkSummarySections, "outcomes" | "decisions" | "nextSteps">;
  truncated?: boolean;
  reasons?: KnowledgePageContextSessionReason[];
}

export interface KnowledgePageContextSessionStub {
  id: string;
  title: string;
  checkout: SessionSource;
  reasons: KnowledgePageContextSessionReason[];
  previewSeen: true;
}

/** late: it reached this machine after the page was last reviewed, though it finished no later than the review cursor. */
export type KnowledgePageContextSessionReason = "new" | "late" | "source_changed";

export type KnowledgePageSectionReviewReason =
  KnowledgePageReviewReason | "new_session_linked" | "new_session_shared_files";

export interface KnowledgePageContext {
  outcome: "knowledge_page_context";
  page: Omit<KnowledgePageRecord, "updateRequestedAt">;
  mode: "full" | "review";
  sessions: Array<KnowledgePageContextSession | KnowledgePageContextSessionStub>;
  omittedSessionFields: Array<"summary" | "workSummary.scope" | "workSummary.verification">;
  sessionReadWith: "work_get_session";
  completeness: Completeness;
  reviewToken: string;
  size?: KnowledgePageSize;
  splitSuggestion?: KnowledgePageSplitSuggestion;
  emptyPageHint?: string;
  warnings?: string[];
  notListed?: KnowledgePageNotListed;
}

export interface KnowledgePageFocusedContext {
  outcome: "knowledge_page_context";
  focused: true;
  match: "sections" | "none";
  page: Pick<
    KnowledgePageRecord,
    "slug" | "title" | "version" | "status" | "newSessionCount" | "updatedAt" | "unreadable"
  > & {
    needsReview?: true;
    updateRequestsWaiting?: number;
  };
  sections: Array<KnowledgePageSection & { needsReview?: true }>;
  reviewToken: string;
  /** `needsReview`: a source this section cites needs a check, and this read does not show the section. */
  otherSections: Array<{ heading: string; chars: number; needsReview?: true }>;
  sessionsOmitted: true;
  readFullWith: string;
  size?: KnowledgePageSize;
  splitSuggestion?: KnowledgePageSplitSuggestion;
  emptyPageHint?: string;
  warnings?: string[];
}

/** `unreadable`: a list of changed files is, of a new Session or of a cited one, so a section it touches may not be named. */
export interface KnowledgePageReviewContext extends Unreadable<"changedFiles"> {
  outcome: "knowledge_page_context";
  reviewOnly: true;
  review: "sections" | "new_sessions" | "none";
  page: KnowledgePageFocusedContext["page"];
  sections: Array<
    KnowledgePageSection & {
      reasons: KnowledgePageSectionReviewReason[];
      changedSources?: Array<Pick<KnowledgePageReviewSource, "sourceSessionId" | "reasons">>;
      newSessionIds?: string[];
      lateSessionIds?: string[];
    }
  >;
  otherSections: Array<{ heading: string; chars: number }>;
  size: KnowledgePageSize;
  splitSuggestion?: KnowledgePageSplitSuggestion;
  sessions: Array<KnowledgePageContextSession | KnowledgePageContextSessionStub>;
  unmappedSessions: Array<
    Pick<KnowledgePageContextSession, "id" | "title" | "completedAt" | "checkout"> & Unreadable<"changedFiles">
  >;
  checkedThroughCandidate?: string;
  omittedSessionFields: KnowledgePageContext["omittedSessionFields"];
  sessionReadWith: "work_get_session";
  completeness: Completeness;
  reviewToken: string;
  readFullWith: string;
  emptyPageHint?: string;
  warnings?: string[];
  notListed?: KnowledgePageNotListed;
}

export type KnowledgePageReviewFallback = "full_rewrite" | "use_full_read";

/** A reviewOnly read that fell back: the plain read's content, with review saying why. */
export interface KnowledgePageReviewFallbackContext extends KnowledgePageContext {
  reviewOnly: true;
  review: KnowledgePageReviewFallback;
}

export type KnowledgePageSkippedResult = Refused & {
  outcome: "skipped";
  projectRoot?: string;
  projectStatus: PolicyStatus;
  reason: string;
};

export type KnowledgePageListResult =
  { outcome: "knowledge_pages"; items: KnowledgePageRecord[] } | KnowledgePageSkippedResult;

/** What a list says of one page, without its text. The counts are absent unless they are those of the records now. */
export interface KnowledgePageSummary extends Unreadable<KnowledgePageUnreadable> {
  id: string;
  projectId: string;
  slug: string;
  title: string;
  version: number;
  /** When its current text was saved; a page never written gives its creation. The list's order. */
  savedAt: string;
  updateRequestedAt?: string;
  newSessionCount?: number;
  lateSessionCount?: number;
  needsReview?: boolean;
}

export type KnowledgePageCursorListResult =
  | {
      outcome: "knowledge_page_list";
      /** Last saved first. */
      items: KnowledgePageSummary[];
      /** Of the whole scope, whatever the page shows. Absent unless they are those of the records now. */
      totals?: { pages: number; waiting: number };
      /** `pending` while the state of the pages is behind the records: an empty list then says nothing about them. */
      completeness: Completeness;
    }
  | { outcome: "invalid_cursor"; reason: string }
  | KnowledgePageSkippedResult;

export interface KnowledgePageSearchSection {
  /** Position in the page at `version`. */
  index: number;
  heading: string;
  headingUnique: boolean;
  excerpt: string;
}

export interface KnowledgePageSearchItem extends Unreadable<"sections"> {
  pageId: string;
  projectId: string;
  projectName: string;
  title: string;
  version: number;
  /** Every word of the query is in the title. */
  titleMatched: boolean;
  /** The best matching sections; empty only when `titleMatched`. */
  sections: KnowledgePageSearchSection[];
  /** How many more sections of the page match; absent for none. */
  moreSections?: number;
  /** A section has a source to check, as `KnowledgePageRecord.needsReview`. */
  needsReview?: true;
}

export interface KnowledgePageSearchResult {
  outcome: "knowledge_page_search";
  items: KnowledgePageSearchItem[];
  /** How many more pages match; absent for none, and when the search was cut (`completeness`), which cannot say. */
  morePages?: number;
  /** Pages not listed whose sections nobody can read, so they were not searched; absent for none. */
  unreadablePages?: number;
  completeness: ScanCompleteness;
}

/** The words of a page that are not in its sections. */
export type KnowledgePageText = "title" | "question";

export type RequestKnowledgePageUpdateResult =
  | {
      outcome: "knowledge_page_update_requested";
      page: KnowledgePageRecord;
      /** What an Agent sent for a page that was here with another value: only a person changes these. */
      notChanged?: KnowledgePageText[];
      redactions?: RedactionSummary;
    }
  | { outcome: "invalid_page"; reason: string }
  | KnowledgePageSkippedResult;

export type KnowledgePageNotFoundReasonCode =
  "page_id_as_slug" | "slug_looks_like_id" | "slug_near_match" | "page_not_requested" | "page_unknown";

export interface KnowledgePageNotFoundResult {
  outcome: "not_found";
  slug: string;
  reasonCode: KnowledgePageNotFoundReasonCode;
  reason: string;
  /** The slug to call again with: the page whose id was passed, or the nearest existing or default slug. */
  suggestedSlug?: string;
  existingSlugs: string[];
  existingSlugsOmittedCount?: number;
}

/** `cursor` is not one to read on from; nothing is read. */
export type KnowledgePageReadCursorRefusal = { outcome: "invalid_cursor"; reason: string };

export type KnowledgePageContextResult =
  | KnowledgePageContext
  | KnowledgePageFocusedContext
  | KnowledgePageReviewContext
  | KnowledgePageReviewFallbackContext
  | KnowledgePageReadCursorRefusal
  | KnowledgePageNotFoundResult
  | KnowledgePageSkippedResult;

export interface KnowledgePageVersionConflictResult {
  outcome: "version_conflict";
  reason: string;
  baseVersion: number;
  currentVersion: number;
  /** Headings replaced, added or removed after the token's version; absent when unknown or no token was sent. */
  changedHeadings?: string[];
}

export interface KnowledgePageSectionChanges {
  replaced: string[];
  added: string[];
  removed: string[];
  /** Upserted sections identical to the stored ones; absent when none. A save with no other change creates no version. */
  unchanged?: string[];
}

export type SaveKnowledgePageResult =
  | StoredValueUnreadableResult
  | (Unreadable<"previousSections"> & {
      outcome: "knowledge_page_saved";
      duplicate: boolean;
      page: KnowledgePageRecord;
      redactions?: RedactionSummary;
      sectionChanges?: KnowledgePageSectionChanges;
      /** Saved without a token over a section the user wrote; it stays with the earlier version. */
      replacesManualText?: true;
      warnings?: string[];
      /** The code of each warning, in the same order. */
      warningCodes?: KnowledgePageWarningCode[];
      /** The older Sessions the read before a first version did not show (`unread_history`). */
      unreadHistory?: number;
      /** Source Sessions cut from sections that cited more than the limit, oldest first, by section heading. */
      droppedSourceSessionIds?: Array<{ heading: string; sessionIds: string[] }>;
      size?: KnowledgePageSize;
      splitSuggestion?: KnowledgePageSplitSuggestion;
    })
  | { outcome: "not_found"; slug: string; reason: string }
  | { outcome: "invalid_sources"; reason: string; sessionIds: string[] }
  | KnowledgePageTokenRefusal
  | KnowledgePageCursorRefusal
  /** The idempotencyKey already saved different sections for this page; nothing was written. */
  | ReplayConflictResult
  /** removeHeadings the page has no section for, as sent; nothing was written. */
  | { outcome: "section_not_found"; reason: string; headings: string[] }
  /** The merged page would have no sections, more than maxSections, or more than maxContentChars; nothing was written. */
  | {
      outcome: "page_limit_exceeded";
      reason: string;
      sectionCount: number;
      maxSections: number;
      contentChars: number;
      maxContentChars: number;
      splitSuggestion?: KnowledgePageSplitSuggestion;
    }
  | KnowledgePageVersionConflictResult
  | KnowledgePageSkippedResult;

export type UpdateKnowledgePageResult =
  | { outcome: "knowledge_page_updated"; page: KnowledgePageRecord; redactions?: RedactionSummary }
  | { outcome: "not_found"; pageId: string; reason: string }
  | { outcome: "invalid_sources"; reason: string; sessionIds: string[] }
  | KnowledgePageVersionConflictResult
  | KnowledgePageSkippedResult;

/** One version without its sections or question; `getKnowledgePageVersion` reads one version in full by its ID. */
export interface KnowledgePageVersionSummary {
  id: string;
  version: number;
  title: string;
  author: KnowledgePageAuthor;
  createdAt: string;
}

/** A page of version summaries. It carries no page record: the page and its freshness come from the page list. */
export type KnowledgePageVersionListResult =
  | {
      outcome: "knowledge_page_version_list";
      pageId: string;
      versions: KnowledgePageVersionSummary[];
      completeness: Completeness;
      /** Every stored version, beside the first page only: a row count, as in `KnowledgePageVersionCountResult`. */
      total?: number;
    }
  | { outcome: "not_found"; pageId: string; reason: string }
  | { outcome: "invalid_cursor"; reason: string }
  | KnowledgePageSkippedResult;

/** Every stored version of one page: what the delete confirmation names. A row count; an import may skip numbers. */
export type KnowledgePageVersionCountResult =
  | { outcome: "knowledge_page_version_count"; pageId: string; versionCount: number }
  | { outcome: "not_found"; pageId: string; reason: string }
  | KnowledgePageSkippedResult;

export type KnowledgePageVersionResult =
  | {
      outcome: "knowledge_page_version";
      version: KnowledgePageVersionRecord;
      isCurrent: boolean;
      /** The version before this one (the next lower number), absent for the first: what "compare" reads. */
      previousVersionId?: string;
      sources: Array<{ id: string; title: string }>;
    }
  | { outcome: "not_found"; pageId: string; reason: string }
  | KnowledgePageSkippedResult;

export interface KnowledgePageDeletionCounts {
  knowledgePageVersions: number;
  knowledgePageUpdateRequests: number;
  attentionPreferences: number;
}

export type DeleteKnowledgePageResult =
  | {
      outcome: "knowledge_page_deleted";
      pageId: string;
      projectId: string;
      slug: string;
      deletedAt: string;
      deletedCounts: KnowledgePageDeletionCounts;
      /** See `DeleteSessionResult.fileRewritten`. */
      fileRewritten: boolean;
    }
  | KnowledgePageSkippedResult;

export interface KnowledgePageDigest extends Unreadable<KnowledgePageUnreadable> {
  slug: string;
  title: string;
  status: KnowledgePageStatus;
  newSessionCount: number;
  updatedAt: string;
  content: string;
  sourceSessionIds: string[];
  sourceSessionIdsOmittedCount?: number;
  truncated: boolean;
  needsReview?: boolean;
  reviewSections?: KnowledgePageReviewSection[];
}

/** One of the lists under 待確認, over all of it. */
export interface WaitingList {
  /** How many records the list has, put away or not. */
  listed: number;
  /** Those of them put away (`GET /api/attention?view=suppressed`), in no order. */
  putAway: PutAwayRecord[];
}

export type WaitingKnowledgeResult =
  | {
      outcome: "waiting_knowledge";
      /** What waits for an answer: every record listed, without those put away. Absent while one count is not known. */
      total?: number;
      decisions: WaitingList;
      /** No reminder is about a candidate, so none is put away. */
      candidates: WaitingList;
      /** Active Knowledge that may be out of date. Absent while the server has not caught up with every record. */
      stale?: WaitingList;
      /** Why `stale` and `total` are absent: records still to come, or passed over because nobody can read them. */
      completeness?: PendingCompleteness;
    }
  | ProjectIdSkippedResult;

export interface KnowledgeCandidateListInput {
  projectRoot?: string;
  status?: KnowledgeCandidateStatus;
  reviewedBy?: "agent";
  /** Page size, 1-200 (default 50). */
  limit?: number;
  /** `completeness.nextCursor` of the previous page of the same list. */
  cursor?: string;
}

export type KnowledgeCandidateListResult =
  | {
      outcome: "knowledge_candidates";
      /** Pending: newest first by creation. Decided and Agent-reviewed: latest decision first. */
      items: KnowledgeCandidate[];
      completeness: Completeness;
      /** First page only (a cursor call answers with the list it continues): every candidate the list holds. */
      total?: number;
      /** First page only, as `total`. */
      openRequests?: KnowledgeCandidateRequest[];
      /** First page only, as `total`. In progress on another computer: this one cannot continue them. */
      elsewhereRequests?: KnowledgeCandidateRequest[];
      /** First page only, as `total`. */
      backlog?: KnowledgeCandidateBacklog[];
    }
  | { outcome: "invalid_cursor"; reason: string }
  | KnowledgeCandidateSkippedResult;

export interface DecideKnowledgeCandidateInput {
  candidateId: string;
  decision: "accept" | "reject";
  edits?: Partial<Pick<KnowledgeCandidate, "kind" | "title" | "body" | "tags" | "references" | "appliesTo">>;
}

export type DecideKnowledgeCandidateResult =
  | { outcome: "knowledge_candidate_decided"; candidate: KnowledgeCandidate; knowledge?: KnowledgeRecord }
  | { outcome: "not_found"; candidateId: string }
  | { outcome: "already_decided"; candidate: KnowledgeCandidate }
  /** Not accepted: the source Session is void or in another project, so nothing was written and the candidate stays proposed. */
  | { outcome: "skipped_source_voided"; candidate: KnowledgeCandidate; reason: string }
  | StoredValueUnreadableResult<CopiedListField>
  | ReplayConflictResult
  | KnowledgeCandidateSkippedResult;

export type ProjectScopedItem<T extends { projectId: string }> = Omit<T, "projectId" | "projectName"> & {
  projectId?: string;
} & AnswerLabel<"projectName">;

export interface ContextResult {
  outcome: "context";
  projectStatus?: "tracked";
  tracked?: true;
  clock: ServerClock;
  project?: ProjectRecord & AnswerLabel<"name">;
  projects: Array<ProjectRecord & AnswerLabel<"name">>;
  recentSessions: ProjectScopedItem<SessionDigest>[];
  recentDecisions: RelevantDecisionDigest[];
  recentKnowledge: ProjectScopedItem<KnowledgeDigest>[];
  pendingOutstandingItems: ProjectScopedItem<ContextOutstandingItem>[];
  pendingOutstandingItemsTotal: number;
  pendingOutstandingItemsOmitted: number;
  pendingOutstandingItemsTruncated: number;
  metadataFollowUps: MetadataBackfillPreview["totals"];
  /** Pending or processing Agent requests in this scope, newest first (at most 5 of each kind); Knowledge candidate requests also list failed ones, which block a new request until resumed. */
  pendingRequests: {
    reportSynthesis: Array<
      ReportSynthesisRequest & AnswerLabel<"projectName"> & { sourceSessionIdsOmittedCount?: number }
    >;
    metadataBackfill: Array<MetadataBackfillRequest & AnswerLabel<"projectName">>;
    outstandingCleanup?: OutstandingCleanupRequest[];
    knowledgeCandidates: Array<KnowledgeCandidateRequest & AnswerLabel<"projectName">>;
    knowledgeBacklog?: KnowledgeCandidateBacklogCounts & { requestWith: "work_request_knowledge_candidates" };
    agentDecisions: number;
    /** The first 10 pages that need an update. `status` and `newSessionCount` are absent while they are not known. */
    knowledgePages: Array<{
      slug: string;
      title: string;
      status?: KnowledgePageStatus;
      newSessionCount?: number;
      updateRequested: boolean;
      needsReview?: boolean;
      unreadable?: KnowledgePageUnreadable[];
    }>;
    /** How many more pages need an update than are listed; absent when none, and while it is not known. */
    morePagesWaiting?: number;
    /** Present while the state of the pages is behind the records: the list may miss a page. */
    knowledgePagesCompleteness?: Completeness;
  };
  /** User-confirmed project conventions (at most 5, titles at most 60 characters); never trimmed by the budget. */
  conventions?: {
    readWith: "work_get_knowledge_history (view current)";
    items: Array<{ id: string; title: string; forked?: true }>;
  };
  relevant?: RelevantContext;
  knowledgePages: KnowledgePageDigest[];
  omitted?: ContextOmission[];
  /** Partial when the Knowledge scans behind `relevant` left records unread; MCP omits a complete one (D3). */
  completeness: Completeness;
}

export type AgentContextSupplement =
  | Extract<ContextSupplementIndicator, { type: "knowledge" }>
  | (Extract<ContextSupplementIndicator, { type: "session" }> & { checkout: SessionSource });

/** `ContextResult` as `work_get_context` answers it: REST keeps the other. */
export type AgentContextResult = Omit<ContextResult, "project" | "recentSessions" | "relevant"> & {
  project?: Pick<ProjectRecord, "id" | "name" | "rootPath">;
  position?: WorkPosition;
  recentSessions: Array<
    Omit<ProjectScopedItem<SessionDigest>, "checkout" | "updatedAt"> & { checkout: SessionSource; updatedAt?: string }
  >;
  relevant?: Omit<RelevantContext, "knowledge" | "sessions" | "supplements"> & {
    knowledge: Array<Omit<RelevantContext["knowledge"][number], "type">>;
    sessions: Array<Omit<RelevantContext["sessions"][number], "type"> & { checkout: SessionSource }>;
    supplements?: AgentContextSupplement[];
  };
};

export interface ContextOmission {
  section: string;
  count: number;
  /** The matched lists only: how many of `count` count as a "high" confidence hit. */
  high?: number;
  /** The matched lists only: not every record or query word was read, so `count` may be off. */
  approximate?: true;
  duplicates?: number;
  ids?: string[];
  moreIds?: number;
  reasons?: string[];
  entries?: Array<{
    id: string;
    /** Path-matched Knowledge only: its title, at most 60 characters. */
    title?: string;
    path?: string;
    possiblyStale?: true;
    staleReason?: "broad_applies_to";
    forked?: true;
    needsReview?: true;
    /** Knowledge pages only. With `sections`, whether the page is relevant is not known. */
    unreadable?: KnowledgePageUnreadable[];
    sourceState?: KnowledgeSourceState;
  }>;
  readWith: string;
}

export interface RelevantKnowledgePageDigest {
  id: string;
  projectId?: string;
  projectName?: string;
  slug: string;
  title: string;
  status: KnowledgePageStatus;
  newSessionCount: number;
  needsReview?: boolean;
  reviewSections?: KnowledgePageReviewSection[];
  sections: Array<{
    heading: string;
    content: string;
    sourceSessionIds: string[];
    sourceSessionIdsOmittedCount?: number;
    truncated: boolean;
    reviewSources?: KnowledgePageReviewSource[];
    reviewOmittedSourceCount?: number;
    reviewReasons?: KnowledgePageReviewReason[];
  }>;
}

export type RecallField =
  | "title"
  | "summary"
  | "workSummary"
  | "verificationGaps"
  | "changedFiles"
  | "branch"
  | "event"
  | "raw"
  | "body"
  | "tags"
  | "references"
  | "path";

/** `unreadable` names searched parts of the record: one that nobody can read matched nothing. */
export interface RecallHit extends Unreadable<SessionCellField | KnowledgeCellField> {
  type: "session" | "knowledge";
  id: string;
  projectId: string;
  projectName?: string;
  title: string;
  kind?: KnowledgeKind;
  date: string;
  matchedIn: RecallField[];
  matchedVia?: "synonym";
  section?: string;
  excerpt: string;
  truncated?: boolean;
  matchedPaths?: string[];
  score: number;
  possiblyStale?: boolean;
  staleReason?: "broad_applies_to";
  forked?: true;
  needsReview?: boolean;
  sourceState?: KnowledgeSourceState;
  evidence?: { confirmed: number; contradicted: number };
}

export type ContextSupplementReason =
  | { kind: "related_session"; sourceSessionId: string; relation: "parent" | "related" }
  | { kind: "applied_knowledge"; sourceSessionId: string }
  | { kind: "inferred_path"; path: string; sourceSessionIds: string[] };

export type ContextSupplementIndicator =
  | {
      type: "session";
      id: string;
      title: string;
      includedBecause: Extract<ContextSupplementReason, { kind: "related_session" }>;
    }
  | {
      type: "knowledge";
      id: string;
      title: string;
      includedBecause: Extract<ContextSupplementReason, { kind: "applied_knowledge" | "inferred_path" }>;
      possiblyStale?: boolean;
      staleReason?: "broad_applies_to";
      forked?: true;
      needsReview?: boolean;
      sourceState?: KnowledgeSourceState;
    };

export interface RecallTermHits {
  term: string;
  count: number;
}

export type RecallConfidence = "none" | "low" | "high";

export interface RecallResult {
  outcome: "recall";
  project?: ProjectRecord;
  /** The zone of `from` and `to`, when the read had either. */
  timeZone?: string;
  hits: RecallHit[];
  confidence: RecallConfidence;
  knowledgeConfidence: RecallConfidence;
  termHits?: RecallTermHits[];
  termHitsTruncated?: true;
  /** The matches the limit left out, one entry per type. */
  omitted?: ContextOmission[];
  /** Partial when a scan window or budget left records unread; `confidence: "none"` then means "nothing in what was read". */
  completeness: Completeness;
}

export type RecallQueryResult = RecallResult | SkippedContextResult | CalendarRangeIssue;

/** Inclusive calendar dates (YYYY-MM-DD) of `timeZone`. */
export interface DateRange {
  from?: string;
  to?: string;
  /** IANA zone the dates are days of, e.g. `Asia/Taipei`; without it, the zone of the machine running the server. */
  timeZone?: string;
}

export interface RecallInput extends DateRange {
  q?: string;
  paths?: string[];
  projectRoot?: string;
  limit?: number;
  /** Only records of these types; both without it. */
  types?: Array<"session" | "knowledge">;
}

export const OUTSTANDING_CLEANUP_REQUEST_STATUSES = requestStatuses("outstanding_cleanup_requests");
export type OutstandingCleanupRequestStatus = (typeof OUTSTANDING_CLEANUP_REQUEST_STATUSES)[number];
export const OUTSTANDING_CLEANUP_PROPOSAL_STATUSES = ["pending", "accepted", "rejected"] as const;
export type OutstandingCleanupProposalStatus = (typeof OUTSTANDING_CLEANUP_PROPOSAL_STATUSES)[number];
export const OUTSTANDING_CLEANUP_PROPOSAL_KINDS = ["resolution", "acknowledged"] as const;
export type OutstandingCleanupProposalKind = (typeof OUTSTANDING_CLEANUP_PROPOSAL_KINDS)[number];
export const OUTSTANDING_CLEANUP_VERDICT_STATUSES = ["completed", "not_needed", "acknowledged"] as const;
export type OutstandingCleanupVerdictStatus = (typeof OUTSTANDING_CLEANUP_VERDICT_STATUSES)[number];

export interface OutstandingCleanupRequest {
  id: string;
  projectId: string;
  projectName: string;
  projectNameTruncated?: boolean;
  status: OutstandingCleanupRequestStatus;
  requestedAt: string;
  completedAt?: string;
  itemCount: number;
  examinedCount: number;
  proposalCount: number;
}

export interface CreateOutstandingCleanupRequestInput {
  projectId: string;
  idempotencyKey: string;
}

export interface OutstandingCleanupRequestQuery {
  projectId?: string;
  projectRoot?: string;
  status?: OutstandingCleanupRequestStatus;
  page?: number;
  pageSize?: number;
}

/**
 * The Agent's read of the cleanup requests, by cursor only: `cursor` continues the list and `limit` caps one page, which
 * `budget` cuts by its answer's size (`AnswerBudget`; its frame is the scoped read's project).
 */
export interface OutstandingCleanupRequestCursorQuery extends Omit<
  OutstandingCleanupRequestQuery,
  "page" | "pageSize"
> {
  cursor?: string;
  limit?: number;
  budget?: AnswerBudget<OutstandingCleanupRequest>;
}

/**
 * One request's cleanup context, read by cursor: the snapshot's items in position order, then the later Sessions newest
 * first, each page cut by the answer's budget. `cursor` is the previous page's `completeness.nextCursor`.
 */
export interface OutstandingCleanupContextQuery {
  requestId?: string;
  projectRoot?: string;
  cursor?: string;
}

export interface OutstandingCleanupItem {
  id: string;
  sourceSessionId: string;
  sourceSessionTitle: string;
  sourceSessionCompletedAt: string;
  text: string;
  textTruncated?: boolean;
  sourceSessionTitleTruncated?: boolean;
  examined: boolean;
  stale: boolean;
}

export interface OutstandingCleanupSession extends RecordedVerification, Unreadable<"workSummary"> {
  id: string;
  title: string;
  titleTruncated?: boolean;
  summary: string;
  summaryTruncated?: boolean;
  completedAt: string;
  outcomes?: string[];
  outcomesOmitted?: number;
  outcomesTruncated?: boolean;
  branch?: string;
  branchTruncated?: boolean;
  commitSha?: string;
  commitShaTruncated?: boolean;
  /** Where the commit and the branch were observed; absent when nothing was observed. */
  checkout?: SessionCheckout;
  pullRequests: string[];
  pullRequestsOmitted: number;
}

export interface OutstandingCleanupCompletedAfterRequest {
  total: number;
  sessions: Array<{ id: string; title: string; titleTruncated?: boolean; completedAt: string }>;
}

export type OutstandingCleanupEvidenceIssueCode =
  | "not_found_or_other_project"
  | "voided"
  | "not_finalized"
  | "not_completed"
  | "not_later_than_source"
  | "completed_in_future";

export interface OutstandingCleanupEvidenceIssue {
  itemId: string;
  sessionId: string;
  code: OutstandingCleanupEvidenceIssueCode;
}

export interface OutstandingCleanupProposal {
  id: string;
  requestId: string;
  itemId: string;
  sourceSessionId: string;
  itemText: string;
  /** The `version` of the item with the text shown here: another one once the text or the status was written. */
  itemVersion: string;
  status: "completed" | "not_needed";
  kind: OutstandingCleanupProposalKind;
  reason: string;
  evidenceSessionIds: string[];
  reviewStatus: OutstandingCleanupProposalStatus;
  itemStatus: OutstandingItemStatus;
  createdAt: string;
  decidedAt?: string;
}

export interface SubmitOutstandingCleanupProposalsInput {
  requestId: string;
  idempotencyKey: string;
  examinedItemIds: string[];
  proposals: Array<{
    itemId: string;
    status: OutstandingCleanupVerdictStatus;
    reason: string;
    evidenceSessionIds: string[];
  }>;
}

export interface OutstandingCleanupProposalQuery {
  requestId: string;
  reviewStatus?: OutstandingCleanupProposalStatus;
  page?: number;
  pageSize?: number;
}

/** Why a request for a cleanup is refused. */
export type OutstandingCleanupCreateRejectedReason =
  "idempotency_conflict" | "active_request_exists" | "too_many_items";

/** Why submitted proposals are refused. */
export type OutstandingCleanupSubmitRejectedReason =
  | "invalid_items"
  | "invalid_proposals"
  | "invalid_evidence"
  | "stale_proposal"
  | "already_examined"
  | "idempotency_conflict"
  | "request_closed";

export interface OutstandingCleanupRejectedResult<
  Reason extends string = OutstandingCleanupCreateRejectedReason | OutstandingCleanupSubmitRejectedReason,
> {
  outcome: "rejected";
  reason: Reason;
  itemIds?: string[];
  evidenceIssues?: OutstandingCleanupEvidenceIssue[];
  requestId?: string;
  hint?: string;
}

type OutstandingCleanupUnrefused = ProjectIdSkippedResult | { outcome: "not_found"; requestId: string };
export type OutstandingCleanupFailure = OutstandingCleanupRejectedResult | OutstandingCleanupUnrefused;
export type CreateOutstandingCleanupRequestResult =
  | { outcome: "outstanding_cleanup_request_created"; request: OutstandingCleanupRequest; duplicate: boolean }
  | { outcome: "not_needed"; projectId: string }
  | OutstandingCleanupRejectedResult<OutstandingCleanupCreateRejectedReason>
  | ProjectIdSkippedResult;
export type RequestOutstandingCleanupResult =
  | Extract<CreateOutstandingCleanupRequestResult, { outcome: "outstanding_cleanup_request_created" | "not_needed" }>
  | { outcome: "outstanding_cleanup_request_active"; request: OutstandingCleanupRequest }
  | OutstandingCleanupRejectedResult<OutstandingCleanupCreateRejectedReason>
  | KnowledgeCandidateSkippedResult;
export type OutstandingCleanupRequestListResult =
  | { outcome: "outstanding_cleanup_requests"; requests: OutstandingCleanupRequest[]; pageInfo: PageInfo }
  | ProjectIdSkippedResult
  | KnowledgeCandidateSkippedResult;
/**
 * The requests newest first, `(requestedAt, walk_seq)` descending, each with the count of its source Sessions in place
 * of their IDs (the request's context reads them): a read that follows `completeness.nextCursor` lists
 * every request that stays in its filter exactly once (`requestedAt` is written once). `project` names a scoped read's
 * project and `total`, on the first page only, counts the requests of all pages.
 */
export type OutstandingCleanupRequestCursorResult =
  | ({
      outcome: "outstanding_cleanup_requests";
      items: OutstandingCleanupRequest[];
      completeness: Completeness;
    } & ListFrame)
  | { outcome: "invalid_cursor"; reason: string }
  | ProjectIdSkippedResult
  | KnowledgeCandidateSkippedResult;
export type OutstandingCleanupContextResult =
  | {
      outcome: "outstanding_cleanup_context";
      request: OutstandingCleanupRequest;
      items: OutstandingCleanupItem[];
      sessions: OutstandingCleanupSession[];
      /** On the first page only (a read without a cursor). */
      completedAfterRequest?: OutstandingCleanupCompletedAfterRequest;
      hint: string;
      truncated: boolean;
      completeness: Completeness;
    }
  | { outcome: "no_open_request"; projectId: string }
  | { outcome: "request_not_open"; request: OutstandingCleanupRequest; reason: string }
  | { outcome: "invalid_cursor"; reason: string }
  | KnowledgeCandidateSkippedResult
  | OutstandingCleanupFailure;
/** `OutstandingCleanupContextResult` in the Agent's form: every Session says where it was made. */
export type AgentOutstandingCleanupResult =
  | (Omit<CleanupContextListed, "sessions" | "completedAfterRequest"> & {
      sessions: Array<Omit<OutstandingCleanupSession, "checkout"> & { checkout: SessionSource }>;
      completedAfterRequest?: Omit<OutstandingCleanupCompletedAfterRequest, "sessions"> & {
        sessions: Array<OutstandingCleanupCompletedAfterRequest["sessions"][number] & { checkout: SessionSource }>;
      };
    })
  | Exclude<OutstandingCleanupContextResult, CleanupContextListed>;
type CleanupContextListed = Extract<OutstandingCleanupContextResult, { outcome: "outstanding_cleanup_context" }>;
export type SubmitOutstandingCleanupProposalsResult =
  | {
      outcome: "outstanding_cleanup_proposals_submitted";
      request: OutstandingCleanupRequest;
      examinedItemIds: string[];
      proposalIds: string[];
      duplicate: boolean;
    }
  | OutstandingCleanupRejectedResult<OutstandingCleanupSubmitRejectedReason>
  | OutstandingCleanupUnrefused;
export type OutstandingCleanupProposalListResult =
  | {
      outcome: "outstanding_cleanup_proposals";
      request: OutstandingCleanupRequest;
      proposals: OutstandingCleanupProposal[];
      pageInfo: PageInfo;
    }
  | OutstandingCleanupFailure;
export type CancelOutstandingCleanupRequestResult =
  | { outcome: "outstanding_cleanup_request_cancelled"; request: OutstandingCleanupRequest; duplicate: boolean }
  | OutstandingCleanupFailure;

export const AGENT_REVIEW_REQUEST_STATUSES = requestStatuses("agent_review_requests");
export type AgentReviewRequestStatus = (typeof AGENT_REVIEW_REQUEST_STATUSES)[number];
/** Every kind of item an Agent review holds; `agent_review_request_items.item_kind` allows exactly these. */
export const AGENT_REVIEW_ITEM_KINDS = ["decision", "candidate", "knowledge"] as const;
export type AgentReviewItemKind = (typeof AGENT_REVIEW_ITEM_KINDS)[number];
export type AgentReviewVerdictKind = "confirm" | "reject" | "promote" | "accept" | "archive" | "supersede";
export const AGENT_REVIEW_ITEM_OUTCOMES = ["applied", "skipped_stale", "skipped_reviewed"] as const;
export type AgentReviewItemOutcome = (typeof AGENT_REVIEW_ITEM_OUTCOMES)[number];
export const AGENT_REVIEW_ITEM_STATES = ["open", "applied", "skipped", "stale", "reviewed"] as const;
export type AgentReviewItemState = (typeof AGENT_REVIEW_ITEM_STATES)[number];

export interface AgentReviewRequest extends Unreadable<"knowledgePages"> {
  id: string;
  projectId: string;
  projectName?: string;
  status: AgentReviewRequestStatus;
  requestedAt: string;
  startedAt?: string;
  completedAt?: string;
  failureReason?: string;
  itemCount: number;
  /** Items the 500-item snapshot cap left out; another request after this one takes them. Unchecked Knowledge is never counted here. */
  omittedCount: number;
  decisionCount: number;
  candidateCount: number;
  knowledgeCount: number;
  appliedCount: number;
  skippedCount: number;
  openCount: number;
  /** Only the Web list of completed requests carries this; MCP results never do. */
  knowledgePages?: AgentReviewRequestPage[];
  /** As `total` of a completion. */
  knowledgePagesTotal?: number | null;
  /**
   * `pending` while the state of the pages is behind the records: the list may miss a page, and one may be unconfirmed.
   * `partial` when there are more pages than are listed.
   */
  knowledgePagesCompleteness?: Completeness;
}

export interface AgentReviewRequestQuery {
  projectId?: string;
  status?: AgentReviewRequestStatus;
  page?: number;
  pageSize?: number;
}

export interface CreateAgentReviewRequestInput {
  projectId: string;
  idempotencyKey: string;
}

export interface RequestAgentReviewInput {
  projectRoot: string;
  idempotencyKey?: string;
}

/** One page of a request's snapshot, by cursor: `cursor` is the previous page's `completeness.nextCursor`. */
export interface AgentReviewContextQuery {
  requestId?: string;
  projectRoot?: string;
  cursor?: string;
  /** What the caller adds to the answer (F) and how it weighs an item; without it, the answer as this read returns it. */
  budget?: AnswerBudget<AgentReviewContextItem, AgentReviewContext> & {
    /** An item in at most `room` characters, for one that does not fit a page beside its Session's excerpt (`fitRow`). */
    fit?(item: AgentReviewContextItem, room: number): AgentReviewContextItem;
  };
}

export interface AgentReviewKnowledgeDraft {
  kind?: KnowledgeKind;
  title: string;
  body: string;
  tags?: string[];
  references?: string[];
  appliesTo?: string[];
}

export type AgentReviewVerdict =
  | {
      itemKind: "decision";
      itemId: string;
      /** The item's `seen`, copied from the read that sent it whole. */
      seen: string;
      verdict: "confirm" | "reject" | "promote";
      reason: string;
      knowledge?: AgentReviewKnowledgeDraft;
    }
  | {
      itemKind: "candidate";
      itemId: string;
      seen: string;
      verdict: "accept" | "reject";
      reason: string;
      edits?: Partial<Pick<KnowledgeCandidate, "kind" | "title" | "body" | "tags" | "references" | "appliesTo">>;
    }
  | {
      itemKind: "knowledge";
      itemId: string;
      seen: string;
      verdict: "confirm" | "archive" | "supersede";
      reason: string;
      knowledge?: Partial<Pick<AgentReviewKnowledgeDraft, "kind" | "tags" | "references" | "appliesTo">> &
        Pick<AgentReviewKnowledgeDraft, "title" | "body">;
    };

export interface SubmitAgentReviewVerdictsInput {
  requestId: string;
  idempotencyKey: string;
  verdicts: AgentReviewVerdict[];
  complete?: boolean;
}

export interface AgentReviewSessionContext extends Unreadable<"workSummary"> {
  id: string;
  title: string;
  titleTruncated?: boolean;
  completedAt: string;
  checkout: SessionSource;
  outcomes?: string[];
  outcomesTruncated?: boolean;
  otherDecisions: string[];
  otherDecisionsTruncated?: boolean;
  /** The start of the Session's summary, given when the Session stores no outcome and no decision. */
  summary?: string;
  summaryTruncated?: boolean;
}

export type KnowledgeChangeScope = "direct" | "area";

export interface AgentReviewLaterSession {
  id: string;
  title: string;
  completedAt: string;
  paths: string[];
  scope?: KnowledgeChangeScope;
}

export interface AgentReviewKnowledgeDoubt {
  possiblyStale?: Pick<KnowledgeStaleness, "reason" | "sessionCount" | "directSessions" | "areaSessions">;
  contradicted?: { sessionId?: string; sessionTitle?: string; at: string };
  /** The item's own source Session, voided with nothing else to support the item; `at` is when it was voided. */
  sourceVoided?: { sessionId?: string; sessionTitle?: string; at: string } & Pick<KnowledgeReview, "replaced">;
}

export interface AgentReviewContextItem extends Unreadable<KnowledgeCellField | "overlaps"> {
  itemKind: AgentReviewItemKind;
  id: string;
  state: AgentReviewItemState;
  /** The state this answer sends, for the verdict to carry back; absent when the item is not open or was sent cut. */
  seen?: string;
  sourceSessionId?: string;
  text?: string;
  textTruncated?: boolean;
  kind?: KnowledgeKind;
  title?: string;
  body?: string;
  rationale?: string;
  tags?: string[];
  references?: string[];
  appliesTo?: string[];
  bodyTruncated?: boolean;
  rationaleTruncated?: boolean;
  titleTruncated?: boolean;
  /** Of a Knowledge item on an undecided fork. */
  forked?: true;
  doubt?: AgentReviewKnowledgeDoubt;
  createdAt?: string;
  lastConfirmedAt?: string;
  laterSessions?: Array<AgentReviewLaterSession & { checkout: SessionSource }>;
  laterSessionsOmitted?: number;
  overlaps: KnowledgeCandidateOverlap[];
  /** The whole length of a list this answer shows a part of; absent when the list is whole. */
  tagsCount?: number;
  appliesToCount?: number;
  overlapsCount?: number;
  referencesCount?: number;
}

export interface AgentReviewContext {
  outcome: "agent_review_context";
  request: AgentReviewRequest & AnswerLabel<"projectName">;
  items: AgentReviewContextItem[];
  sessions: AgentReviewSessionContext[];
  /** On the first page only (a read without a cursor). */
  existingKnowledge?: ExistingKnowledge;
  existingKnowledgeOmitted?: ExistingKnowledgeOmitted;
  truncated: boolean;
  hint: string;
  /**
   * Partial with `nextCursor` while the snapshot goes on past this page; `unresumable` when an overlap comparison of this
   * page (live for decisions, at submission for candidates) stopped at its work budget (window `candidates.overlap`).
   */
  completeness: Completeness;
}

export type AgentReviewRejectedReason =
  | "idempotency_conflict"
  | "request_not_open"
  | "request_closed"
  | "not_agent_reviewed"
  /** An overturn named a decision that no longer stands; `requestId` names the request of the one that does. */
  | "decision_changed"
  /** An overturn named a Knowledge revision that is no longer current: the record changed after it was read. */
  | "knowledge_changed"
  /**
   * The rule the verdict created (`knowledgeId`) was changed, confirmed or made a convention since, so overturning would
   * take that back too. Nothing was written.
   */
  | "created_knowledge_kept"
  /** Nobody can read the history that says what the verdict did, or whether someone changed it since. */
  | "history_unreadable";

/** Why a request for an Agent review is refused. */
export type AgentReviewCreateRejectedReason = Extract<AgentReviewRejectedReason, "idempotency_conflict">;

/**
 * Why verdicts are refused. `index_behind`: what later work says of the Knowledge could not be read, so nothing was
 * written; the same verdicts under the same key are taken once it can be (`completeness` says why it could not).
 */
export type AgentReviewSubmitRejectedReason =
  Extract<AgentReviewRejectedReason, "idempotency_conflict" | "request_not_open"> | "index_behind";

export type AgentReviewSkippedResult = KnowledgeCandidateSkippedResult | ProjectIdSkippedResult;

type AgentReviewUnrefused = AgentReviewSkippedResult | { outcome: "not_found"; requestId?: string; itemId?: string };

export type AgentReviewFailure =
  | AgentReviewUnrefused
  | { outcome: "rejected"; reason: AgentReviewRejectedReason; requestId?: string; knowledgeId?: string };

/**
 * Which active Knowledge later work put in doubt could not be told in full, so a snapshot may lack some of it
 * (`completeness` says why, `reason` what to do).
 */
export interface AgentReviewUnchecked {
  completeness: PendingCompleteness;
  reason: string;
}

export type CreateAgentReviewRequestResult =
  | {
      outcome: "agent_review_request";
      request: AgentReviewRequest;
      duplicate: boolean;
      /** The snapshot cap's leftovers (`request.omittedCount`): open another request after this one to take them. */
      remaining?: number;
      unchecked?: AgentReviewUnchecked;
    }
  | { outcome: "agent_review_not_needed"; projectId: string; reason: string }
  /** Nothing could be placed in a snapshot, but some Knowledge was not checked: not the same as nothing to review. */
  | { outcome: "agent_review_unchecked"; projectId: string; unchecked: AgentReviewUnchecked }
  | { outcome: "rejected"; reason: AgentReviewCreateRejectedReason; requestId?: string }
  | AgentReviewUnrefused;

export type RequestAgentReviewResult = CreateAgentReviewRequestResult;

export type AgentReviewRequestListResult =
  { outcome: "agent_review_requests"; requests: AgentReviewRequest[]; pageInfo: PageInfo } | AgentReviewSkippedResult;

export interface AgentReviewPendingProject {
  projectId: string;
  projectName: string;
  decisionCount: number;
  candidateCount: number;
  knowledgeCount: number;
}

export interface AgentReviewPendingListResult {
  outcome: "agent_review_pending";
  projects: AgentReviewPendingProject[];
  /** Present only when `knowledgeCount` may lack Knowledge that later work put in doubt. */
  completeness?: PendingCompleteness;
}

export type AgentReviewContextResult =
  | AgentReviewContext
  | { outcome: "request_not_open"; request: AgentReviewRequest; reason: string }
  | { outcome: "invalid_cursor"; reason: string }
  | AgentReviewFailure;

export const AGENT_REVIEW_RESULT_OUTCOMES = [
  ...AGENT_REVIEW_ITEM_OUTCOMES,
  "not_in_request",
  "knowledge_rejected",
  "not_read",
] as const;
export const AGENT_REVIEW_KNOWLEDGE_OUTCOMES = [
  "not_found",
  "rejected",
  "skipped",
  "idempotency_conflict",
  "stored_value_unreadable",
] as const;

export interface AgentReviewVerdictResult {
  itemKind: AgentReviewItemKind;
  itemId: string;
  outcome: (typeof AGENT_REVIEW_RESULT_OUTCOMES)[number];
  knowledgeId?: string;
  knowledgeOutcome?: string;
  knowledgeReason?: string;
  conventionWithdrawn?: true;
}

/** `sections_unreadable`: nobody can tell whether the page cites a reviewed Session. */
export const AGENT_REVIEW_PAGE_REASONS = [
  "cites_reviewed_session",
  "queued_for_update",
  "sections_unreadable",
] as const;

export interface AgentReviewKnowledgePage {
  slug: string;
  title: string;
  reasons: Array<(typeof AGENT_REVIEW_PAGE_REASONS)[number]>;
}

/** `unconfirmed`: the state of the pages cannot say whether this one still waits. */
export type AgentReviewPageState = "pending" | "updated" | "checked" | "unchanged" | "unconfirmed";

export interface AgentReviewRequestPage extends AgentReviewKnowledgePage {
  state: AgentReviewPageState;
}

export type SubmitAgentReviewVerdictsResult =
  | {
      outcome: "agent_review_verdicts_submitted";
      request: AgentReviewRequest;
      /** Of a repeat whose stored results cannot be read: `results` is then empty, which is not what was decided. */
      unreadable?: Array<"results">;
      results: AgentReviewVerdictResult[];
      duplicate: boolean;
      redactions?: RedactionSummary;
      warnings?: string[];
      completion?: Unreadable<"knowledgePages"> & {
        /** The first 12 of the pages the review touched. */
        knowledgePages: AgentReviewKnowledgePage[];
        /** Of all of them; null when it is not known: an earlier version kept the list alone, or `pending`. */
        total: number | null;
        /** `pending` while the state of the pages is behind the records, `partial` when more than 12 are touched. */
        completeness?: Completeness;
      };
    }
  | {
      outcome: "rejected";
      reason: AgentReviewSubmitRejectedReason;
      requestId?: string;
      /** With `index_behind` only. */
      completeness?: PendingCompleteness;
    }
  | AgentReviewUnrefused;

export type CancelAgentReviewRequestResult =
  { outcome: "agent_review_request_cancelled"; request: AgentReviewRequest; duplicate: boolean } | AgentReviewFailure;

/**
 * Reverses the one Agent decision a person saw: the item's effective decision, named by the request it was made in
 * (`requestId` of an Agent-reviewed Knowledge row, `reviewRequestId` of a decision or candidate; an item is in a request
 * once). A Knowledge overturn also names the revision it saw (`knowledgeRevision` of the row). Reversing a decision
 * that was already reversed answers the same success with `duplicate: true` and writes nothing.
 */
export interface OverturnAgentReviewInput {
  projectRoot: string;
  itemKind: AgentReviewItemKind;
  itemId: string;
  /** Absent when the listed decision or candidate names no request: it came with an import, its review still open. */
  expectedRequestId?: string;
  /** Required for Knowledge: the `knowledgeRevision` the person saw. */
  expectedKnowledgeRevision?: string;
}

export type OverturnAgentReviewResult =
  | {
      outcome: "agent_review_overturned";
      itemKind: AgentReviewItemKind;
      decision?: SessionDecisionRecord;
      candidate?: KnowledgeCandidate;
      reviewedKnowledge?: {
        knowledge: KnowledgeRecord;
        action: "confirmation_withdrawn" | "restored" | "unchanged";
        /** With `restored`, when the archive had withdrawn a convention mark. */
        convention?: KnowledgeConventionPutBack;
        /** Present only when what later work says of the record could not be told in full. */
        completeness?: PendingCompleteness;
      };
      knowledge?: {
        id?: string;
        action: "archived" | "unchanged" | "missing";
        status?: KnowledgeStatus;
      };
      /** The Agent decision that stands on the item after this one was reversed (an earlier verdict), if any. */
      standing?: { requestId: string; verdict: string; decidedAt: string };
      /** The named decision had already been reversed; nothing was written. */
      duplicate?: true;
    }
  | AgentReviewFailure;

export interface AgentReviewedKnowledgeQuery {
  projectRoot?: string;
  /** Page size, 1-200 (default 50). */
  limit?: number;
  /** `completeness.nextCursor` of the previous page of the same list. */
  cursor?: string;
}

export interface AgentReviewedKnowledge {
  knowledge: KnowledgeRecord;
  verdict: "confirm" | "archive" | "supersede";
  reason: string;
  reviewedAt: string;
  /** The request this verdict was made in: the overturn's `expectedRequestId`. */
  requestId: string;
  /**
   * An opaque stamp of the Knowledge record's last write, moved by every write to the row: the overturn's
   * `expectedKnowledgeRevision`. Local to this database.
   */
  knowledgeRevision: string;
  successor?: { id: string; title: string; status: KnowledgeStatus; forked?: true };
}

export type AgentReviewedKnowledgeListResult =
  | {
      outcome: "agent_reviewed_knowledge";
      /** The standing verdict per Knowledge, latest first. */
      items: AgentReviewedKnowledge[];
      completeness: Completeness;
      /** First page only (a cursor call answers with the list it continues): every standing verdict the list holds. */
      total?: number;
    }
  | { outcome: "invalid_cursor"; reason: string }
  | AgentReviewSkippedResult;

export interface RelatedOutstandingItems {
  items: Array<{
    id: string;
    sourceSessionId: string;
    sourceSessionTitle: string;
    sourceSessionCompletedAt: string;
    text: string;
    textTruncated?: boolean;
    sourceSessionTitleTruncated?: boolean;
    /** The item names an issue or version that this Session's own title, summary or outcomes also name. */
    possiblyDone?: true;
    /** Index in this Session's nextSteps of an entry that names an issue this pending item also names. */
    possibleDuplicateOf?: number;
  }>;
  total: number;
  omitted: number;
  /** Partial when the related-pending scan stopped at its window or work budget: `total` counts what was read. */
  completeness: Completeness;
  hint?: string;
}

export interface ContextRelatedOutstandingItems extends Omit<RelatedOutstandingItems, "items" | "completeness"> {
  items: Array<{ id: string; sourceSessionId: string; text: string; textTruncated?: boolean }>;
  /** Only when partial, like `ContextResult.completeness`, so a complete context keeps its budget. */
  completeness?: Completeness;
}

export interface RelevantContext {
  confidence: RecallConfidence;
  knowledgeConfidence: RecallConfidence;
  knowledgeHint?: string;
  knowledge: ProjectScopedItem<RecallHit>[];
  decisions: RelevantDecisionDigest[];
  outstandingItems?: ContextRelatedOutstandingItems;
  /** Pending items of the Sessions passed as linkedSessionIds (same project, at most 10); not repeated in outstandingItems. */
  continuedOutstandingItems?: ContextRelatedOutstandingItems;
  sessions: Array<ProjectScopedItem<RecallHit> & { openItems: string[] }>;
  supplements?: ContextSupplementIndicator[];
  knowledgePages?: RelevantKnowledgePageDigest[];
  termHits?: RecallTermHits[];
  termHitsTruncated?: true;
  hotspots?: HotspotHint[];
  fileHistoryReadWith?: "work_get_file_history";
}

export interface TimelineQuery extends DateRange {
  projectRoot?: string;
  projectId?: string;
  /** Stream rows per page (Sessions, Knowledge events and link rows together), 1-2,000 (default 500). */
  limit?: number;
  /** `completeness.nextCursor` of the previous page of the same range and scope. */
  cursor?: string;
}

export interface TimelineSession extends RecordedVerification {
  id: string;
  projectId: string;
  title: string;
  startedAt?: string;
  completedAt: string;
}

export const TIMELINE_KNOWLEDGE_EVENTS = ["created", "confirmed", "contradicted", "superseded"] as const;
export type TimelineKnowledgeEventKind = (typeof TIMELINE_KNOWLEDGE_EVENTS)[number];

export interface TimelineKnowledgeEvent {
  knowledgeId: string;
  projectId: string;
  title: string;
  kind: TimelineKnowledgeEventKind;
  at: string;
  sessionId?: string;
  supersededById?: string;
}

export interface TimelineLink {
  sessionId: string;
  relatedSessionId: string;
  relation: "continues" | "related";
}

/** Live Sessions of the stream, by verification status. */
export interface TimelineSessionCounts {
  sessions: number;
  passed: number;
  failed: number;
  /** Passed with at least one verification gap (also counted in `passed`). */
  partial: number;
  /** Start records still in progress (also counted in `sessions`); left out when there are none. */
  inProgress?: number;
  /** Counted in `sessions` alone, as nobody can read what was verified; left out when there are none. */
  unreadable?: number;
}

/** One calendar day of the range: live Sessions completed that day. */
export interface TimelineDayTotal extends TimelineSessionCounts {
  /** A day of the result's `timeZone`; a Session counts on the day it completed. */
  date: string;
}

/**
 * Counts over the whole range, computed in SQL; they never depend on which page was read. The days are the range's
 * days only: the Sessions of the days plus `completedAfterRange` are the Sessions of the stream.
 */
export interface TimelineTotals {
  days: TimelineDayTotal[];
  /** Sessions of the stream (started in the range) that completed after its last day. */
  completedAfterRange: TimelineSessionCounts;
  knowledgeEvents: Record<TimelineKnowledgeEventKind, number>;
}

export type TimelineResult =
  | {
      outcome: "timeline";
      from: string;
      to: string;
      /** The zone whose days `from`, `to` and `totals.days` are. */
      timeZone: string;
      projects: Array<{ id: string; name: string }>;
      /**
       * One page of a single stream of Sessions (by completion) and Knowledge events (by time), newest first, split by
       * type. `completeness.nextCursor` reads the next page of the same stream.
       */
      sessions: TimelineSession[];
      knowledgeEvents: TimelineKnowledgeEvent[];
      /**
       * The page's link rows: a live link between two Sessions of the stream is a row directly after its older end (the
       * one later in the stream), so it arrives once, on the page of that end, when both ends are listed.
       */
      links: TimelineLink[];
      completeness: Completeness;
      /** Of every page, in the snapshot of its rows. */
      totals: TimelineTotals;
    }
  | { outcome: "invalid_cursor"; reason: string }
  | SkippedContextResult
  | CalendarRangeIssue;

export interface ActivityQuery {
  projectRoot?: string;
  projectId?: string;
  /** Inclusive calendar dates (YYYY-MM-DD) of `timeZone`; both are required, at most 400 days apart. */
  from: string;
  to: string;
  /** IANA zone the dates are days of; without it, the zone of the machine running the server. */
  timeZone?: string;
}

export interface ActivityDay {
  date: string;
  /** Every Session of the day that is not voided, the ones in progress included. */
  sessions: number;
  /** How many of `sessions` are still in progress; only where there are any. */
  inProgress?: number;
  /** How many of `sessions` have a verification nobody can read, so they may be in progress; only where there are any. */
  unreadable?: number;
}

export type ActivityResult =
  | { outcome: "activity"; from: string; to: string; timeZone: string; days: ActivityDay[] }
  | SkippedContextResult
  | CalendarRangeIssue;

export const HOTSPOT_GROUPS = ["file", "directory"] as const;
export type HotspotGroup = (typeof HOTSPOT_GROUPS)[number];

export interface HotspotQuery extends DateRange {
  projectRoot?: string;
  projectId?: string;
  /** Default 20, at most 100. */
  limit?: number;
  /** Aggregate by file (default) or by the directory that contains it. */
  groupBy?: HotspotGroup;
  /** Only files (or folders) whose path contains this text, in any case. REST asks for `from` with it. */
  q?: string;
}

export interface HotspotSession extends Unreadable<"changedFileChanges"> {
  id: string;
  title: string;
  completedAt: string;
  verificationStatus: StoredVerificationState;
  /** What this Session did to the file; missing for a folder, or when the Session did not record it. */
  change?: ChangedFileChangeStatus;
}

export interface Hotspot {
  projectId: string;
  projectName: string;
  path: string;
  sessionCount: number;
  failedCount: number;
  notRunCount: number;
  /** Passed without gaps, and passed with some; missing for files over all time, which the path index cannot tell. */
  passedCount?: number;
  partialCount?: number;
  lastChangedAt: string;
  recentSessions: HotspotSession[];
}

export type HotspotResult =
  | {
      outcome: "hotspots";
      groupBy: HotspotGroup;
      from?: string;
      to?: string;
      timeZone: string;
      items: Hotspot[];
      /** Every file or folder of the same filters, listed or not; missing while the path index cannot be read. */
      total?: number;
      /**
       * Pending while the path index is behind, being built, or has passed something over. Cut at `limit`, it names the
       * window `insights.hotspots`: a ranking has no next page, and `total` says how many there are.
       */
      completeness: Completeness;
    }
  | SkippedContextResult
  | CalendarRangeIssue;

/** The Sessions counted in one file hotspot (#637), newest completion first. */
export interface HotspotSessionsQuery extends DateRange {
  projectId: string;
  /** The hotspot's path as listed; every spelling that differs only in case or composition reads the same Sessions. */
  path: string;
  /** `completeness.nextCursor` of the page before, with the same project, path and dates. */
  cursor?: string;
  /** Default 20, at most 100. */
  limit?: number;
}

export type HotspotSessionsResult =
  | {
      outcome: "hotspot_sessions";
      items: HotspotSession[];
      /** While pending, a page can list nothing and give back the cursor it was asked with. */
      completeness: Completeness;
    }
  | { outcome: "invalid_cursor"; reason: string }
  | SkippedContextResult
  | CalendarRangeIssue;

export interface HotspotHint {
  path: string;
  days: number;
  sessionCount: number;
  failedCount: number;
  notRunCount: number;
  totalSessions: number;
}

export interface SearchResult {
  session: SessionDigest;
  matchedIn?: RecallField;
  matchedVia?: "synonym";
  section?: string;
  excerpt: string;
}

export interface SearchQueryResult {
  outcome: "search";
  /** The zone of `from` and `to`, when the read had either. */
  timeZone?: string;
  hits: SearchResult[];
  confidence: RecallConfidence;
  termHits?: RecallTermHits[];
  termHitsTruncated?: true;
  warnings?: string[];
  /** The matches the limit left out. */
  omitted?: ContextOmission[];
  /** As a recall's: `pending` with no hits while the search index cannot be read. */
  completeness: Completeness;
}

export interface SkippedContextResult extends Refused {
  outcome: "skipped";
  projectRoot: string;
  projectStatus: PolicyStatus;
  reason: string;
}

export interface SkippedProjectContextResult extends SkippedContextResult {
  tracked: false;
}

/** `ContextQueryResult` in the Agent's form. */
export type AgentContextQueryResult = AgentContextResult | Exclude<ContextQueryResult, ContextResult>;

export type ContextQueryResult = ContextResult | SkippedProjectContextResult;

/**
 * What a folder that is not registered as it is written belongs to: the projects registered at the folder itself by
 * another name of it, or, when there is none, the other checkouts of its repository, also by the names they are
 * registered under, and the projects there.
 */
export interface RepositoryCheckouts {
  same: GrantedProject[];
  checkouts: readonly string[];
  projects: GrantedProject[];
}

export interface ProjectReader {
  readProjectByRootPath(rootPath: string): GrantedProject | undefined;
  /** The last two are empty when the folder is not a member of a repository or its checkouts cannot all be told. */
  readRepositoryProjects?(rootPath: string): RepositoryCheckouts;
}

export * from "./insights.js";

export interface ServerClock {
  serverTime: string;
  /** IANA time zone of the machine running Work Intelligence, e.g. `Asia/Taipei`. */
  timeZone: string;
  utcOffset: string;
}

export interface ProjectStatusResult {
  outcome: "project_status";
  clock: ServerClock;
  projectRoot: string;
  projectStatus: PolicyStatus;
  tracked: boolean;
  project?: ProjectRecord;
  reason?: string;
}

export type RawSnapshotSummary = Omit<RawSnapshotRecord, "content"> & { contentLength: number };

/** A linked Session as an Agent is given it: REST keeps `SessionLinkRecord`. */
export type AgentSessionLink = SessionLinkRecord & { checkout: SessionSource };

/**
 * What an Agent is told of each next step: it reads a cleanup review by its request. `step` is how the step begins, so
 * no reader has to count places.
 */
export type AgentNextStepStatus = { step: string } & Omit<NextStepStatus, "closedByReview">;

type FileListField = "changedFiles" | "changedFilesProvenance" | "changedFileChanges";

/** A whole Session as an Agent is given it: without the files, and without the status, that nobody can read. */
export type AgentSessionRecord = Omit<WorkSessionRecord, "checkout" | "executionStatus" | FileListField> &
  Partial<Pick<WorkSessionRecord, "executionStatus" | FileListField>> & { checkout: SessionSource };

export interface SessionDetailResult extends Omit<
  SessionDetail,
  "session" | "rawSnapshots" | "nextStepStatuses" | "links"
> {
  outcome: "session_detail";
  /** Absent when the Session left no next step. */
  nextStepStatuses?: AgentNextStepStatus[];
  session: AgentSessionRecord & AgentSessionRevision;
  links: CountedPage<AgentSessionLink>;
  rawSnapshots: Array<RawSnapshotRecord | RawSnapshotSummary>;
}

/** These values never become client-controlled SQL identifiers. */
export const SESSION_READ_FIELDS = [
  "session.summary",
  "session.workSummary.outcomes",
  "session.workSummary.scope",
  "session.workSummary.decisions",
  "session.workSummary.verification",
  "session.workSummary.nextSteps",
  "session.verification",
  "session.changedFiles",
  "session.files",
  "session.git",
  "decisions",
  "links",
  "verificationHistory",
  "voidHistory",
  "events",
  "evidence",
  "knowledge",
  "diagrams",
  "rawSnapshots",
] as const;
export type SessionReadField = (typeof SESSION_READ_FIELDS)[number];
export type SessionReadView = "completion" | "handoff";
export interface SessionAgentReadQuery {
  sessionId: string;
  includeRawSnapshots?: boolean;
  view?: SessionReadView;
  select?: SessionReadField[];
  knownRevision?: string;
  linksCursor?: string;
}
export interface AgentSessionRevision {
  /** A hash of what the read holds: equal while the content is. */
  revision: string;
  /** What a write to the Session is made against (`WorkSessionRecord.writeRevision`), on every read of it. */
  writeRevision?: string;
  /** As `WorkSessionRecord.unreadable`, whichever fields were asked for. */
  unreadable?: WorkSessionRecord["unreadable"];
}
export interface SessionProjectionResult {
  outcome: "session_detail";
  projection: {
    version: 1;
    view?: SessionReadView;
    includedFields: SessionReadField[];
    unavailableFields: SessionReadField[];
  };
  session: Pick<WorkSessionRecord, "id" | "projectId" | "title" | "status" | "completedAt"> &
    AgentSessionRevision &
    Partial<
      Pick<
        WorkSessionRecord,
        | "executionStatus"
        | "updatedAt"
        | "voided"
        | "summary"
        | "verification"
        | "changedFiles"
        | "changedFilesProvenance"
        | "changedFileChanges"
        | "commitSha"
        | "gitBranch"
      >
    > & { checkout: SessionSource; workSummary?: Partial<WorkSummarySections>; files?: SessionFileEntry[] };
  /** With `session.workSummary.nextSteps`, by position; absent when it holds none. */
  nextStepStatuses?: AgentNextStepStatus[];
  decisions?: SessionDecisionRecord[];
  links?: CountedPage<AgentSessionLink>;
  verificationHistory?: VerificationUpdateRecord[];
  voidHistory?: VoidAuditRecord[];
  events?: WorkEventRecord[];
  evidence?: EvidenceRecord[];
  knowledge?: KnowledgeRecord[];
  /** Present only when what later work says of `knowledge` could not be told in full. */
  completeness?: PendingCompleteness;
  diagrams?: SessionDiagramRecord[];
  rawSnapshots?: Array<RawSnapshotRecord | RawSnapshotSummary>;
}
export interface SessionUnchangedResult {
  outcome: "session_unchanged";
  session: Pick<WorkSessionRecord, "id" | "projectId" | "title" | "voided" | "writeRevision"> & AgentSessionRevision;
}
export type AgentSessionLinkPageResult =
  | ({ outcome: "session_links_page"; sessionId: string } & CountedPage<AgentSessionLink>)
  | Exclude<SessionLinkPageResult, { outcome: "session_links_page" }>;
export type SessionAgentReadResult =
  SessionDetailQueryResult | SessionProjectionResult | SessionUnchangedResult | AgentSessionLinkPageResult;

export interface SessionNotFoundResult {
  outcome: "not_found";
  sessionId: string;
  reason: string;
}

export type SessionDetailQueryResult = SessionDetailResult | SessionVerificationSkippedResult | SessionNotFoundResult;

export interface AmbiguousCommitShaResult {
  outcome: "ambiguous_commit_sha";
  commitSha: string;
  reason: string;
}

export type SessionCursorListQueryResult =
  | SessionCursorListResult
  | { outcome: "invalid_cursor"; reason: string }
  | SkippedResult
  | ProjectIdSkippedResult
  | AmbiguousCommitShaResult
  | CalendarRangeIssue;

export type DatabaseBackupKind =
  "automatic" | "manual" | "migration" | "deletion" | "session_deletion" | "maintenance" | "restore" | "import";

export interface DatabaseBackup {
  kind: DatabaseBackupKind;
  fileName: string;
  createdAt: string;
  bytes: number;
}

export interface DatabaseBackupListData {
  keep: number;
  automaticKeep: number;
  backups: DatabaseBackup[];
}

/** File names only: the API never exposes filesystem paths. */
export interface DatabaseBackupList extends DatabaseBackupListData {
  outcome: "database_backups";
}

export interface DatabaseBackupCreated extends DatabaseBackupList {
  created: DatabaseBackup;
}

export interface DatabaseBackupDeleted extends DatabaseBackupListData {
  outcome: "backup_deleted";
  deleted: DatabaseBackup;
}

export type DatabaseBackupDeleteResult =
  | DatabaseBackupDeleted
  | { outcome: "backup_not_found" }
  | { outcome: "invalid_backup_file_name" }
  | { outcome: "backup_unavailable"; reason: string };

export interface DatabaseBackupUnavailable {
  outcome: "backup_unavailable";
  reason: string;
}

export type DatabaseInspectionState = "missing" | "ok" | "unhealthy" | "unreadable";
export type DatabaseMaintenanceStatus = "running" | "completed" | "failed";
export type DatabaseMaintenanceFailureCode = "DATABASE_INTEGRITY_FAILED" | "DATABASE_MAINTENANCE_FAILED";

export interface DatabaseMaintenanceRecord {
  startedAt: string;
  completedAt: string | null;
  status: DatabaseMaintenanceStatus;
  backupFileName: string;
  indexedSessions: number;
  indexedKnowledge: number;
  indexedChunks: number;
  indexedPaths: number;
  failureCode: DatabaseMaintenanceFailureCode | null;
}

export type AgentSkillCopyState = "current" | "missing" | "stale" | "unreadable";

export type AgentHookInstallState = "installed" | "stale" | "missing" | "disabled" | "unknown";

export type AgentMcpRegistrationState = "registered" | "direct" | "other" | "missing" | "unknown";

export type AgentRegistrationSource = "app" | "checkout";

export type AgentHookStaleReason = "script-missing" | "shim-differs" | "matcher-outdated" | "shell-outdated";

export interface AgentHookEventStatus {
  event: string;
  matcher: string | null;
  required: boolean;
  state: AgentHookInstallState;
  source: AgentRegistrationSource | null;
  reason?: AgentHookStaleReason;
}

export type AgentObservationState = "current" | "stale" | "none";

export interface SystemAgentConnections {
  codex: {
    observation?: AgentObservationState;
    mcpRegistered: AgentMcpRegistrationState;
    mcpSource?: AgentRegistrationSource | null;
    canonicalSkill: AgentSkillCopyState;
    legacySkill: AgentSkillCopyState;
    hook: AgentHookInstallState;
    hookSource?: AgentRegistrationSource | null;
    hookEvents?: AgentHookEventStatus[];
  };
  claudeCode: {
    observation?: AgentObservationState;
    mcpRegistered: AgentMcpRegistrationState;
    mcpSource?: AgentRegistrationSource | null;
    skill: AgentSkillCopyState;
    hook: AgentHookInstallState;
    hookSource?: AgentRegistrationSource | null;
    hookEvents?: AgentHookEventStatus[];
  };
}

/** `invalid`: a config file exists but the service manager cannot load it; only rewriting it (service:install) helps. */
export type UserServiceState = "running" | "stopped" | "invalid" | "not_installed" | "unavailable" | "unsupported";
export type UserServiceManager = "LaunchAgent" | "Task Scheduler" | "systemd --user";

export interface UserServiceStatus {
  supported: boolean;
  state: UserServiceState;
  manager: UserServiceManager | null;
  enabled: boolean | null;
  running: boolean | null;
  configPath: string | null;
  databasePath: string;
  backupDirectory: string;
  logPath: string;
}

export interface SqliteRuntimeStatus {
  version: string;
  walResetFixed: boolean;
  fixedIn?: string;
  /** Only search ranking is affected: it drifts as records are updated. Absent when it does not. */
  searchRankingDrifts?: true;
}

export interface SystemDesktopStatus {
  managed: true;
  legacyService?: {
    running: "running" | "stopped" | "unknown";
  };
  activePort?: number;
  loginItem?: {
    supported: boolean;
    desired: boolean;
    system: "enabled" | "disabled" | "needs-approval" | "unknown";
  };
  backupDirectory?: string;
  storageRisk?: {
    risk: "network" | "removable" | "cloud-sync" | "hard-link" | "unknown";
    migrationBlocked: boolean;
  };
  language?: {
    preference: "system" | "zh-TW" | "en";
    locale: "zh-TW" | "en";
  };
}

export interface SystemStatus {
  version: string;
  schemaVersion: number;
  database: {
    path: string;
    bytes: number | null;
    state: DatabaseInspectionState;
    schemaVersion: number | null;
    reclaimableBytes?: number;
    reclaimSuggested?: boolean;
  };
  backups: {
    available: boolean;
    latestAutomatic: DatabaseBackup | null;
    count: number;
    totalBytes: number;
  };
  maintenance: DatabaseMaintenanceRecord | null;
  userService: UserServiceStatus;
  desktop?: SystemDesktopStatus;
  mcp: {
    restartRequired: boolean;
    monitoringAvailable: boolean;
    activeProcesses: number;
    outdatedProcesses: number;
    updateAvailableProcesses: number;
    updateAvailable?: boolean;
    message?: string;
    agentObservedWithoutLease?: boolean;
    leaseDiagnosis?: {
      cause: "lease_unreported" | "directory_unwritable" | "scope_mismatch" | "agent_disconnected";
      backendScopeId: string;
      observedScopeId?: string;
      directoryWritable?: boolean;
    };
  };
  agents: SystemAgentConnections;
  sseConnections: number;
  sqlite: SqliteRuntimeStatus;
}

/** Rows of all tables together: an import refuses a larger file, so an export must not write one. */
export const MAX_PROJECT_DATA_ROWS = 200_000;
/** Characters of one value: an import refuses the whole file for a longer one, so an export must not write one. */
export const MAX_PROJECT_DATA_VALUE_LENGTH = 2_000_000;
/** An import reads at most 1 MiB for one value of a file's header, and the ids of the projects are one value. */
export const MAX_EXPORT_PROJECTS = 5_000;
export const PROJECT_DATA_TABLES = [
  "projects",
  "sessions",
  "work_events",
  "raw_snapshots",
  "evidence",
  "void_audit",
  "session_verification_updates",
  "session_links",
  "knowledge",
  "session_decisions",
  "knowledge_pages",
  "knowledge_page_versions",
  "knowledge_page_update_requests",
  "session_diagrams",
  "knowledge_audit",
  "knowledge_feedback",
  "knowledge_candidate_requests",
  "knowledge_candidates",
  "report_synthesis_requests",
  "report_summaries",
  "report_presentations",
  "attention_preferences",
  "metadata_backfill_requests",
  "session_summary_updates",
  "session_work_summary_updates",
  "outstanding_items",
  "outstanding_item_events",
  "outstanding_cleanup_requests",
  "outstanding_cleanup_submissions",
  "outstanding_cleanup_request_items",
  "outstanding_cleanup_proposals",
  "outstanding_cleanup_proposal_evidence",
  "agent_review_requests",
  "agent_review_submissions",
  "agent_review_request_items",
  "report_summary_replacements",
] as const;

export type ProjectDataTable = (typeof PROJECT_DATA_TABLES)[number];

/**
 * Kinds that only files of 1.7.x and before hold: an export writes none and an import skips and counts them. A report
 * can be made again, and a request to fill in metadata or the choice made about a reminder is state of one computer.
 */
export const PROJECT_DATA_TABLES_NOT_CARRIED = [
  "report_synthesis_requests",
  "report_summaries",
  "report_presentations",
  "report_summary_replacements",
  "metadata_backfill_requests",
  "attention_preferences",
] as const satisfies readonly ProjectDataTable[];

export type ProjectDataTableNotCarried = (typeof PROJECT_DATA_TABLES_NOT_CARRIED)[number];
export type ProjectDataCarriedTable = Exclude<ProjectDataTable, ProjectDataTableNotCarried>;

export function isCarriedProjectDataTable(table: ProjectDataTable): table is ProjectDataCarriedTable {
  return !(PROJECT_DATA_TABLES_NOT_CARRIED as readonly ProjectDataTable[]).includes(table);
}

export const PROJECT_DATA_CARRIED_TABLES: readonly ProjectDataCarriedTable[] =
  PROJECT_DATA_TABLES.filter(isCarriedProjectDataTable);

export type ProjectDataValue = string | number | null;

export type ProjectDataRow = Record<string, ProjectDataValue>;

/** The projects one export takes. "All projects" is every id there is when the export is asked for. */
export interface ProjectDataExportScope {
  projectIds: string[];
}

/** The records people ask about before an export: how many of each one or several projects have. */
export interface ProjectDataContentCounts {
  sessions: number;
  knowledge: number;
  knowledgePages: number;
}

export interface ProjectDataProjectCounts extends ProjectDataContentCounts {
  projectId: string;
  /** Those of `sessions` that are voided: an export and a deletion take them, a list leaves them out. */
  voidedSessions: number;
}

/** Links in use between the projects of an export and a project that is not in it. */
export interface ProjectDataLeftOutLinks {
  projectId: string;
  links: number;
}

/** What an export of the projects would hold, and what of them it would leave out. */
export interface ProjectDataExportPreview {
  projectIds: string[];
  counts: ProjectDataContentCounts;
  linksLeftOut: ProjectDataLeftOutLinks[];
  /** Reports whose words were changed by hand; only a full backup keeps those. */
  editedReports: number;
  /** Reports of which a stored value nobody can read leaves open whether they are such a one; none ⇒ left out. */
  unreadableReports?: number;
}

/** What an export wrote. */
export interface ProjectDataExportResult {
  bytes: number;
  /** Stored values nobody can read; the file carries their text, masked. */
  unreadableCells: number;
}

/** The answer that carries the file says `ProjectDataExportResult.unreadableCells` here. */
export const EXPORT_UNREADABLE_CELLS_HEADER = "x-work-intelligence-unreadable-cells";

/** What a file's header says it holds; 1.7.x wrote the last two forms. */
export type ProjectDataFileScope = ProjectDataExportScope | { type: "all" } | { type: "project"; projectId: string };

/** Version 2 (1.8.0) adds columns 1.7.x refuses; a 1.8 build imports versions 1 and 2. */
export const PROJECT_DATA_FORMAT_VERSION = 2;

export interface ProjectDataExport {
  format: "work-intelligence-export";
  formatVersion: 1 | 2;
  schemaVersion: number;
  exportedAt: string;
  scope: ProjectDataFileScope;
  tables: Record<ProjectDataCarriedTable, ProjectDataRow[]> &
    Partial<Record<ProjectDataTableNotCarried, ProjectDataRow[]>>;
}

export interface ProjectPathRemap {
  from: string;
  to: string;
}

/**
 * `merge` adds new rows only; `newer-wins` also replaces a mutable row when the imported copy is newer. A newer local
 * row is always kept.
 */
export const PROJECT_DATA_IMPORT_STRATEGIES = ["merge", "newer-wins"] as const;
export type ProjectDataImportStrategy = (typeof PROJECT_DATA_IMPORT_STRATEGIES)[number];

export interface ProjectDataImportInput {
  bundle: ProjectDataExport;
  projectId?: string;
  remap?: ProjectPathRemap[];
  strategy?: ProjectDataImportStrategy;
  /** Projects of the file, by id, that were permanently deleted here and that the user chose to put back. */
  takeBack?: string[];
  /** The `planDigest` of the preview the user confirmed; an import whose plan differs is refused with `import_plan_changed`. */
  expectedPlanDigest?: string;
  /** Required by an import whose preview has `differences`. */
  choices?: ImportChoices;
}

export type ProjectDataCounts = Partial<Record<ProjectDataTable, number>>;

export type ProjectDataImportConflictCategory =
  | "path"
  | "newer_content"
  | "content"
  /** The file's copy comes after the local one but holds text that is masked here. */
  | "blocked"
  | "unique"
  | "dependency"
  | "missing_parent";

export interface ProjectDataImportConflict {
  table: ProjectDataTable;
  id: string;
  reason: string;
  category?: ProjectDataImportConflictCategory;
}

export interface ProjectDataImportConflictGroup {
  category: ProjectDataImportConflictCategory;
  table: ProjectDataTable;
  reason: string;
  count: number;
  sampleIds: string[];
}

/** `both_changed`: each copy was edited after the version they share. `order_unknown`: nothing recorded says which follows. */
export type ImportDifferenceOrigin = "both_changed" | "order_unknown";
export type ImportSide = "local" | "file";
/** What a row takes: a side, the side whose time is later (none when unknown), or nothing yet, which keeps the local copy. */
export type ImportTake = "newer" | "undecided" | ImportSide;

export type ImportDifferenceField =
  | "title"
  | "direction"
  | "question"
  | "summary"
  | "outcomes"
  | "decisions"
  | "open_items"
  | "diagrams"
  | "body"
  | "sections"
  | "tags"
  | "applies_to"
  | "references"
  | "changed_files"
  | "verification"
  | "commit"
  | "branch"
  | "started_at"
  | "completed_at"
  | "kind"
  | "status"
  | "void_state"
  | "review"
  | "other";

/** Rows alike in all of these; the groups of a preview are disjoint and together hold every such row. */
export interface ImportDifferenceGroup {
  /** The project's id in the file. */
  projectId: string;
  table: ProjectDataTable;
  origin: ImportDifferenceOrigin;
  /** `null`: the times are missing or say nothing. */
  newer: ImportSide | null;
  count: number;
}

/** The rows on both sides with different content where neither copy can be shown to follow the other. */
export interface ImportDifferences {
  /** Identifies the rows and both copies of each; a choice holds only for the digest it was made on. */
  digest: string;
  /** What every row takes before the user chooses. */
  preselected: ImportTake;
  groups: ImportDifferenceGroup[];
  /** The rows whose answer is taken only with that of others. */
  ties?: ImportDifferenceTie[];
}

/** What tells the side a row takes, wherever it is listed. */
export type ImportDifferenceRecord = Pick<ImportDifferenceRow, "projectId" | "table" | "id" | "newer">;

/** The `waiting` rows stay undecided until each row of `on` takes a side; `name` is as the rows are named. */
export interface ImportDifferenceTie {
  waiting: ImportDifferenceRecord[];
  on: Array<ImportDifferenceRecord & Pick<ImportDifferenceRow, "name" | "mark">>;
}

/** The fewest characters of an id shown to tell namesakes apart; fewer do not read as an id. */
export const SHORT_ID_MINIMUM = 4;

/**
 * What tells a record from another of its name: when its work was done or it was made, and the start of its id where
 * another of the differences has that name at that minute too.
 */
export interface ImportRecordMark {
  time: string | null;
  shortId?: string;
}

/** A Session a link goes between, as it stands on this computer. */
export interface ImportLinkEnd extends ImportRecordMark {
  id: string;
  title: string;
}

/** One copy of a link: `from` continues `to`, or the two are related, which has no order. */
export interface ImportLinkCopy {
  from: ImportLinkEnd;
  to: ImportLinkEnd;
  relation: SessionLinkRelation;
  removed: boolean;
}

export interface ImportDifferenceRow extends Omit<ImportDifferenceGroup, "count"> {
  id: string;
  name: string;
  localChangedAt: string | null;
  fileChangedAt: string | null;
  /** Whole values as text, a list as one item per line; `null` when that copy has none. */
  fields: Array<{
    field: ImportDifferenceField;
    local: string | null;
    file: string | null;
    /** The copies nobody can read, whose text is then what is stored. */
    unreadable?: ImportSide[];
  }>;
  /** What tells this record from another of its name; on every row but a `session_links` one. */
  mark?: ImportRecordMark;
  /** Present on a `session_links` row. */
  link?: Record<ImportSide, ImportLinkCopy>;
}

export interface ImportDifferencesQuery {
  /** The choices and the `planDigest` of the preview the rows belong to; another plan is refused with `import_plan_changed`. */
  options: ProjectDataStagedImportOptions;
  projectId?: string;
  table?: ProjectDataTable;
  cursor?: string;
}

export type ImportDifferencesPage = Page<ImportDifferenceRow>;

/** A row takes its pick, or else the rule of its project and table. */
export interface ImportChoices {
  /** The `digest` of the differences these were made on; an import with another one is refused. */
  digest: string;
  /** One for every project and table among the groups. */
  rules: Array<{ projectId: string; table: ProjectDataTable; take: ImportTake }>;
  picks: Array<{ table: ProjectDataTable; id: string; side: ImportSide }>;
}

/** How many rows took each side; `undecided` rows kept the local copy and are listed again by the next import. */
export type ImportTakenCounts = Record<ImportSide | "undecided", number>;

export interface ProjectDataAutoRemap {
  projectId: string;
  from: string;
  to: string;
  snapshots: number;
}

export interface ProjectDataPathRemapCount {
  projects: number;
  snapshots: number;
}

export interface ProjectDataImportPreview {
  outcome: "project_data_import_preview";
  /** Identifies this plan; send it back as `expectedPlanDigest` so the import runs only if the plan is still the same. */
  planDigest: string;
  strategy: ProjectDataImportStrategy;
  additions: ProjectDataCounts;
  skipped: ProjectDataCounts;
  conflicts: ProjectDataCounts;
  updates: ProjectDataCounts;
  keptLocal: ProjectDataCounts;
  renumbered: ProjectDataCounts;
  /** Local rows deleted because a Session's decisions are replaced as a set by the imported copy. */
  replacedLocal: ProjectDataCounts;
  /** Whether applying this plan would write anything; false means the import changes nothing. */
  writesData: boolean;
  selectedProjects: Array<{
    id: string;
    name: string;
    sourceRootPath: string;
    rootPath: string;
    resolution: "existing" | "new" | "conflict";
    /**
     * Permanently deleted here: the rows of the file that went with the project, by table. They stay out unless
     * `takeBack` names the project, and are not in `conflicts`.
     */
    deletedHere?: ProjectDataCounts;
    folderStatus?: ProjectFolderStatus;
  }>;
  /** The rows of the file deleted here by themselves, by table: no `takeBack` returns them. Not in `conflicts`. */
  deletedAlone: ProjectDataCounts;
  /** Absent when there are none. These rows are in none of the counts above. */
  differences?: ImportDifferences;
  remappedPaths: ProjectDataPathRemapCount[];
  autoRemaps: ProjectDataAutoRemap[];
  conflictDetails: ProjectDataImportConflict[];
  conflictDetailsTruncated: boolean;
  conflictGroups: ProjectDataImportConflictGroup[];
  /** Knowledge copies that arrive as project conventions beyond this machine's limit of 5 per project; they import as plain Knowledge. */
  conventionsWithdrawn?: number;
  /** Rules that are project conventions here once the file is in because the file has them as such. Absent when none. */
  conventionsBrought?: number;
  /**
   * Rules here that the file says otherwise of and that stay as they are: a convention there that does not become one
   * here (the limit included), or one here that a person took back there. Absent when none.
   */
  conventionsKeptLocal?: number;
  /**
   * Knowledge items that several active items replace once the file is in, and that the user is then asked about: the
   * forks this import opens or adds an item to. None of the replacements is archived by the import.
   */
  knowledgeForks?: number;
  /**
   * Key times the file wrote another way (an offset, no milliseconds), stored as the same instant in canonical form.
   * Counted over the whole file, as the redaction counts are, also when only one project is imported.
   */
  instantsRewritten?: number;
  /**
   * Knowledge whose Session citation is removed because the Session is another project's or does not exist in the file
   * (a file of 1.4 through 1.7.x; migration 61 removes the same citations on upgrade). The item itself is imported.
   * Counted when the import takes a citation away here: every such item added, and an item updated whose row here cites
   * a Session in a column the rule emptied.
   */
  knowledgeSessionCleared?: number;
  /** Values nobody can read that the import takes as the file has them. Absent when none. */
  unreadableCells?: number;
  /** Values here nobody can read that the import replaces; their texts are kept in the history. Absent when none. */
  unreadableReplaced?: number;
  /** Rows of the file, per table, of the kinds no import takes (`PROJECT_DATA_TABLES_NOT_CARRIED`). */
  notCarried?: ProjectDataCounts;
}

export interface ProjectDataImportStagedHeader {
  schemaVersion: number;
  exportedAt: string;
  scope: ProjectDataFileScope;
  /** Every project of the file, with the folder it had where it was exported. */
  projects: Array<{ id: string; name: string; rootPath: string }>;
}

export interface ProjectDataImportStaged {
  stagingId: string;
  expiresAt: string;
  header: ProjectDataImportStagedHeader;
  /** The preview with the default choices (the strategy the request named), from the same pass that validated it. */
  preview: ProjectDataImportPreview;
}

export type ProjectDataStagedImportOptions = Omit<ProjectDataImportInput, "bundle">;

export interface ProjectDataImportResult extends Omit<ProjectDataImportPreview, "outcome"> {
  outcome: "project_data_imported";
  importedAt: string;
  changed: boolean;
  /** Present when the plan had `differences`. */
  taken?: ImportTakenCounts;
  redactions?: RedactionSummary;
  backupFileName?: string;
  /** This machine's records a page's new content shares no file or link with, passed without being listed. */
  knowledgePagesConfirmedUnrelated?: number;
  /** The same, where a cited source has no file list, so whether they relate is not established. */
  knowledgePagesPartialEvidence?: number;
}

/** One committed import. `sameSourceAsPrevious`: the file and the choices equal those of the import just before. */
export type ProjectDataImportHistoryItem = {
  importedAt: string;
  sameSourceAsPrevious: boolean;
} & (
  | { unreadable: true }
  | {
      unreadable?: never;
      additions: ProjectDataCounts;
      skipped: ProjectDataCounts;
      conflicts: ProjectDataCounts;
      /** `null` here and below: the import did not record it. */
      strategy: ProjectDataImportStrategy | null;
      updates: ProjectDataCounts | null;
      keptLocal: ProjectDataCounts | null;
      renumbered: ProjectDataCounts | null;
      replacedLocal: ProjectDataCounts | null;
      changed: boolean | null;
      /** The differences and whose copy was kept; also `null` when nothing differed. */
      taken: ImportTakenCounts | null;
      /** The rows left out with the projects deleted here, all of these together; a project put back is not one. */
      deletedHere: ProjectDataCounts | null;
      deletedAlone: ProjectDataCounts | null;
    }
);

/** The latest imports, newest first. */
export interface ProjectDataImportHistory {
  items: ProjectDataImportHistoryItem[];
  hasOlder: boolean;
}

export type FolderPickResult =
  | { outcome: "folder_picked"; path: string; name: string }
  | { outcome: "folder_pick_cancelled" }
  | { outcome: "folder_pick_busy" }
  | { outcome: "folder_pick_unavailable"; reason: string };
