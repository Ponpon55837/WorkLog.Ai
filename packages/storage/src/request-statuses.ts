/** The open requests of each table (level 0 in `REQUEST_STATUS_LEVELS`) and their SQL. */
import { openRequestStatuses, type RequestTable } from "@work-intelligence/core";

/** The partial indexes in database-schema.ts repeat them as literals, which a test compares. */
export const OPEN_STATUSES: Record<RequestTable, readonly string[]> = {
  metadata_backfill_requests: openRequestStatuses("metadata_backfill_requests"),
  agent_review_requests: openRequestStatuses("agent_review_requests"),
  outstanding_cleanup_requests: openRequestStatuses("outstanding_cleanup_requests"),
  knowledge_candidate_requests: openRequestStatuses("knowledge_candidate_requests"),
  report_synthesis_requests: openRequestStatuses("report_synthesis_requests"),
};

/** A table's open statuses as the list of an `IN`. */
export const openStatusSql = (table: RequestTable): string =>
  `(${OPEN_STATUSES[table].map((status) => `'${status}'`).join(", ")})`;
