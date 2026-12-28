/** The statuses of each table by what `REQUEST_STATUS_LEVELS` says of them, and their SQL. */
import {
  isCoveringLevel,
  isPacingLevel,
  openRequestStatuses,
  requestStatuses,
  type RequestTable,
} from "@work-intelligence/core/request-statuses";

/** The partial indexes in database-schema.ts repeat them as literals, which a test compares. */
export const OPEN_STATUSES: Record<RequestTable, readonly string[]> = {
  metadata_backfill_requests: openRequestStatuses("metadata_backfill_requests"),
  agent_review_requests: openRequestStatuses("agent_review_requests"),
  outstanding_cleanup_requests: openRequestStatuses("outstanding_cleanup_requests"),
  knowledge_candidate_requests: openRequestStatuses("knowledge_candidate_requests"),
  report_synthesis_requests: openRequestStatuses("report_synthesis_requests"),
};

const listSql = (statuses: readonly string[]): string => `(${statuses.map((status) => `'${status}'`).join(", ")})`;

/** A table's open statuses as the list of an `IN`. */
export const openStatusSql = (table: RequestTable): string => listSql(OPEN_STATUSES[table]);

/** For a `NOT IN`: the statuses whose request covers nothing. */
export const uncoveringStatusSql = (table: RequestTable): string =>
  listSql(requestStatuses(table, (level) => !isCoveringLevel(level)));

/** For a `NOT IN`: the statuses whose request does not pace the next reminder; none today. */
export const unpacedStatusSql = (table: RequestTable): string =>
  listSql(requestStatuses(table, (level) => !isPacingLevel(level)));
