import {
  AGENT_REVIEW_REQUEST_STATUSES,
  KNOWLEDGE_CANDIDATE_REQUEST_STATUSES,
  METADATA_BACKFILL_REQUEST_STATUSES,
  METADATA_BACKFILL_SCOPE_TYPES,
  OUTSTANDING_CLEANUP_REQUEST_STATUSES,
  PENDING_REASONS,
  REPORT_SECTION_KEYS,
  REPORT_SYNTHESIS_SCOPE_TYPES,
  REPORT_SYNTHESIS_STATUSES,
  WORK_REPORT_PERIODS,
  type AgentReviewRequest,
  type AgentReviewUnchecked,
  type CalendarRangeIssue,
  type KnowledgeCandidateRequest,
  type MetadataBackfillRequest,
  type OutstandingCleanupRequest,
  type ReportSummaryIncompleteSource,
  type ReportSynthesisRequest,
  type AgentReviewCreateRejectedReason,
  type OutstandingCleanupCreateRejectedReason,
} from "@work-intelligence/core";
import {
  AGENT_REVIEW_UNCHECKED_GUIDANCE,
  WIDEST_LATER_CHANGE_PENDING,
  type AgentStore,
} from "@work-intelligence/storage";
import {
  BACKLOG,
  NOT_FOUND,
  REDACTIONS,
  SERVER,
  SKIPPED,
  SOURCES_UNREADABLE,
  answerBounds,
  notFoundReceipt,
  putBacklog,
  putRedactions,
  putServer,
  skippedReceipt,
  sourcesUnreadableReceipt,
  storedInstant,
  type ReceiptSurroundings,
  codeOnly,
  codeReceipt,
} from "./receipt-blocks.js";
import {
  BOOL,
  COUNT,
  DISPLAY_TEXT,
  ID,
  INSTANT,
  Receipt,
  TRUE,
  UNKNOWN_CODE,
  count,
  displayText,
  groupBy,
  groupsOf,
  oneOf,
  subsetOf,
  within,
  type Leaf,
  type Shape,
  everyCode,
} from "./receipt-shape.js";
import { notesLeaf, putNotes } from "./write-notes.js";

type Result<Method extends keyof AgentStore> = AgentStore[Method] extends (...args: never[]) => infer R ? R : never;
/** A range the store refuses is answered as invalid input before any receipt (`isCalendarRangeIssue`). */
export type ReportRequestResult = Exclude<Result<"requestReportSynthesis">, CalendarRangeIssue>;
type ReportRetryResult = Result<"retryReportSynthesisRequest">;
type ReportCancelResult = Result<"cancelReportSynthesisRequest">;
type ReportSaveResult = Result<"saveReportSummary">;
type CleanupResult = Result<"requestOutstandingCleanup">;
type ReviewResult = Result<"requestAgentReview">;
type CandidatesResult = Result<"requestKnowledgeCandidates">;
type BackfillResult = Result<"requestMetadataBackfill">;
type BackfillCancelResult = Result<"cancelMetadataBackfillRequest">;

type StoredRequest =
  | ReportSynthesisRequest
  | MetadataBackfillRequest
  | KnowledgeCandidateRequest
  | AgentReviewRequest
  | OutstandingCleanupRequest;

const ID_OMITTED = oneOf("too_wide");

/** What every stored request holds; its source Sessions or items are read with the request's list or context. */
const REQUEST = {
  id: ID,
  idOmitted: ID_OMITTED,
  projectName: DISPLAY_TEXT,
  projectNameTruncated: TRUE,
  requestedAt: INSTANT,
  startedAt: INSTANT,
  completedAt: INSTANT,
  failureReason: DISPLAY_TEXT,
  failureReasonTruncated: TRUE,
} as const satisfies Shape;

const DAY: Leaf = { width: `"2026-01-01"`.length };
const DAY_FORM = /^\d{4}-\d{2}-\d{2}$/;

