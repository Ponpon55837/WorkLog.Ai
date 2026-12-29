/**
 * The one definition of what a status of a request means: its level, per request table.
 *
 *   level(s) = 0   workable: this computer can move the request on
 *              1   ended without a result, so terminal: level(s) > 0
 *              2   completed, terminal too
 *             -1   in progress on another computer: not workable here and not ended
 *
 * The order of the keys is the order of the statuses.
 */
export type RequestStatusLevel = -1 | 0 | 1 | 2;

export const REQUEST_STATUS_LEVELS = {
  metadata_backfill_requests: { pending: 0, processing: 0, completed: 2, failed: 1, cancelled: 1 },
  agent_review_requests: { pending: 0, processing: 0, completed: 2, failed: 0, cancelled: 1, elsewhere: -1 },
  outstanding_cleanup_requests: { pending: 0, awaiting_review: 0, completed: 2, cancelled: 1, elsewhere: -1 },
  knowledge_candidate_requests: { pending: 0, processing: 0, completed: 2, failed: 0, cancelled: 1, elsewhere: -1 },
  report_synthesis_requests: { pending: 0, processing: 0, completed: 2, failed: 1, cancelled: 1 },
} as const satisfies Record<string, Record<string, RequestStatusLevel>>;

export type RequestTable = keyof typeof REQUEST_STATUS_LEVELS;
type StatusOf<Table extends RequestTable> = keyof (typeof REQUEST_STATUS_LEVELS)[Table] & string;

/** Undefined for a status the table does not hold. */
export function requestStatusLevel(table: RequestTable, status: string): RequestStatusLevel | undefined {
  const levels: Readonly<Record<string, RequestStatusLevel>> = REQUEST_STATUS_LEVELS[table];
  return levels[status];
}

export const isWorkableLevel = (level: RequestStatusLevel): boolean => level === 0;
export const isElsewhereLevel = (level: RequestStatusLevel): boolean => level === -1;
/** What the request names counts as done or being done. */
export const isCoveringLevel = (level: RequestStatusLevel): boolean => level === 0 || level === 2;
/** Whether having asked paces the next reminder. */
export const isPacingLevel = (level: RequestStatusLevel): boolean => level >= 0;
/** Not ended, here or on another computer. */
export const isUnendedLevel = (level: RequestStatusLevel): boolean => level <= 0;

/** False for a status the table does not hold. Only a workable request can be claimed, submitted to or cancelled. */
export function isWorkableStatus(table: RequestTable, status: string): boolean {
  const level = requestStatusLevel(table, status);
  return level !== undefined && isWorkableLevel(level);
}

/** False for a status the table does not hold. */
export function isElsewhereStatus(table: RequestTable, status: string): boolean {
  const level = requestStatusLevel(table, status);
  return level !== undefined && isElsewhereLevel(level);
}

/** A table's statuses, or those whose level is accepted. */
export function requestStatuses<Table extends RequestTable>(
  table: Table,
  accepts: (level: RequestStatusLevel) => boolean = () => true,
): StatusOf<Table>[] {
  return (Object.keys(REQUEST_STATUS_LEVELS[table]) as StatusOf<Table>[]).filter((status) =>
    accepts(requestStatusLevel(table, status)!),
  );
}

/** The statuses of level 0. */
export function openRequestStatuses<Table extends RequestTable>(table: Table): StatusOf<Table>[] {
  return requestStatuses(table, isWorkableLevel);
}
