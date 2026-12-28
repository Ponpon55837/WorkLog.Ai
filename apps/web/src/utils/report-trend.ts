import type { TimelineDayTotal, WorkReport, WorkSessionRecord } from "@work-intelligence/core";
import { partiallyVerifiedStatus, sessionVerificationVisual, verificationStatus } from "./status";

export interface TrendPeriod {
  from: string;
  to: string;
}

export interface TrendCounts {
  passed: number;
  partial: number;
  failed: number;
  none: number;
}

export interface TrendBar extends TrendPeriod {
  /** Null when a request covering the period failed: unread is not zero. */
  counts: TrendCounts | null;
}

const TREND_PERIODS = 8;
/** The longest range one timeline request takes. */
const TIMELINE_DAYS = 366;
const DAY = 86_400_000;
const calendarMonths = { month: 1, quarter: 3, year: 12 } as const;

// Calendar dates, so UTC arithmetic: a local one would shift them across a clock change.
function timeOf(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function dateOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function periodBefore(kind: WorkReport["period"], range: TrendPeriod, steps: number): TrendPeriod {
  const from = timeOf(range.from);
  if (kind === "month" || kind === "quarter" || kind === "year") {
    const months = calendarMonths[kind];
    const start = new Date(from);
    const year = start.getUTCFullYear();
    const month = start.getUTCMonth() - steps * months;
    return { from: dateOf(Date.UTC(year, month, 1)), to: dateOf(Date.UTC(year, month + months, 0)) };
  }
  // Days and weeks, and a custom range: the same number of days, further back.
  const length = timeOf(range.to) - from + DAY;
  return { from: dateOf(from - steps * length), to: dateOf(timeOf(range.to) - steps * length) };
}

/** The eight periods ending with the one on screen, oldest first. */
export function trendPeriods(kind: WorkReport["period"], range: TrendPeriod): TrendPeriod[] {
  return Array.from({ length: TREND_PERIODS }, (_, place) => {
    const steps = TREND_PERIODS - 1 - place;
    return steps === 0 ? { from: range.from, to: range.to } : periodBefore(kind, range, steps);
  });
}

/** The timeline requests that cover the periods; days after today hold nothing and are not asked for. */
export function trendRequests(periods: readonly TrendPeriod[], today: string): TrendPeriod[] {
  const first = periods[0];
  const last = periods.at(-1);
  if (!first || !last) return [];
  const end = Math.min(timeOf(last.to), timeOf(today));
  const requests: TrendPeriod[] = [];
  for (let from = timeOf(first.from); from <= end; from += TIMELINE_DAYS * DAY) {
    requests.push({ from: dateOf(from), to: dateOf(Math.min(from + (TIMELINE_DAYS - 1) * DAY, end)) });
  }
  return requests;
}

/** `answers[i]` holds the days of `requests[i]`, or null when that request failed. */
export function trendBars(
  periods: readonly TrendPeriod[],
  requests: readonly TrendPeriod[],
  answers: readonly (readonly TimelineDayTotal[] | null)[],
): TrendBar[] {
  const days = answers.flatMap((answer) => answer ?? []);
  const unread = requests.filter((_, index) => !answers[index]);
  return periods.map(({ from, to }) => {
    if (unread.some((request) => request.from <= to && from <= request.to)) return { from, to, counts: null };
    const counts: TrendCounts = { passed: 0, partial: 0, failed: 0, none: 0 };
    for (const day of days) {
      if (day.date < from || day.date > to) continue;
      // `passed` also counts the partly verified; `failed` does not.
      counts.passed += day.passed - day.partial;
      counts.partial += day.partial;
      counts.failed += day.failed;
      // Work still in progress is not finished, so it is in no column, as in the report's own days.
      counts.none += day.sessions - day.passed - day.failed - (day.inProgress ?? 0);
    }
    return { from, to, counts };
  });
}

/** The calendar day of an instant in `timeZone`. */
function dayIn(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(instant),
  );
}

/** The same stacks from Sessions already at hand, each counted on the day it completed. */
export function sessionBars(
  periods: readonly TrendPeriod[],
  sessions: readonly WorkSessionRecord[],
  timeZone: string,
): TrendBar[] {
  const kinds = new Map<string, keyof TrendCounts>([
    [verificationStatus.passed.label, "passed"],
    [partiallyVerifiedStatus.label, "partial"],
    [verificationStatus.failed.label, "failed"],
  ]);
  const dated = sessions.map((session) => ({
    date: dayIn(session.completedAt, timeZone),
    kind: kinds.get(sessionVerificationVisual(session).label) ?? "none",
  }));
  return periods.map(({ from, to }) => {
    const counts: TrendCounts = { passed: 0, partial: 0, failed: 0, none: 0 };
    for (const { date, kind } of dated) if (date >= from && date <= to) counts[kind] += 1;
    return { from, to, counts };
  });
}