/** How many Sessions a record names; where its list cannot be read, its name in place of a count. */
const SOURCES = { sourceSessionCount: COUNT, unreadable: subsetOf("sourceSessionIds") } as const satisfies Shape;

const REPORT_REQUEST = {
  ...REQUEST,
  status: oneOf(...REPORT_SYNTHESIS_STATUSES),
  scopeType: oneOf(...REPORT_SYNTHESIS_SCOPE_TYPES),
  period: oneOf(...WORK_REPORT_PERIODS),
  range: { from: DAY, to: DAY },
  ...SOURCES,
} as const satisfies Shape;

const BACKFILL_REQUEST = {
  ...REQUEST,
  status: oneOf(...METADATA_BACKFILL_REQUEST_STATUSES),
  scopeType: oneOf(...METADATA_BACKFILL_SCOPE_TYPES),
  ...SOURCES,
} as const satisfies Shape;

const CANDIDATE_REQUEST = {
  ...REQUEST,
  status: oneOf(...KNOWLEDGE_CANDIDATE_REQUEST_STATUSES),
  ...SOURCES,
  candidateCount: COUNT,
} as const satisfies Shape;

const CLEANUP_COUNTS = ["itemCount", "examinedCount", "proposalCount"] as const;
const CLEANUP_REQUEST = {
  ...REQUEST,
  status: oneOf(...OUTSTANDING_CLEANUP_REQUEST_STATUSES),
  itemCount: COUNT,
  examinedCount: COUNT,
  proposalCount: COUNT,
} as const satisfies Shape & Record<(typeof CLEANUP_COUNTS)[number], Leaf>;

const REVIEW_COUNTS = [
  "itemCount",
  "omittedCount",
  "decisionCount",
  "candidateCount",
  "knowledgeCount",
  "appliedCount",
  "skippedCount",
  "openCount",
] as const;
const REVIEW_REQUEST = {
  ...REQUEST,
  status: oneOf(...AGENT_REVIEW_REQUEST_STATUSES),
  itemCount: COUNT,
  omittedCount: COUNT,
  decisionCount: COUNT,
  candidateCount: COUNT,
  knowledgeCount: COUNT,
  appliedCount: COUNT,
  skippedCount: COUNT,
  openCount: COUNT,
} as const satisfies Shape & Record<(typeof REVIEW_COUNTS)[number], Leaf>;

const day = (value: unknown): string => (typeof value === "string" && DAY_FORM.test(value) ? value : UNKNOWN_CODE);

function putRequest(
  receipt: Pick<Receipt<{ readonly request: typeof REQUEST & { readonly status: Leaf } }>, "put">,
  request: StoredRequest,
): void {
  const id = within(request.id, ID);
  receipt.put("request.id", id);
  if (!id) receipt.put("request.idOmitted", "too_wide");
  receipt.put("request.status", request.status);
  if (request.projectName) {
    const name = displayText(request.projectName);
    receipt.put("request.projectName", name.text);
    if (name.truncated || ("projectNameTruncated" in request && request.projectNameTruncated)) {
      receipt.put("request.projectNameTruncated", true);
    }
  }
  receipt.put("request.requestedAt", storedInstant(request.requestedAt));
  if ("startedAt" in request) receipt.put("request.startedAt", storedInstant(request.startedAt));
  receipt.put("request.completedAt", storedInstant(request.completedAt));
  if ("failureReason" in request && request.failureReason) {
    const reason = displayText(request.failureReason);
    receipt.put("request.failureReason", reason.text);
    if (reason.truncated) receipt.put("request.failureReasonTruncated", true);
  }
}

