/**
 * The calendar a report is computed in, as the instants it reads between. A report synthesis request stores it when it is
 * created, so the Agent's context, the Session list and the saved version all read the same days, whatever zone rules
 * the reading process has. The list holds integers in milliseconds, in order: the previous period's start, every day
 * start of the range, for a day report the instants the clock first reaches 04, 08, 12, 16 and 20 on that day, and the
 * range's exclusive end. The previous period ends where the range starts. Nothing in it names a zone, so two zones whose
 * rules give the same instants make the same calendar.
 */
import type { WorkReportPeriod } from "./index.js";
import {
  addCalendarDays,
  calendarDateIn,
  dayStartIn,
  hourIn,
  isCalendarDate,
  utcMilliseconds,
} from "./day-boundaries.js";

/** A report's dates: inclusive calendar dates. */
export interface ReportCalendarRange {
  from: string;
  to: string;
}

/** A calendar, read back into the parts a report uses. Every instant is milliseconds since the epoch. */
export interface ReportCalendarParts {
  /** The previous period's dates; it ends where the range starts. */
  previous: ReportCalendarRange;
  previousStart: number;
  /** Every day of the range with its start, in order. */
  days: Array<{ date: string; start: number }>;
  /** For a day report: the start of each four-hour slot (00, 04, 08, 12, 16, 20); otherwise empty. */
  slotStarts: number[];
  /** The range's exclusive end. */
  end: number;
}

const DAY_MS = 86_400_000;
/** The hours a day report's slots start at, after the day's own start. */
const SLOT_HOURS = [4, 8, 12, 16, 20] as const;

function utcMidnight(date: string): number {
  return utcMilliseconds(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10)));
}

function datesOf(range: ReportCalendarRange): string[] {
  const dates: string[] = [];
  for (let date: string | undefined = range.from; date !== undefined && date <= range.to;) {
    dates.push(date);
    date = addCalendarDays(date, 1);
  }
  return dates;
}

function shiftMonths(date: string, months: number): string {
  const year = Number(date.slice(0, 4));
  const monthIndex = Number(date.slice(5, 7)) - 1 + months;
  const shiftedYear = year + Math.floor(monthIndex / 12);
  const shiftedMonth = ((monthIndex % 12) + 12) % 12;
  return `${String(shiftedYear).padStart(4, "0")}-${String(shiftedMonth + 1).padStart(2, "0")}-01`;
}

/** The period before `range`: the named period before it, or for a custom range the same number of days before it. */
export function previousReportRange(period: WorkReportPeriod, range: ReportCalendarRange): ReportCalendarRange {
  if (period === "day") {
    const day = addCalendarDays(range.from, -1)!;
    return { from: day, to: day };
  }
  if (period === "week") return { from: addCalendarDays(range.from, -7)!, to: addCalendarDays(range.from, -1)! };
  if (period === "custom") {
    const days = (utcMidnight(range.to) - utcMidnight(range.from)) / DAY_MS + 1;
    return { from: addCalendarDays(range.from, -days)!, to: addCalendarDays(range.from, -1)! };
  }
  const months = period === "month" ? 1 : period === "quarter" ? 3 : 12;
  return { from: shiftMonths(range.from, -months), to: addCalendarDays(range.from, -1)! };
}

/**
 * The first second of `date` at which the clock of `zone` reads `hour` or later, found by bisection between the day's
 * start and the next day's start. A day on which the clock never reaches the hour gives the next day's start.
 */
function hourStartIn(zone: string, date: string, hour: number, dayStart: number, dayEnd: number): number {
  const reached = (second: number): boolean => {
    const instant = new Date(second * 1000).toISOString();
    const day = calendarDateIn(zone, instant);
    return day > date || (day === date && hourIn(zone, instant) >= hour);
  };
  let low = Math.ceil(dayStart / 1000);
  let high = Math.floor(dayEnd / 1000);
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (reached(middle)) high = middle;
    else low = middle + 1;
  }
  return low * 1000;
}

/**
 * The calendar of `range` (resolved in `zone`, so its own days all start) in `zone`: one `dayStartIn` per day
 * (pointwise, so a day's start never depends on how it was reached) and one bisection per slot of a day report.
 * Undefined when the previous period does not start at a timestamp: it would begin in or before the first day of
 * year 0000.
 */
export function reportCalendarInstants(
  zone: string,
  period: WorkReportPeriod,
  range: ReportCalendarRange,
): number[] | undefined {
  const previousStart = dayStartIn(zone, previousReportRange(period, range).from);
  if (previousStart === undefined) return undefined;
  const starts = [...datesOf(range), addCalendarDays(range.to, 1)!].map((date) => Date.parse(dayStartIn(zone, date)!));
  const end = starts.pop()!;
  const slots = period === "day" ? SLOT_HOURS.map((hour) => hourStartIn(zone, range.from, hour, starts[0]!, end)) : [];
  return [Date.parse(previousStart), ...starts, ...slots, end];
}

/** The one text a calendar is stored and exported as. */
export function serializeReportCalendar(instants: readonly number[]): string {
  return JSON.stringify(instants);
}

/**
 * Why a stored calendar text cannot be the calendar of (`period`, `range`), or undefined when it can. The list is tied
 * to the dates without zone data: integers, in order, one start per day plus the previous start and the end (and the
 * five slots of a day report), each day start within 24 hours of 00:00 UTC on its date, the offset range every zone
 * stays inside.
 */
export function reportCalendarIssue(
  text: string,
  period: WorkReportPeriod,
  range: ReportCalendarRange,
): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "is not JSON";
  }
  if (!isCalendarDate(range.from) || !isCalendarDate(range.to) || range.to < range.from) return "has no valid range";
  const dates = datesOf(range);
  const expected = dates.length + 2 + (period === "day" ? SLOT_HOURS.length : 0);
  if (!Array.isArray(value) || value.length !== expected) return `must be a list of ${expected} instants`;
  if (!value.every((item) => Number.isSafeInteger(item))) return "must hold integers only";
  const instants = value as number[];
  if (instants.some((item, index) => index > 0 && item < instants[index - 1]!)) return "must not decrease";
  const anchored: Array<[number, string]> = [
    [instants[0]!, previousReportRange(period, range).from],
    ...dates.map((date, index) => [instants[index + 1]!, date] as [number, string]),
    [instants.at(-1)!, addCalendarDays(range.to, 1)!],
  ];
  if (anchored.some(([instant, date]) => Math.abs(instant - utcMidnight(date)) > DAY_MS))
    return "has a day start more than 24 hours from its date";
  return undefined;
}

/** A valid stored calendar read back into its parts; the caller has checked it with `reportCalendarIssue`. */
export function reportCalendarParts(
  instants: readonly number[],
  period: WorkReportPeriod,
  range: ReportCalendarRange,
): ReportCalendarParts {
  const dates = datesOf(range);
  const days = dates.map((date, index) => ({ date, start: instants[index + 1]! }));
  const slots = period === "day" ? instants.slice(2, 2 + SLOT_HOURS.length) : [];
  return {
    previous: previousReportRange(period, range),
    previousStart: instants[0]!,
    days,
    slotStarts: period === "day" ? [days[0]!.start, ...slots] : [],
    end: instants.at(-1)!,
  };
}
