/** The statuses of each table by what `REQUEST_STATUS_LEVELS` says of them, and their SQL. */
import {
  isCoveringLevel,
  isElsewhereStatus,
  isPacingLevel,
  isUnendedLevel,
  openRequestStatuses,
  requestStatuses,
  type RequestTable,
} from "@work-intelligence/core";

/** The partial indexes in database-schema.ts repeat them as literals, which a test compares. */
export const OPEN_STATUSES: Record<RequestTable, readonly string[]> = {
  metadata_backfill_requests: openRequestStatuses("metadata_backfill_requests"),
  agent_review_requests: openRequestStatuses("agent_review_requests"),
  outstanding_cleanup_requests: openRequestStatuses("outstanding_cleanup_requests"),
  knowledge_candidate_requests: openRequestStatuses("knowledge_candidate_requests"),
  report_synthesis_requests: openRequestStatuses("report_synthesis_requests"),
};

/** The statuses the list of a project's unfinished requests shows: its own open ones and another computer's. */
export const UNENDED_CANDIDATE_STATUSES = requestStatuses("knowledge_candidate_requests", isUnendedLevel);

/**
 * The request a read by project takes: current(p) = open(p), else newest(p) when level(newest(p)) = -1, else none.
 * `newest` runs only without an open one.
 */
export function currentRequest<Open, Newest extends { status: string }>(
  table: RequestTable,
  open: Open | undefined,
  newest: () => Newest | undefined,
): Open | Newest | undefined {
  if (open) return open;
  const latest = newest();
  return latest && isElsewhereStatus(table, latest.status) ? latest : undefined;
}

/** What a refused read, submission or cancellation says of the request, by the status that refused it. */
export const closedRequestReason = (status: string): string =>
  status === "elsewhere"
    ? "This request is in progress on another computer and was imported here. This computer cannot read it for work, submit to it or cancel it; do not retry. It does not block a new request: open one here if the work is still needed."
    : `This request is already ${status}.`;

const listSql = (statuses: readonly string[]): string => `(${statuses.map((status) => `'${status}'`).join(", ")})`;

/** A table's open statuses as the list of an `IN`. */
export const openStatusSql = (table: RequestTable): string => listSql(OPEN_STATUSES[table]);

/** For a `NOT IN`: the statuses whose request covers nothing. */
export const uncoveringStatusSql = (table: RequestTable): string =>
  listSql(requestStatuses(table, (level) => !isCoveringLevel(level)));

/** For a `NOT IN`: the statuses whose request does not pace the next reminder; none today. */
export const unpacedStatusSql = (table: RequestTable): string =>
  listSql(requestStatuses(table, (level) => !isPacingLevel(level)));