function putSources<Holder extends "request" | "summary">(
  receipt: { put(path: `${Holder}.${keyof typeof SOURCES}`, value: number | readonly string[]): void },
  holder: Holder,
  record: { sourceSessionIds: string[]; unreadable?: readonly string[] },
): void {
  if (record.unreadable?.includes("sourceSessionIds")) receipt.put(`${holder}.unreadable`, ["sourceSessionIds"]);
  else receipt.put(`${holder}.sourceSessionCount`, count(record.sourceSessionIds.length));
}

function putReportRequest(
  receipt: Pick<Receipt<{ readonly request: typeof REPORT_REQUEST }>, "put">,
  request: ReportSynthesisRequest,
): void {
  putRequest(receipt, request);
  receipt.put("request.scopeType", request.scopeType);
  receipt.put("request.period", request.period);
  receipt.put("request.range.from", day(request.range.from));
  receipt.put("request.range.to", day(request.range.to));
  putSources(receipt, "request", request);
}

function putBackfillRequest(
  receipt: Pick<Receipt<{ readonly request: typeof BACKFILL_REQUEST }>, "put">,
  request: MetadataBackfillRequest,
): void {
  putRequest(receipt, request);
  receipt.put("request.scopeType", request.scopeType);
  putSources(receipt, "request", request);
}

function putCleanupRequest(
  receipt: Pick<Receipt<{ readonly request: typeof CLEANUP_REQUEST }>, "put">,
  request: OutstandingCleanupRequest,
): void {
  putRequest(receipt, request);
  for (const key of CLEANUP_COUNTS) receipt.put(`request.${key}`, count(request[key]));
}

/** A refusal the request's state decides alone, so the state is the reason. */
const refusedByStatus = (outcome: string, statuses: readonly string[]) => ({
  ...codeOnly(outcome),
  status: oneOf(...statuses),
});

function statusReceipt(
  shape: ReturnType<typeof refusedByStatus>,
  result: { outcome: string; status: string },
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(shape);
  receipt.put("outcome", result.outcome);
  receipt.put("status", result.status);
  putServer(receipt, around.server);
  return receipt.value;
}

const REPORT_REQUEST_SHAPES = {
  report_synthesis_request: {
    outcome: oneOf("report_synthesis_request"),
    duplicate: BOOL,
    request: REPORT_REQUEST,
    server: SERVER,
  },
  idempotency_conflict: codeOnly("idempotency_conflict"),
  skipped: SKIPPED,
} as const satisfies Record<ReportRequestResult["outcome"], Shape>;

export function toReportRequestReceipt(
  result: ReportRequestResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "idempotency_conflict") return codeReceipt(result.outcome, around);
  const receipt = new Receipt(REPORT_REQUEST_SHAPES.report_synthesis_request);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putReportRequest(receipt, result.request);
  putServer(receipt, around.server);
  return receipt.value;
}

const REPORT_RETRY_SHAPES = {
  report_synthesis_request_retried: {
    outcome: oneOf("report_synthesis_request_retried"),
    duplicate: BOOL,
    previousRequestId: ID,
    previousRequestIdOmitted: ID_OMITTED,
    request: REPORT_REQUEST,
    server: SERVER,
  },
  report_synthesis_retry_rejected: refusedByStatus("report_synthesis_retry_rejected", REPORT_SYNTHESIS_STATUSES),
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<ReportRetryResult["outcome"], Shape>;

export function toReportRetryReceipt(result: ReportRetryResult, around: ReceiptSurroundings): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "report_synthesis_retry_rejected") {
    return statusReceipt(REPORT_RETRY_SHAPES.report_synthesis_retry_rejected, result, around);
  }
  const receipt = new Receipt(REPORT_RETRY_SHAPES.report_synthesis_request_retried);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  const previous = within(result.previousRequestId, ID);
  receipt.put("previousRequestId", previous);
  if (!previous) receipt.put("previousRequestIdOmitted", "too_wide");
  putReportRequest(receipt, result.request);
  putServer(receipt, around.server);
  return receipt.value;
}

