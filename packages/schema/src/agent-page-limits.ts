import {
  AGENT_ANSWER_CHARACTERS,
  AGENT_REVIEW_ITEM_KINDS,
  AGENT_REVIEW_ITEM_STATES,
  INSTANT_LAYOUT,
  KEYSET_CURSOR_SHAPES,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_STATUSES,
  METADATA_BACKFILL_REQUEST_STATUSES,
  METADATA_BACKFILL_SCOPE_TYPES,
  OUTSTANDING_CLEANUP_REQUEST_STATUSES,
  REPORT_SYNTHESIS_SCOPE_TYPES,
  REPORT_SYNTHESIS_STATUSES,
  SESSION_DECISION_ORIGINS,
  SESSION_DECISION_REVIEW_STATUSES,
  VERIFICATION_STATUSES,
  WORK_REPORT_PERIODS,
  answerFrameLength,
  itemWeight,
  listFrameLength,
  type AgentReviewContextItem,
  type AgentSessionDecision,
  widestCompleteness,
  type CompactKnowledgeItem,
  type OutstandingCleanupItem,
  type CountedSources,
  type MetadataBackfillItem,
  type MetadataBackfillRequest,
  type OutstandingCleanupRequest,
  type OutstandingCleanupSession,
  type ReportSourcePreview,
  type ReportSynthesisRequest,
  type SessionDigest,
} from "@work-intelligence/core";

/*
 * L = floor((B - F) / w_min) of the Agent's lists read by cursor (`@work-intelligence/core` agent-answer has B and F).
 * They live here, beside the `limit` bounds they set, because their lightest items take the shortest value of an enum
 * the core index defines, which agent-answer cannot read while the index loads.
 */

/** The shortest of a field's values: the lightest item takes it. */
function shortestOf(values: readonly string[]): string {
  return values.reduce((shortest, value) => (value.length < shortest.length ? value : shortest));
}

/**
 * The lightest Session digest: every free string empty, its one time at its stored width (`updatedAt` is left out when it is `completedAt`), the shortest verification
 * status, no changed file, no open item and no optional field, with the project read once at the top. It is a lower bound: without `checkout`, which the Agent's
 * row always has, so that no `limit` accepted before is refused.
 * @internal test-only: exported for the test that holds the MCP's digest form to it.
 */
export const LIGHTEST_SESSION_DIGEST: Omit<SessionDigest, "projectId" | "projectName" | "updatedAt"> = {
  id: "",
  title: "",
  summary: "",
  completedAt: INSTANT_LAYOUT,
  verificationStatus: shortestOf([...VERIFICATION_STATUSES, "not_supplied"]) as SessionDigest["verificationStatus"],
  changedFilesCount: 0,
  openItems: [],
};

/** L of `work_list_sessions`: `floor((B - F) / w_min)`, F the smallest frame, w_min the lightest digest. */
export const SESSION_DIGESTS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("sessions", KEYSET_CURSOR_SHAPES.sessionsList)) /
    itemWeight(LIGHTEST_SESSION_DIGEST),
);

/**
 * The lightest Knowledge item of either view: the compact one, every free string empty, the shortest kind and status,
 * its time at the one stored width, with the project read once at the top.
 * @internal test-only: exported for the test that holds the MCP's compact form to it.
 */
export const LIGHTEST_KNOWLEDGE_ITEM: Omit<CompactKnowledgeItem, "projectId" | "projectName"> = {
  id: "",
  kind: shortestOf(KNOWLEDGE_KINDS) as CompactKnowledgeItem["kind"],
  status: shortestOf(KNOWLEDGE_STATUSES) as CompactKnowledgeItem["status"],
  title: "",
  updatedAt: INSTANT_LAYOUT,
};

/** L of `work_search_knowledge`: `floor((B - F) / w_min)`, F the smallest frame, w_min the lightest item of either view. */
export const KNOWLEDGE_ITEMS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("knowledge", KEYSET_CURSOR_SHAPES.knowledgeList)) /
    itemWeight(LIGHTEST_KNOWLEDGE_ITEM),
);

/**
 * The lightest cleanup request: an empty ID, the shortest status, its time at the one stored width, no completion time
 * and every count 0, with the project read once at the top.
 * @internal test-only: exported for the test that holds the MCP's request form to it.
 */
export const LIGHTEST_CLEANUP_REQUEST: Omit<OutstandingCleanupRequest, "projectId" | "projectName"> = {
  id: "",
  status: shortestOf(OUTSTANDING_CLEANUP_REQUEST_STATUSES) as OutstandingCleanupRequest["status"],
  requestedAt: INSTANT_LAYOUT,
  itemCount: 0,
  examinedCount: 0,
  proposalCount: 0,
};

/** L of `work_list_outstanding_cleanup_requests`: `floor((B - F) / w_min)`, F the smallest frame, w_min the lightest request. */
export const CLEANUP_REQUESTS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("outstanding_cleanup_requests", KEYSET_CURSOR_SHAPES.cleanupRequests)) /
    itemWeight(LIGHTEST_CLEANUP_REQUEST),
);

