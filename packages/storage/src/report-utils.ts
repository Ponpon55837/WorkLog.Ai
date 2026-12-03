import { calendarDateIn, hourIn, isCalendarDate, utcMilliseconds } from "@work-intelligence/core";
import type {
  ReportMetricComparison,
  ReportPeriod,
  ReportRange,
  ReportTimeSlot,
  ReportTrendGranularity,
  ReportTrendPoint,
  VerificationSummary,
  WorkEventType,
  WorkReportPeriod,
} from "@work-intelligence/core";

export interface ReportTimelineRow {
  completedAt: string;
  events: number;
}

export interface ReportEventRow {
  id: string;
  session_id: string;
  project_id: string;
  type: WorkEventType;
  summary: string;
  occurred_at: string;
}

const VERIFICATION_LABELS: Record<VerificationSummary["status"], string> = {
  passed: "Passed",
  failed: "Failed",
  in_progress: "進行中",
  not_run: "未執行",
};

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

export function getPreviousReportRange(period: ReportPeriod, range: ReportRange): ReportRange {
  const from = parseUtcCalendarDate(range.from);
  if (period === "day") {
    from.setUTCDate(from.getUTCDate() - 1);
    const previousDay = formatUtcCalendarDate(from);
    return { from: previousDay, to: previousDay };
  }

  if (period === "year") {
    const previousFrom = utcDate(from.getUTCFullYear() - 1, 0, 1);
    const previousTo = utcDate(from.getUTCFullYear() - 1, 11, 31);
    return { from: formatUtcCalendarDate(previousFrom), to: formatUtcCalendarDate(previousTo) };
  }

  if (period === "quarter") {
    const previousFrom = utcDate(from.getUTCFullYear(), from.getUTCMonth() - 3, 1);
    const previousTo = utcDate(from.getUTCFullYear(), from.getUTCMonth(), 0);
    return { from: formatUtcCalendarDate(previousFrom), to: formatUtcCalendarDate(previousTo) };
  }

  if (period === "month") {
    const previousFrom = utcDate(from.getUTCFullYear(), from.getUTCMonth() - 1, 1);
    const previousTo = utcDate(from.getUTCFullYear(), from.getUTCMonth(), 0);
    return { from: formatUtcCalendarDate(previousFrom), to: formatUtcCalendarDate(previousTo) };
  }

  const previousFrom = new Date(from);
  previousFrom.setUTCDate(previousFrom.getUTCDate() - 7);
  const previousTo = new Date(previousFrom);
  previousTo.setUTCDate(previousTo.getUTCDate() + 6);
  return { from: formatUtcCalendarDate(previousFrom), to: formatUtcCalendarDate(previousTo) };
}

function listCalendarDates(range: ReportRange): string[] {
  const current = parseUtcCalendarDate(range.from);
  const end = parseUtcCalendarDate(range.to);
  const dates: string[] = [];
  while (current <= end) {
    dates.push(formatUtcCalendarDate(current));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return dates;
}

function listCalendarMonths(range: ReportRange): string[] {
  const current = parseUtcCalendarDate(range.from);
  current.setUTCDate(1);
  const end = parseUtcCalendarDate(range.to);
  end.setUTCDate(1);
  const dates: string[] = [];
  while (current <= end) {
    dates.push(formatUtcCalendarDate(current));
    current.setUTCMonth(current.getUTCMonth() + 1);
  }
  return dates;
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

export function getPreviousCustomRange(range: ReportRange): ReportRange {
  const days = reportRangeDays(range);
  const to = parseUtcCalendarDate(range.from);
  to.setUTCDate(to.getUTCDate() - 1);
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - (days - 1));
  return { from: formatUtcCalendarDate(from), to: formatUtcCalendarDate(to) };
}

export function buildReportTrends(
  granularity: ReportTrendGranularity,
  range: ReportRange,
  timeline: ReportTimelineRow[],
  timeZone: string,
): ReportTrendPoint[] {
  const dates = granularity === "month" ? listCalendarMonths(range) : listCalendarDates(range);
  const keyLength = granularity === "month" ? 7 : 10;
  const buckets = new Map<string, { sessions: number; events: number }>();
  for (const row of timeline) {
    const bucketKey = calendarDateIn(timeZone, row.completedAt).slice(0, keyLength);
    const bucket = buckets.get(bucketKey) ?? { sessions: 0, events: 0 };
    bucket.sessions += 1;
    bucket.events += row.events;
    buckets.set(bucketKey, bucket);
  }
  return dates.map((date) => {
    const bucket = buckets.get(date.slice(0, keyLength));
    return { date, sessions: bucket?.sessions ?? 0, events: bucket?.events ?? 0 };
  });
}

/** Six four-hour slots of the day in the report's zone, counted by Session completion time. */
export function buildReportTimeSlots(timeline: ReportTimelineRow[], timeZone: string): ReportTimeSlot[] {
  const slots: ReportTimeSlot[] = Array.from({ length: 6 }, (_, index) => ({
    startHour: index * 4,
    sessions: 0,
    events: 0,
  }));
  for (const row of timeline) {
    const slot = slots[Math.floor(hourIn(timeZone, row.completedAt) / 4)];
    if (slot) {
      slot.sessions += 1;
      slot.events += row.events;
    }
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

export function verificationStatusLabel(status: VerificationSummary["status"]): string {
  return VERIFICATION_LABELS[status];
}
