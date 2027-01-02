import { isCalendarDate, utcMilliseconds, type ReportCalendarParts } from "@work-intelligence/core";
import type {
  ReportMetricComparison,
  ReportPeriod,
  ReportRange,
  ReportTimeSlot,
  ReportTrendGranularity,
  ReportTrendPoint,
  SessionVerificationFilter,
  TimelineDayTotal,
  WorkEventType,
  WorkReportPeriod,
} from "@work-intelligence/core";
import { STATE_MEANINGS } from "./session-verification.js";

export interface ReportTimelineRow {
  completedAt: string;
  events: number;
}

/** A Session of a period as a report page counts it; the flags are 0 or 1. */
export interface ReportPeriodSession extends ReportTimelineRow {
  id: string;
  /** The state its verification is shown in (`SESSION_VERIFICATION_SQL`), or that nobody can read it. */
  status: SessionVerificationFilter | "unreadable";
  noFiles: number;
  noHandoff: number;
}

export interface ReportEventRow {
  id: string;
  session_id: string;
  type: WorkEventType;
  summary: string;
  occurred_at: string;
}

/** A calendar date read by core's date rules (F4), as midnight UTC; years 0000 to 9999 are taken as written. */
function parseUtcCalendarDate(value: string): Date {
  if (!isCalendarDate(value)) throw new Error("Report date must use a valid YYYY-MM-DD value.");
  return new Date(utcMilliseconds(Number(value.slice(0, 4)), Number(value.slice(5, 7)), Number(value.slice(8, 10))));
}

/** Midnight UTC of a day given as `Date.UTC` takes it (month from 0, overflow rolls over), without its 1900 rule. */
function utcDate(year: number, monthIndex: number, day: number): Date {
  return new Date(utcMilliseconds(year, monthIndex + 1, day));
}

function formatUtcCalendarDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function getReportRange(period: ReportPeriod, anchorValue: string): { from: string; to: string } {
  const anchor = parseUtcCalendarDate(anchorValue);
  if (period === "day") {
    const day = formatUtcCalendarDate(anchor);
    return { from: day, to: day };
  }

  if (period === "year") {
    const from = utcDate(anchor.getUTCFullYear(), 0, 1);
    const to = utcDate(anchor.getUTCFullYear(), 11, 31);
    return { from: formatUtcCalendarDate(from), to: formatUtcCalendarDate(to) };
  }

  if (period === "quarter") {
    const quarterMonth = Math.floor(anchor.getUTCMonth() / 3) * 3;
    const from = utcDate(anchor.getUTCFullYear(), quarterMonth, 1);
    const to = utcDate(anchor.getUTCFullYear(), quarterMonth + 3, 0);
    return { from: formatUtcCalendarDate(from), to: formatUtcCalendarDate(to) };
  }

  if (period === "month") {
    const from = utcDate(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1);
    const to = utcDate(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 0);
    return { from: formatUtcCalendarDate(from), to: formatUtcCalendarDate(to) };
  }

  const mondayOffset = (anchor.getUTCDay() + 6) % 7;
  const from = new Date(anchor);
  from.setUTCDate(from.getUTCDate() - mondayOffset);
  const to = new Date(from);
  to.setUTCDate(to.getUTCDate() + 6);
  return { from: formatUtcCalendarDate(from), to: formatUtcCalendarDate(to) };
}

function reportRangeDays(range: ReportRange): number {
  return (parseUtcCalendarDate(range.to).getTime() - parseUtcCalendarDate(range.from).getTime()) / 86_400_000 + 1;
}

export function getReportTrendGranularity(period: WorkReportPeriod, range: ReportRange): ReportTrendGranularity {
  if (period === "custom") {
    return reportRangeDays(range) > 92 ? "month" : "day";
  }
  return period === "quarter" || period === "year" ? "month" : "day";
}

/** The index of the last start not after `instant`, by binary search; `starts` is ascending and begins at or before it. */
function lastStartAtOrBefore(starts: readonly number[], instant: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle]! <= instant) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * Per-day or per-month counts of the report's Sessions. A Session falls on the day whose start is the last one not
 * after its completion, from the report's calendar; a month is the union of its days. No zone rule is read here, so the
 * buckets add up to the period's total by construction.
 */
export function buildReportTrends(
  granularity: ReportTrendGranularity,
  days: ReportCalendarParts["days"],
  timeline: ReportTimelineRow[],
): ReportTrendPoint[] {
  const keyLength = granularity === "month" ? 7 : 10;
  const starts = days.map((day) => day.start);
  const buckets = new Map<string, { sessions: number; events: number }>();
  for (const row of timeline) {
    const bucketKey = days[lastStartAtOrBefore(starts, Date.parse(row.completedAt))]!.date.slice(0, keyLength);
    const bucket = buckets.get(bucketKey) ?? { sessions: 0, events: 0 };
    bucket.sessions += 1;
    bucket.events += row.events;
    buckets.set(bucketKey, bucket);
  }
  const dates =
    granularity === "month"
      ? [...new Set(days.map((day) => `${day.date.slice(0, 7)}-01`))]
      : days.map((day) => day.date);
  return dates.map((date) => {
    const bucket = buckets.get(date.slice(0, keyLength));
    return { date, sessions: bucket?.sessions ?? 0, events: bucket?.events ?? 0 };
  });
}

/** The days with Sessions, each with its verification counts as the timeline gives them. */
export function buildReportDays(
  days: ReportCalendarParts["days"],
  sessions: readonly ReportPeriodSession[],
): TimelineDayTotal[] {
  const starts = days.map((day) => day.start);
  const totals = new Map<string, TimelineDayTotal>();
  for (const { completedAt, status } of sessions) {
    const { date } = days[lastStartAtOrBefore(starts, Date.parse(completedAt))]!;
    const day = totals.get(date) ?? { date, sessions: 0, passed: 0, failed: 0, partial: 0 };
    day.sessions += 1;
    if (STATE_MEANINGS[status].passes) day.passed += 1;
    if (status === "partial") day.partial += 1;
    if (status === "failed") day.failed += 1;
    if (status === "unreadable") day.unreadable = (day.unreadable ?? 0) + 1;
    totals.set(date, day);
  }
  return [...totals.values()].sort((left, right) => (left.date < right.date ? -1 : 1));
}

/** Six four-hour slots of a day report, counted by Session completion against the calendar's slot starts. */
export function buildReportTimeSlots(slotStarts: readonly number[], timeline: ReportTimelineRow[]): ReportTimeSlot[] {
  const slots: ReportTimeSlot[] = slotStarts.map((_, index) => ({ startHour: index * 4, sessions: 0, events: 0 }));
  for (const row of timeline) {
    const slot = slots[lastStartAtOrBefore(slotStarts, Date.parse(row.completedAt))]!;
    slot.sessions += 1;
    slot.events += row.events;
  }
  return slots;
}

export function compareReportMetric(current: number, previous: number): ReportMetricComparison {
  const delta = current - previous;
  return {
    current,
    previous,
    delta,
    direction: delta === 0 ? "flat" : delta > 0 ? "up" : "down",
  };
}