/*
 * The snapshot contexts frame their items with more than a list does (the request, the hint, a first page's blocks), so
 * the list's frame is a lower bound of theirs and L computed from it bounds their pages too.
 */

/**
 * The lightest item of an Agent review context: the shortest kind and state, an empty ID and no overlap; an item that is
 * not open carries nothing else. @internal test-only: exported for the test that holds the context's items to it.
 */
export const LIGHTEST_REVIEW_CONTEXT_ITEM: AgentReviewContextItem = {
  itemKind: shortestOf(AGENT_REVIEW_ITEM_KINDS) as AgentReviewContextItem["itemKind"],
  id: "",
  state: shortestOf(AGENT_REVIEW_ITEM_STATES) as AgentReviewContextItem["state"],
  overlaps: [],
};

/** L of `work_get_agent_review_context`: `floor((B - F) / w_min)`. */
export const REVIEW_CONTEXT_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("agent_review_context", KEYSET_CURSOR_SHAPES.reviewContext)) /
    itemWeight(LIGHTEST_REVIEW_CONTEXT_ITEM),
);

/**
 * The lightest snapshot item of a cleanup context: every free string empty, its source time at the one stored width and
 * the shorter boolean. @internal test-only: exported for the test that holds the context's items to it.
 */
export const LIGHTEST_CLEANUP_CONTEXT_ITEM: OutstandingCleanupItem = {
  id: "",
  sourceSessionId: "",
  sourceSessionTitle: "",
  sourceSessionCompletedAt: INSTANT_LAYOUT,
  text: "",
  examined: true,
  stale: true,
};

/** L of a cleanup context's items: `floor((B - F) / w_min)`. */
export const CLEANUP_CONTEXT_ITEMS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("outstanding_cleanup_context", KEYSET_CURSOR_SHAPES.cleanupContextItems)) /
    itemWeight(LIGHTEST_CLEANUP_CONTEXT_ITEM),
);

/**
 * The lightest later Session of a cleanup context: every free string empty, its time at the one stored width, the
 * shortest verification status, no outcome and no pull request. @internal test-only: exported for the test that holds
 * the context's Sessions to it.
 */
export const LIGHTEST_CLEANUP_CONTEXT_SESSION: OutstandingCleanupSession = {
  id: "",
  title: "",
  summary: "",
  completedAt: INSTANT_LAYOUT,
  outcomes: [],
  outcomesOmitted: 0,
  outcomesTruncated: true,
  verificationStatus: shortestOf([
    ...VERIFICATION_STATUSES,
    "not_supplied",
  ]) as OutstandingCleanupSession["verificationStatus"],
  pullRequests: [],
  pullRequestsOmitted: 0,
};

/** L of a cleanup context's later Sessions: `floor((B - F) / w_min)`. */
export const CLEANUP_CONTEXT_SESSIONS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS -
    listFrameLength("outstanding_cleanup_context", KEYSET_CURSOR_SHAPES.cleanupLaterSessions)) /
    itemWeight(LIGHTEST_CLEANUP_CONTEXT_SESSION),
);

/**
 * The lightest decision: every free string empty, the shortest origin and review status, its Session's time at the one
 * stored width and no open item, with the project read once at the top.
 * @internal test-only: exported for the test that holds the MCP's decision form to it.
 */
export const LIGHTEST_SESSION_DECISION = {
  id: "",
  text: "",
  origin: shortestOf(SESSION_DECISION_ORIGINS) as AgentSessionDecision["origin"],
  reviewStatus: shortestOf(SESSION_DECISION_REVIEW_STATUSES) as AgentSessionDecision["reviewStatus"],
  sessionId: "",
  sessionTitle: "",
  completedAt: INSTANT_LAYOUT,
  sessionOpenItemCount: 0,
} satisfies AgentSessionDecision;

/** L of `work_list_decisions`: `floor((B - F) / w_min)`, F the smallest frame, w_min the lightest decision. */
export const AGENT_DECISIONS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("session_decisions", KEYSET_CURSOR_SHAPES.decisionsByCompleted)) /
    itemWeight(LIGHTEST_SESSION_DECISION),
);

/** A calendar date as a request stores it: one width, `YYYY-MM-DD`. */
const CALENDAR_DATE_LAYOUT = "YYYY-MM-DD";

/**
 * The lightest report synthesis request: empty ID and key, the shortest scope, period and status, its dates and time at
 * their one stored width, no optional field and no source Session, as the Agent reads it (`CountedSources`).
 * @internal test-only: exported for the test that holds the MCP's request form to it.
 */
