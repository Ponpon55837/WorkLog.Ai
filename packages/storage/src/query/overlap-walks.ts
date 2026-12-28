import type { CursorValue } from "./cursor-codec.js";
import { keyBoundsSql, type KeyColumnSql } from "./keyset.js";
import { LENGTH_CLASS_SQL, LONG_SESSION_SQL } from "./session-index-sql.js";
import { longSessionWindows } from "./validity.js";

export const LIVE_BY_COMPLETION = "idx_sessions_project_voided_completed" as const;

/**
 * The Sessions that overlap the period `[start, end)`, those that completed from `start` on and started before `end`,
 * as index walks. With `E = end`, `T` one day and `K` the top length class, that set is
 *
 *   { start <= c < E + T, s < E }  ∪  U(k = 0..K) { class k, E + T <= c < E + 2^(k+1) T, s < E },  class K unbounded,
 *
 * so the first walk reads every Session up to `E + T` and the others the long Sessions of one class each
 * (`longSessionWindows`): the work is bounded by the range, the day after it, each class's completions within twice its
 * longest length after the end, and the Sessions of `2^K` days or more completed later, not by all history since the
 * range. The walks are disjoint. `key` and `after` are the keyset key and cursor each walk's bounds are written on.
 */
export function overlapWalks(
  key: readonly [KeyColumnSql, ...KeyColumnSql[]],
  { start, end }: { start: string; end: string },
  after: readonly CursorValue[] | undefined,
) {
  const windows = longSessionWindows(end);
  return [
    {
      index: LIVE_BY_COMPLETION,
      where: "s.voided_at IS NULL",
      bounds: keyBoundsSql(key, { from: start, before: windows[0]?.from }, after),
    },
    ...windows.map(({ lengthClass, from, before }) => ({
      index: "idx_sessions_long_completed" as const,
      where: `${LENGTH_CLASS_SQL("s.")} = ${lengthClass} AND ${LONG_SESSION_SQL("s.")}`,
      bounds: keyBoundsSql(key, { from, before }, after),
    })),
  ];
}
