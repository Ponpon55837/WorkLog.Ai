/*
 * How a read finds rows of `session_paths` (alias `sp`): a Session's by their ids, a path's newest first. A path's order
 * is (completed_at, id) descending, which is display order, because a row's id starts with its Session's `walk_seq`. A
 * cursor keeps the `walk_seq` alone.
 */
import type { ReportVerificationStatus } from "@work-intelligence/core";
import { keyBoundsSql, type KeyRange } from "./query/keyset.js";

export const PATHS_PER_SESSION = 2 ** 11;

/** What the `status` of a row stands for: its place here. The order is that of the names. */
export const STATUS_NAMES: readonly ReportVerificationStatus[] = [
  "failed",
  "in_progress",
  "not_run",
  "not_supplied",
  "passed",
];
export const FAILED = STATUS_NAMES.indexOf("failed");
export const NOT_RUN = STATUS_NAMES.indexOf("not_run");

const NEWEST_FIRST = [
  { sql: "sp.completed_at", direction: "desc", kind: "integer" },
  { sql: "sp.id", direction: "desc", kind: "integer" },
] as const;
export const NEWEST_FIRST_SQL = "ORDER BY completed_at DESC, id DESC";

/** The rows of one Session, by the SQL of its `walk_seq`: the range of ids that holds them. */
export function pathsOfSession(walkSeq: string): string {
  const first = `${walkSeq} * ${PATHS_PER_SESSION}`;
  return `sp.id >= ${first} AND sp.id < ${first} + ${PATHS_PER_SESSION}`;
}

/** The rows of a path inside `range` and after the row of Session `walkSeq` completed at `completedAt`, as SQL. */
export function pathRowBounds(
  range: KeyRange | undefined,
  after: readonly [completedAt: number, walkSeq: number] | undefined,
): ReturnType<typeof keyBoundsSql> {
  return keyBoundsSql(NEWEST_FIRST, range, after && [after[0], after[1] * PATHS_PER_SESSION]);
}