const REPORT_CANCEL_SHAPES = {
  report_synthesis_request_cancelled: {
    outcome: oneOf("report_synthesis_request_cancelled"),
    duplicate: BOOL,
    request: REPORT_REQUEST,
    server: SERVER,
  },
  report_synthesis_cancel_rejected: refusedByStatus("report_synthesis_cancel_rejected", REPORT_SYNTHESIS_STATUSES),
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<ReportCancelResult["outcome"], Shape>;

export function toReportCancelReceipt(
  result: ReportCancelResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "report_synthesis_cancel_rejected") {
    return statusReceipt(REPORT_CANCEL_SHAPES.report_synthesis_cancel_rejected, result, around);
  }
  const receipt = new Receipt(REPORT_CANCEL_SHAPES.report_synthesis_request_cancelled);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putReportRequest(receipt, result.request);
  putServer(receipt, around.server);
  return receipt.value;
}

/** The blocks one summary may hold: 30 themes, verification and comparison, 50 of each other section. */
const MAX_SUMMARY_BLOCKS = 290;
const BLOCK_GROUPS = groupsOf(REPORT_SECTION_KEYS, COUNT, MAX_SUMMARY_BLOCKS);

const WORK_REPORT_PROBLEM_CODES = ["section_not_empty", "no_source", "shared_source"] as const;
/** At most one problem for each of the four sections that must be empty, and one for each of the 50 highlights blocks. */
const PROBLEM_GROUPS = groupsOf(
  WORK_REPORT_PROBLEM_CODES,
  oneOf("themes", "verification", "comparison", "nextSteps"),
  54,
);

const SOURCE_PROBLEM_CODES = [
  "not_in_request",
  "not_available",
  "voided",
  "in_progress",
  "after_request",
  "in_two_blocks",
] as const;
const SOURCE_PROBLEM_GROUPS = groupsOf(SOURCE_PROBLEM_CODES, ID, 50);

