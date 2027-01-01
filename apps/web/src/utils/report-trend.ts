import type { TimelineDayTotal, ReportPage } from "@work-intelligence/core";

export interface TrendPeriod {
  from: string;
  to: string;
}

export interface TrendCounts {
  passed: number;
  partial: number;
  failed: number;
  none: number;
  /** Results nobody can read, which are none of the others. */
  unreadable: number;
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

export function trendTotal(counts: TrendCounts | null): number {
  return counts ? Object.values(counts).reduce((sum: number, count: number) => sum + count, 0) : 0;
}

// Calendar dates, so UTC arithmetic: a local one would shift them across a clock change.
function timeOf(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function dateOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function periodBefore(kind: ReportPage["period"], range: TrendPeriod, steps: number): TrendPeriod {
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
export function trendPeriods(kind: ReportPage["period"], range: TrendPeriod): TrendPeriod[] {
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
    const counts: TrendCounts = { passed: 0, partial: 0, failed: 0, none: 0, unreadable: 0 };
    for (const day of days) {
      if (day.date < from || day.date > to) continue;
      // `passed` also counts the partly verified; `failed` does not.
      counts.passed += day.passed - day.partial;
      counts.partial += day.partial;
      counts.failed += day.failed;
      // Work still in progress is not finished, so it is in no column, as in the report's own days.
      const unreadable = day.unreadable ?? 0;
      counts.none += day.sessions - day.passed - day.failed - unreadable - (day.inProgress ?? 0);
      counts.unreadable += unreadable;
    }
    return { from, to, counts };
  });
}
