// The truth of this folder: what each request table's states mean, read from the product's services and written down as
// data. Nothing here imports the product; run-product-cases.mjs and run-product-sequences.mjs compare the two.

import { CONSOLIDATED_STATUS, OPEN_STATUSES } from "../exit-open-requests/merge.mjs";

/**
 * open         the statuses of level 0: some local call moves the row on under the same id. The levels above it are the
 *              same for every table ({failed, cancelled} < completed). No local call leads to a lower level.
 * consolidated what an upgrade makes of the open requests it does not keep, for a table that gains the unique index.
 * unites       a completed request's results are rows of their own, so an import adds those of the other machine.
 * partlyAnswered  decisions and candidates cite the request (review_request_id) while it is still open.
 * oneOpen      the product's contract is at most one open request per project.
 * allProjects  a request may have no project.
 * publishes    a stored result makes its request completed, whatever its state and under either strategy: it is a fact
 *              the new row proves, not a change of the row that is here. Reports have it (`completeRequestsOfSummaries`);
 *              candidates get it with batch b3.
 * counts       the request holds the number of its results (candidate_count).
 * rereads      each read of an open request starts it again (a new started_at), also of a failed one.
 * advances     cancel and retry write max(now, rank + 1 ms) instead of now.
 * transitions  [from, to, how the rank moves, the product's function]
 */
export const TABLES = {
  agent_review: {
    table: "agent_review_requests",
    open: OPEN_STATUSES.agent_review,
    partlyAnswered: true,
    oneOpen: true,
    rereads: true,
    transitions: [
      ["pending", "processing", "later", "AgentReviewService.context"],
      ["processing", "processing", "later", "AgentReviewService.context"],
      ["failed", "processing", "later", "AgentReviewService.context (the retry, same id)"],
      ["processing", "failed", "same", "AgentReviewService.recoverStale"],
      ["pending", "completed", "later", "AgentReviewService.submit -> apply"],
      ["processing", "completed", "later", "AgentReviewService.submit -> apply"],
      ["failed", "completed", "later", "AgentReviewService.submit -> apply"],
      ["pending", "cancelled", "later", "AgentReviewService.cancel"],
      ["processing", "cancelled", "later", "AgentReviewService.cancel"],
      ["failed", "cancelled", "later", "AgentReviewService.cancel"],
    ],
  },
  outstanding_cleanup: {
    table: "outstanding_cleanup_requests",
    open: OPEN_STATUSES.outstanding_cleanup,
    oneOpen: true,
    noAgentState: true,
    transitions: [
      ["pending", "pending", "same", "OutstandingCleanupService.refreshStatus (some items left)"],
      ["pending", "completed", "later", "OutstandingCleanupService.refreshStatus (every item examined)"],
      ["pending", "cancelled", "later", "OutstandingCleanupService.cancel"],
      // Only in a file or a database from before schema 43; no function writes it now.
      ["awaiting_review", "completed", "same", "migration 43; normalizeLegacyCleanupRows for a file"],
    ],
  },
  knowledge_candidate: {
    table: "knowledge_candidate_requests",
    open: OPEN_STATUSES.knowledge_candidate,
    consolidated: CONSOLIDATED_STATUS.knowledge_candidate,
    unites: true,
    publishes: true,
    counts: true,
    oneOpen: true,
    rereads: true,
    transitions: [
      ["pending", "processing", "later", "KnowledgeCandidateService.context"],
      ["processing", "processing", "later", "KnowledgeCandidateService.context"],
      ["failed", "processing", "later", "KnowledgeCandidateService.context (the retry, same id)"],
      ["processing", "failed", "same", "KnowledgeCandidateService.recoverStale"],
      ["pending", "completed", "later", "KnowledgeCandidateService.submit"],
      ["processing", "completed", "later", "KnowledgeCandidateService.submit"],
      ["failed", "completed", "later", "KnowledgeCandidateService.submit"],
      ["pending", "cancelled", "later", "KnowledgeCandidateService.cancel"],
      ["processing", "cancelled", "later", "KnowledgeCandidateService.cancel"],
      ["failed", "cancelled", "later", "KnowledgeCandidateService.cancel"],
      ["pending", "completed", "any", "an import or an upgrade that finds a candidate (batch b3)"],
      ["processing", "completed", "any", "an import or an upgrade that finds a candidate (batch b3)"],
      ["failed", "completed", "any", "an import or an upgrade that finds a candidate (batch b3)"],
      ["cancelled", "completed", "any", "an import or an upgrade that finds a candidate (batch b3)"],
      ["pending", "cancelled", "same", "the upgrade that leaves one open per scope (batch b3)"],
      ["processing", "cancelled", "same", "the upgrade that leaves one open per scope (batch b3)"],
      ["failed", "cancelled", "same", "the upgrade that leaves one open per scope (batch b3)"],
    ],
  },
  report_synthesis: {
    table: "report_synthesis_requests",
    open: OPEN_STATUSES.report_synthesis,
    unites: true,
    oneOpen: false,
    allProjects: true,
    publishes: true,
    advances: true,
    retries: true,
    transitions: [
      ["pending", "processing", "later", "ReportSynthesisService.getReportSynthesisContext"],
      ["processing", "failed", "same", "ReportSynthesisRequestRepository.recover"],
      ["pending", "completed", "later", "ReportSynthesisService.saveReportSummary"],
      ["processing", "completed", "later", "ReportSynthesisService.saveReportSummary"],
      ["pending", "cancelled", "later", "ReportSynthesisService.cancelReportSynthesisRequest"],
      ["processing", "cancelled", "later", "ReportSynthesisService.cancelReportSynthesisRequest"],
      // A retry closes the old request for good and creates another id: this is not a way back to open.
      ["failed", "cancelled", "later", "ReportSynthesisService.retryReportSynthesisRequest"],
      ["cancelled", "cancelled", "later", "ReportSynthesisService.retryReportSynthesisRequest"],
      // An import that brings a summary; completed_at becomes the time of its last summary.
      ["pending", "completed", "any", "completeRequestsOfSummaries"],
      ["processing", "completed", "any", "completeRequestsOfSummaries"],
      ["failed", "completed", "any", "completeRequestsOfSummaries"],
      ["cancelled", "completed", "any", "completeRequestsOfSummaries"],
    ],
  },
  // Judged on the product by ../exit-open-requests; here for the question whether one function serves all five.
  metadata_backfill: {
    table: "metadata_backfill_requests",
    open: OPEN_STATUSES.metadata_backfill,
    consolidated: CONSOLIDATED_STATUS.metadata_backfill,
    oneOpen: true,
    allProjects: true,
    advances: true,
    transitions: [
      ["pending", "processing", "later", "MetadataBackfillService.context"],
      ["processing", "failed", "same", "MetadataBackfillService.recoverStale"],
      ["pending", "completed", "later", "MetadataBackfillService.apply"],
      ["processing", "completed", "later", "MetadataBackfillService.apply"],
      ["pending", "cancelled", "later", "MetadataBackfillService.cancel"],
      ["processing", "cancelled", "later", "MetadataBackfillService.cancel"],
      ["pending", "failed", "same", "the upgrade that leaves one open per scope (batch b3)"],
    ],
  },
};