const REPORT_SAVE_SHAPES = {
  report_summary_saved: {
    outcome: oneOf("report_summary_saved"),
    duplicate: BOOL,
    summary: { id: ID, idOmitted: ID_OMITTED, ...SOURCES },
    notes: notesLeaf(["earlier_version_text"]),
    redactions: REDACTIONS,
    server: SERVER,
  },
  report_summary_sources_incomplete: {
    outcome: oneOf("report_summary_sources_incomplete"),
    // Two lists in step: a block's 0-based index in its section, and how many of its ids the top-level list lacks.
    incompleteBlocks: BLOCK_GROUPS,
    missingSessionCounts: BLOCK_GROUPS,
    server: SERVER,
  },
  report_summary_blocks_invalid: {
    outcome: oneOf("report_summary_blocks_invalid"),
    // Under each code, the section to empty or the 0-based highlights block to fix.
    problems: PROBLEM_GROUPS,
    // Under each code, the cited ids that cannot be sources, or are in two highlights blocks.
    invalidSources: SOURCE_PROBLEM_GROUPS,
    invalidSourcesOmitted: COUNT,
    incompleteBlocks: BLOCK_GROUPS,
    missingSessionCounts: BLOCK_GROUPS,
    server: SERVER,
  },
  report_summary_request_not_ready: refusedByStatus("report_summary_request_not_ready", REPORT_SYNTHESIS_STATUSES),
  stored_value_unreadable: SOURCES_UNREADABLE,
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<ReportSaveResult["outcome"], Shape>;

/** Two lists in step: each block's 0-based index in its section, and how many of its ids the top-level list lacks. */
function incompleteGroups(blocks: ReportSummaryIncompleteSource[]) {
  return {
    incompleteBlocks: groupBy(
      BLOCK_GROUPS,
      blocks.map(({ section, blockIndex }) => [section, blockIndex] as const),
    ),
    missingSessionCounts: groupBy(
      BLOCK_GROUPS,
      blocks.map(({ section, missingSessionIds }) => [section, count(missingSessionIds.length)] as const),
    ),
  };
}

/** Which version was stored; its text is the request's own, masked as `redactions` counts, and shown in the Web UI. */
export function toReportSaveReceipt(result: ReportSaveResult, around: ReceiptSurroundings): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "stored_value_unreadable") return sourcesUnreadableReceipt(result, around);
  if (result.outcome === "report_summary_request_not_ready") {
    return statusReceipt(REPORT_SAVE_SHAPES.report_summary_request_not_ready, result, around);
  }
  if (result.outcome === "report_summary_sources_incomplete") {
    const receipt = new Receipt(REPORT_SAVE_SHAPES.report_summary_sources_incomplete);
    receipt.put("outcome", result.outcome);
    const groups = incompleteGroups(result.incompleteBlocks);
    receipt.put("incompleteBlocks", groups.incompleteBlocks);
    receipt.put("missingSessionCounts", groups.missingSessionCounts);
    putServer(receipt, around.server);
    return receipt.value;
  }
  if (result.outcome === "report_summary_blocks_invalid") {
    const receipt = new Receipt(REPORT_SAVE_SHAPES.report_summary_blocks_invalid);
    receipt.put("outcome", result.outcome);
    receipt.put(
      "problems",
      groupBy<string | number>(
        PROBLEM_GROUPS,
        result.problems.map((problem) => [
          problem.code,
          problem.code === "section_not_empty" ? problem.section : problem.blockIndex,
        ]),
      ),
    );
    // An id wider than any stored one is left out, not cut, and counted with those past the list.
    const named = result.invalidSources.flatMap(({ sessionId, problem }) =>
      within(sessionId, ID) ? [[problem, sessionId] as const] : [],
    );
    const omitted = result.invalidSourcesOmitted + result.invalidSources.length - named.length;
    receipt.put("invalidSources", groupBy(SOURCE_PROBLEM_GROUPS, named));
    if (omitted > 0) receipt.put("invalidSourcesOmitted", count(omitted));
    const groups = incompleteGroups(result.incompleteBlocks);
    receipt.put("incompleteBlocks", groups.incompleteBlocks);
    receipt.put("missingSessionCounts", groups.missingSessionCounts);
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(REPORT_SAVE_SHAPES.report_summary_saved);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  const id = within(result.summary.id, ID);
  receipt.put("summary.id", id);
  if (!id) receipt.put("summary.idOmitted", "too_wide");
  putSources(receipt, "summary", result.summary);
  putNotes(receipt, result);
  putRedactions(receipt, result.redactions);
  putServer(receipt, around.server);
  return receipt.value;
}

const CLEANUP_REFUSALS = everyCode<OutstandingCleanupCreateRejectedReason>({
  idempotency_conflict: true,
  too_many_items: true,
  active_request_exists: true,
});

const CLEANUP_SHAPES = {
  outstanding_cleanup_request_created: {
    outcome: oneOf("outstanding_cleanup_request_created"),
    duplicate: BOOL,
    request: CLEANUP_REQUEST,
    server: SERVER,
  },
  outstanding_cleanup_request_active: {
    outcome: oneOf("outstanding_cleanup_request_active"),
    request: CLEANUP_REQUEST,
    server: SERVER,
  },
  not_needed: codeOnly("not_needed"),
  rejected: { outcome: oneOf("rejected"), reason: oneOf(...CLEANUP_REFUSALS), server: SERVER },
  skipped: SKIPPED,
} as const satisfies Record<CleanupResult["outcome"], Shape>;

