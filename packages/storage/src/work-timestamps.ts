import type { FinalizeTimeWarningCode } from "@work-intelligence/core";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const CORRECT_IN_PLACE = " Fix a wrong time with work_update_session_metadata; never void and recreate the Session.";

export const BACKFILL_WARNING_HOURS = 24;
export const LONG_SEGMENT_WARNING_DAYS = 7;

/** A warning about a time as what it says: its code and the two instants (ms) its sentence is made from. */
export type TimeWarning = readonly [code: FinalizeTimeWarningCode, earlier: number, later: number];

const iso = (instant: number): string => new Date(instant).toISOString();

const SENTENCES = {
  completed_long_ago: (completedAt: number, now: number) =>
    `completedAt ${iso(completedAt)} is ${((now - completedAt) / HOUR_MS).toFixed(1)} h before the server time; keep it only if this backfills earlier work from evidence. Omit completedAt for work that just finished.${CORRECT_IN_PLACE}`,
  long_segment: (startedAt: number, completedAt: number) =>
    `startedAt ${iso(startedAt)} is ${((completedAt - startedAt) / DAY_MS).toFixed(1)} days before completedAt; use the first message of this segment, not of the whole conversation.${CORRECT_IN_PLACE}`,
  started_after_completed: (completedAt: number, startedAt: number) =>
    `startedAt ${iso(startedAt)} is after completedAt ${iso(completedAt)} and was not applied.${CORRECT_IN_PLACE}`,
} as const satisfies Record<FinalizeTimeWarningCode, (earlier: number, later: number) => string>;

export function timeWarningText([code, earlier, later]: TimeWarning): string {
  return SENTENCES[code](earlier, later);
}

export function suppliedCompletedAtWarnings(completedAt: string | undefined, now = Date.now()): TimeWarning[] {
  if (!completedAt) {
    return [];
  }
  const completed = Date.parse(completedAt);
  return now - completed > BACKFILL_WARNING_HOURS * HOUR_MS ? [["completed_long_ago", completed, now]] : [];
}

export function segmentLengthWarnings(startedAt: string | undefined, completedAt: string): TimeWarning[] {
  if (!startedAt) {
    return [];
  }
  const [started, completed] = [Date.parse(startedAt), Date.parse(completedAt)];
  return completed - started > LONG_SEGMENT_WARNING_DAYS * DAY_MS ? [["long_segment", started, completed]] : [];
}

/**
 * The warnings of the call that wrote which still hold of the record: a long segment as its two times stand now; the
 * other two are about the completion (their first instant), so only while that is the record's.
 */
export function stillUnusual(
  warnings: readonly TimeWarning[],
  record: { startedAt?: string; completedAt: string },
): TimeWarning[] {
  const completed = Date.parse(record.completedAt);
  return warnings.flatMap((warning) => {
    if (warning[0] === "long_segment") return segmentLengthWarnings(record.startedAt, record.completedAt);
    return warning[1] === completed ? [warning] : [];
  });
}

export function startedAfterCompletedWarning(startedAt: string, completedAt: string): TimeWarning {
  return ["started_after_completed", Date.parse(completedAt), Date.parse(startedAt)];
}