export const LIGHTEST_SYNTHESIS_REQUEST: CountedSources<ReportSynthesisRequest> = {
  id: "",
  idempotencyKey: "",
  scopeType: shortestOf(REPORT_SYNTHESIS_SCOPE_TYPES) as ReportSynthesisRequest["scopeType"],
  period: shortestOf(WORK_REPORT_PERIODS) as ReportSynthesisRequest["period"],
  range: { from: CALENDAR_DATE_LAYOUT, to: CALENDAR_DATE_LAYOUT },
  status: shortestOf(REPORT_SYNTHESIS_STATUSES) as ReportSynthesisRequest["status"],
  requestedAt: INSTANT_LAYOUT,
  sourceSessionCount: 0,
};

/** L of `work_list_report_synthesis_requests`: `floor((B - F) / w_min)`, F the list's frame, w_min the lightest request. */
export const SYNTHESIS_REQUESTS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("report_synthesis_requests", KEYSET_CURSOR_SHAPES.synthesisRequests)) /
    itemWeight(LIGHTEST_SYNTHESIS_REQUEST),
);

/**
 * The lightest metadata backfill request, as `LIGHTEST_SYNTHESIS_REQUEST`.
 * @internal test-only: exported for the test that holds the MCP's request form to it.
 */
export const LIGHTEST_BACKFILL_REQUEST: CountedSources<MetadataBackfillRequest> = {
  id: "",
  idempotencyKey: "",
  scopeType: shortestOf(METADATA_BACKFILL_SCOPE_TYPES) as MetadataBackfillRequest["scopeType"],
  status: shortestOf(METADATA_BACKFILL_REQUEST_STATUSES) as MetadataBackfillRequest["status"],
  requestedAt: INSTANT_LAYOUT,
  sourceSessionCount: 0,
};

/** L of `work_list_metadata_backfill_requests`: `floor((B - F) / w_min)`. */
export const BACKFILL_REQUESTS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("metadata_backfill_requests", KEYSET_CURSOR_SHAPES.backfillRequests)) /
    itemWeight(LIGHTEST_BACKFILL_REQUEST),
);

/**
 * The lightest Session with a gap: every free string empty, its time at the one stored width, no changed file, the
 * shortest verification status and one gap, the shorter of the two (every listed Session has one).
 * @internal test-only: exported for the test that holds the MCP's item form to it.
 */
export const LIGHTEST_BACKFILL_ITEM: MetadataBackfillItem = {
  sessionId: "",
  projectId: "",
  projectName: "",
  projectRoot: "",
  title: "",
  completedAt: INSTANT_LAYOUT,
  changedFilesCount: 0,
  changedFilesProvenanceCount: 0,
  changedFileChangesCount: 0,
  changedFiles: [],
  changedFilesProvenance: [],
  changedFileChanges: [],
  verificationStatus: shortestOf([
    ...VERIFICATION_STATUSES,
    "not_supplied",
  ]) as MetadataBackfillItem["verificationStatus"],
  rawSnapshotCount: 0,
  gaps: ["verification"],
};

/** L of `work_preview_metadata_backfill`: `floor((B - F) / w_min)`, F the smallest frame (no project). */
export const BACKFILL_PREVIEW_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("backfill_preview", KEYSET_CURSOR_SHAPES.backfillPreview)) /
    itemWeight(LIGHTEST_BACKFILL_ITEM),
);

/**
 * L of `work_get_metadata_backfill_context`: `floor((B - F) / w_min)`, F the smallest frame (the lightest request as the
 * Agent reads it), w_min the lightest Session with a gap.
 */
export const BACKFILL_CONTEXT_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS -
    answerFrameLength({
      outcome: "metadata_backfill_context",
      request: LIGHTEST_BACKFILL_REQUEST,
      items: [],
      completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.backfillContext),
    })) /
    itemWeight(LIGHTEST_BACKFILL_ITEM),
);

/** The largest answer `work_get_report` may be asked for (`maxCharacters`); 24,000 (B) is its default. */
export const REPORT_ANSWER_MAX_CHARACTERS = 60_000;

/**
 * The lightest source of an Agent report page: a preview with every free string empty, its time at the one stored
 * width, the shortest verification status, nothing shortened and no evidence.
 * @internal test-only: exported for the test that holds the MCP's preview form to it.
 */
export const LIGHTEST_REPORT_SOURCE: ReportSourcePreview = {
  id: "",
  title: "",
  summary: "",
  completedAt: INSTANT_LAYOUT,
  verificationStatus: shortestOf([
    ...VERIFICATION_STATUSES,
    "not_supplied",
  ]) as ReportSourcePreview["verificationStatus"],
  truncatedFields: [],
};

/**
 * L of the report context's sources, for the MCP and REST alike: `floor((B' - F) / w_min)` at B' = 60,000, F the
 * smallest page (a cursor page: no report block, no project), w_min the lightest source. The MCP's answer is at most B
 * (24,000), so its budget ends a page before L does; a page cut by `limit` alone (REST) reaches it.
 */
export const REPORT_SOURCES_PAGE_LIMIT = Math.floor(
  (REPORT_ANSWER_MAX_CHARACTERS -
    answerFrameLength({
      outcome: "report_page",
      items: [],
      completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.reportRequestSources),
    })) /
    itemWeight(LIGHTEST_REPORT_SOURCE),
);