export function toCleanupRequestReceipt(result: CleanupResult, around: ReceiptSurroundings): Record<string, unknown> {
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "not_needed") return codeReceipt(result.outcome, around);
  if (result.outcome === "rejected") {
    const receipt = new Receipt(CLEANUP_SHAPES.rejected);
    receipt.put("outcome", result.outcome);
    receipt.put("reason", result.reason);
    putServer(receipt, around.server);
    return receipt.value;
  }
  if (result.outcome === "outstanding_cleanup_request_active") {
    const receipt = new Receipt(CLEANUP_SHAPES.outstanding_cleanup_request_active);
    receipt.put("outcome", result.outcome);
    putCleanupRequest(receipt, result.request);
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(CLEANUP_SHAPES.outstanding_cleanup_request_created);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putCleanupRequest(receipt, result.request);
  putServer(receipt, around.server);
  return receipt.value;
}

/** `reason` is the product's own text (`AGENT_REVIEW_UNCHECKED_GUIDANCE`). */
const UNCHECKED = {
  completeness: {
    state: oneOf("pending"),
    projection: oneOf(WIDEST_LATER_CHANGE_PENDING.projection),
    reason: oneOf(...PENDING_REASONS),
  },
  reason: oneOf(...Object.values(AGENT_REVIEW_UNCHECKED_GUIDANCE)),
} as const satisfies Shape;

function putUnchecked(
  receipt: Pick<Receipt<{ readonly unchecked: typeof UNCHECKED }>, "put">,
  unchecked: AgentReviewUnchecked | undefined,
): void {
  if (!unchecked) return;
  receipt.put("unchecked.completeness.state", unchecked.completeness.state);
  receipt.put("unchecked.completeness.projection", WIDEST_LATER_CHANGE_PENDING.projection);
  receipt.put("unchecked.completeness.reason", unchecked.completeness.reason);
  receipt.put("unchecked.reason", unchecked.reason);
}

const REVIEW_SHAPES = {
  agent_review_request: {
    outcome: oneOf("agent_review_request"),
    duplicate: BOOL,
    request: REVIEW_REQUEST,
    remaining: COUNT,
    unchecked: UNCHECKED,
    server: SERVER,
  },
  agent_review_not_needed: codeOnly("agent_review_not_needed"),
  agent_review_unchecked: { outcome: oneOf("agent_review_unchecked"), unchecked: UNCHECKED, server: SERVER },
  rejected: {
    outcome: oneOf("rejected"),
    reason: oneOf(...everyCode<AgentReviewCreateRejectedReason>({ idempotency_conflict: true })),
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<ReviewResult["outcome"], Shape>;

export function toReviewRequestReceipt(result: ReviewResult, around: ReceiptSurroundings): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "agent_review_not_needed") return codeReceipt(result.outcome, around);
  if (result.outcome === "rejected") {
    const receipt = new Receipt(REVIEW_SHAPES.rejected);
    receipt.put("outcome", result.outcome);
    receipt.put("reason", result.reason);
    putServer(receipt, around.server);
    return receipt.value;
  }
  if (result.outcome === "agent_review_unchecked") {
    const receipt = new Receipt(REVIEW_SHAPES.agent_review_unchecked);
    receipt.put("outcome", result.outcome);
    putUnchecked(receipt, result.unchecked);
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(REVIEW_SHAPES.agent_review_request);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putRequest(receipt, result.request);
  for (const key of REVIEW_COUNTS) receipt.put(`request.${key}`, count(result.request[key]));
  // From the stored request, so the request sent again reads the same number.
  if (result.request.omittedCount > 0) receipt.put("remaining", count(result.request.omittedCount));
  putUnchecked(receipt, result.unchecked);
  putServer(receipt, around.server);
  return receipt.value;
}

const CANDIDATES_SHAPES = {
  knowledge_candidate_request: {
    outcome: oneOf("knowledge_candidate_request"),
    duplicate: BOOL,
    request: CANDIDATE_REQUEST,
    remaining: BACKLOG,
    server: SERVER,
  },
  knowledge_candidates_not_needed: codeOnly("knowledge_candidates_not_needed"),
  skipped: SKIPPED,
} as const satisfies Record<CandidatesResult["outcome"], Shape>;

export function toCandidatesRequestReceipt(
  result: CandidatesResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "knowledge_candidates_not_needed") return codeReceipt(result.outcome, around);
  const receipt = new Receipt(CANDIDATES_SHAPES.knowledge_candidate_request);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putRequest(receipt, result.request);
  putSources(receipt, "request", result.request);
  receipt.put("request.candidateCount", count(result.request.candidateCount));
  if (result.remaining) {
    putBacklog(receipt, "remaining", result.remaining);
  }
  putServer(receipt, around.server);
  return receipt.value;
}

