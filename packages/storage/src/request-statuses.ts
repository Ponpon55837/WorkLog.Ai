/** Which requests are open. It imports nothing: the worker that writes a backup reads it too. */
export type RequestTable =
  | "metadata_backfill_requests"
  | "agent_review_requests"
  | "outstanding_cleanup_requests"
  | "knowledge_candidate_requests"
  | "report_synthesis_requests";

/**
 * The statuses of level 0 (`request-merge.ts`), the open ones. The partial indexes in database-schema.ts repeat them as literals, which a test
 * compares.
 */
export const OPEN_STATUSES: Record<RequestTable, readonly string[]> = {
  metadata_backfill_requests: ["pending", "processing"],
  agent_review_requests: ["pending", "processing", "failed"],
  outstanding_cleanup_requests: ["pending", "awaiting_review"],
  knowledge_candidate_requests: ["pending", "processing", "failed"],
  report_synthesis_requests: ["pending", "processing"],
};

/** A table's open statuses as the list of an `IN`. */
export const openStatusSql = (table: RequestTable): string =>
  `(${OPEN_STATUSES[table].map((status) => `'${status}'`).join(", ")})`;