const BACKFILL_REQUEST_SHAPES = {
  metadata_backfill_request: {
    outcome: oneOf("metadata_backfill_request"),
    duplicate: BOOL,
    request: BACKFILL_REQUEST,
    notCollected: COUNT,
    server: SERVER,
  },
  metadata_backfill_not_needed: {
    outcome: oneOf("metadata_backfill_not_needed"),
    scannedSessions: COUNT,
    server: SERVER,
  },
  idempotency_conflict: codeOnly("idempotency_conflict"),
  skipped: SKIPPED,
} as const satisfies Record<BackfillResult["outcome"], Shape>;

export function toBackfillRequestReceipt(result: BackfillResult, around: ReceiptSurroundings): Record<string, unknown> {
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "idempotency_conflict") return codeReceipt(result.outcome, around);
  if (result.outcome === "metadata_backfill_not_needed") {
    const receipt = new Receipt(BACKFILL_REQUEST_SHAPES.metadata_backfill_not_needed);
    receipt.put("outcome", result.outcome);
    receipt.put("scannedSessions", count(result.scannedSessions));
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(BACKFILL_REQUEST_SHAPES.metadata_backfill_request);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putBackfillRequest(receipt, result.request);
  receipt.put("notCollected", count(result.notCollected));
  putServer(receipt, around.server);
  return receipt.value;
}

const BACKFILL_CANCEL_SHAPES = {
  metadata_backfill_request_cancelled: {
    outcome: oneOf("metadata_backfill_request_cancelled"),
    duplicate: BOOL,
    request: BACKFILL_REQUEST,
    server: SERVER,
  },
  metadata_backfill_cancel_rejected: refusedByStatus(
    "metadata_backfill_cancel_rejected",
    METADATA_BACKFILL_REQUEST_STATUSES,
  ),
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<BackfillCancelResult["outcome"], Shape>;

export function toBackfillCancelReceipt(
  result: BackfillCancelResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "metadata_backfill_cancel_rejected") {
    return statusReceipt(BACKFILL_CANCEL_SHAPES.metadata_backfill_cancel_rejected, result, around);
  }
  const receipt = new Receipt(BACKFILL_CANCEL_SHAPES.metadata_backfill_request_cancelled);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putBackfillRequest(receipt, result.request);
  putServer(receipt, around.server);
  return receipt.value;
}

/**
 * The widest answer of each outcome in either channel: the largest is within AGENT_ANSWER_CHARACTERS.
 *
 * @internal test-only
 */
export const REQUEST_RECEIPT_BOUNDS = {
  work_request_report_synthesis: answerBounds(REPORT_REQUEST_SHAPES),
  work_retry_report_synthesis: answerBounds(REPORT_RETRY_SHAPES),
  work_cancel_report_synthesis: answerBounds(REPORT_CANCEL_SHAPES),
  work_save_report_summary: answerBounds(REPORT_SAVE_SHAPES),
  work_request_outstanding_cleanup: answerBounds(CLEANUP_SHAPES),
  work_request_agent_review: answerBounds(REVIEW_SHAPES),
  work_request_knowledge_candidates: answerBounds(CANDIDATES_SHAPES),
  work_request_metadata_backfill: answerBounds(BACKFILL_REQUEST_SHAPES),
  work_cancel_metadata_backfill: answerBounds(BACKFILL_CANCEL_SHAPES),
};
