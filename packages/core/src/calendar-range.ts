import {
  addCalendarDays,
  calendarDateIn,
  calendarDaySpan,
  canonicalTimeZone,
  dayBoundaries,
  dayStartIn,
  isCalendarDate,
  localTimeZone,
  type DayBoundaries,
} from "./day-boundaries.js";

/**
 * One place turns the calendar dates of a read into the instants it reads. A range is days of one IANA zone, both ends
 * inclusive; it is read as the instants from the start of its first day to the start of the day after its last, in the
 * same zone. `resolveCalendarRange` is the only maker of a `CalendarRange`, and every storage reader with a date range
 * takes one, so a reader never receives an unchecked date.
 */

/** The longest custom report period; it also holds the longest named one (a leap year). */
export const MAX_CUSTOM_REPORT_DAYS = 366;

/** Why a range was refused: an end that is not a real date, an end before the start, a range past its rule's length. */
export type CalendarRangeIssueKind = "not_a_date" | "missing" | "inverted" | "too_long";

export interface CalendarRangeIssue {
  readonly outcome: "invalid_range";
  readonly issue: CalendarRangeIssueKind;
  /** The input that is refused: an end of the range, or the date a named report period is around. */
  readonly field: "from" | "to" | "date";
  readonly reason: string;
}

/**
 * What a read allows. A closed rule reads both ends: they are filled from `defaultDays` ending today when the request
 * has none, refused as missing when it has no default (or when it continues a page, which has no clock), and the
 * filled range is at most `maxDays` long. An open rule reads the ends it is given and no more.
 */
export type CalendarRangeRule =
  | { readonly ends: "closed"; readonly maxDays: number; readonly defaultDays?: number }
  | { readonly ends: "open"; readonly maxDays?: number };

/** The rule of each read, beside it here so the schema and the store apply the same one. */
export const CALENDAR_RANGE_RULES = {
  /** A timeline covers at most one year, so one response stays drawable; 30 days ending today by default. */
  timeline: { ends: "closed", defaultDays: 30, maxDays: 366 },
  /** The activity heatmap asks for both ends; 400 days holds its year plus the partial weeks at both sides. */
  activity: { ends: "closed", maxDays: 400 },
  /** A report period: a custom one is at most `MAX_CUSTOM_REPORT_DAYS`, which also holds the longest named period. */
  report: { ends: "closed", maxDays: MAX_CUSTOM_REPORT_DAYS },
  /** Filters that narrow a list, a search or a count: either end may be left out and nothing caps the length. */
  open: { ends: "open" },
} as const satisfies Record<string, CalendarRangeRule>;

declare const CALENDAR_RANGE: unique symbol;

/** A checked range of calendar dates in one zone, with the instants that bound it. */
export interface CalendarRange {
  readonly [CALENDAR_RANGE]: true;
  readonly timeZone: string;
  readonly from?: string;
  readonly to?: string;
  /** The first instant of `from`. */
  readonly start?: string;
  /** The first instant after `to`. */
  readonly end?: string;
}

/** A range with both ends: what a closed rule resolves to. */
export interface ClosedCalendarRange extends CalendarRange {
  readonly from: string;
  readonly to: string;
  readonly start: string;
  readonly end: string;
}

/** What a rule resolves to: a closed rule always yields both ends. */
export type RangeOf<Rule extends CalendarRangeRule> = Rule extends { ends: "closed" }
  ? ClosedCalendarRange
  : CalendarRange;

export interface CalendarRangeInput {
  readonly from?: string;
  readonly to?: string;
}

/** A refusal of a range input. */
export function calendarRangeIssue(
  issue: CalendarRangeIssueKind,
  field: CalendarRangeIssue["field"],
  reason: string,
): CalendarRangeIssue {
  return { outcome: "invalid_range", issue, field, reason };
}

/**
 * The calendar range a read covers, or why it is refused. In order: each given end must be a real date; a closed rule
 * fills the missing ends from its default, using `now` (left out when a page continues, so a cursor reads the range its
 * first page resolved and is never moved by the clock); the filled range must be in order and within the rule's length;
 * then both ends become instants of `zone`. Never throws. O(1): two day starts, each a few `Intl` calls.
 */
export function resolveCalendarRange<Rule extends CalendarRangeRule>(
  input: CalendarRangeInput,
  zone: string,
  rule: Rule,
  now?: number,
): RangeOf<Rule> | CalendarRangeIssue {
  for (const field of ["from", "to"] as const) {
    const value = input[field];
    if (value !== undefined && !isCalendarDate(value))
      return calendarRangeIssue("not_a_date", field, `${field} must be a calendar date (YYYY-MM-DD) that exists.`);
  }
  let { from, to } = input;
  if (rule.ends === "closed" && rule.defaultDays !== undefined && now !== undefined) {
    to ??= calendarDateIn(zone, now);
    from ??= addCalendarDays(to, -(rule.defaultDays - 1));
  }
  if (rule.ends === "closed" && (from === undefined || to === undefined)) {
    const field = from === undefined ? "from" : "to";
    return calendarRangeIssue(
      "missing",
      field,
      now === undefined && rule.defaultDays !== undefined
        ? "A continued page reads the range its first page resolved: send that page's from and to with the cursor."
        : `${field} is required.`,
    );
  }
  if (from !== undefined && to !== undefined) {
    const days = calendarDaySpan(from, to);
    if (days < 1) return calendarRangeIssue("inverted", "to", "The end date must be on or after the start date.");
    if (rule.maxDays !== undefined && days > rule.maxDays)
      return calendarRangeIssue("too_long", "from", `This range covers at most ${rule.maxDays} days.`);
  }
  // 9999-12-31 is the last date there is: no instant comes after it, so an open range ending there has no upper bound.
  // A closed range needs its end instant, so it stops a day earlier.
  const after = to === undefined ? undefined : addCalendarDays(to, 1);
  if (to !== undefined && after === undefined && rule.ends === "closed")
    return calendarRangeIssue("not_a_date", "to", "to must be a calendar date before 9999-12-31.");
  const timeZone = canonicalTimeZone(zone);
  // Only the first day of year 0000 can start before the first timestamp there is (east of UTC).
  const start = from === undefined ? undefined : dayStartIn(timeZone, from);
  if (from !== undefined && start === undefined)
    return calendarRangeIssue("not_a_date", "from", "from must be a later calendar date in this time zone.");
  return {
    timeZone,
    ...(from === undefined ? {} : { from, start }),
    ...(to === undefined ? {} : { to }),
    ...(after === undefined ? {} : { end: dayStartIn(timeZone, after)! }),
  } as RangeOf<Rule>;
}

/**
 * A closed range whose instants were resolved once and stored (a report synthesis request's calendar): the dates and
 * their instants as stored, with the zone as a label only. Nothing here reads zone rules.
 */
export function storedCalendarRange(
  timeZone: string,
  dates: { from: string; to: string },
  start: number,
  end: number,
): ClosedCalendarRange {
  return {
    timeZone,
    from: dates.from,
    to: dates.to,
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
  } as ClosedCalendarRange;
}

/** True when `value` is a range refusal rather than what was asked for. */
export function isCalendarRangeIssue<T extends object>(value: T | CalendarRangeIssue): value is CalendarRangeIssue {
  return (value as { outcome?: unknown }).outcome === "invalid_range";
}

/** Every day of a closed range with its start, for per-day buckets: one `dayStartIn` a day, at most `maxDays`. */
export function calendarRangeDays(range: ClosedCalendarRange): DayBoundaries {
  return dayBoundaries(range.timeZone, range.from, range.to)!;
}

/**
 * The zone calendar dates are read in: the caller's when it sends one (the Web sends the browser's), otherwise the zone
 * of the machine running Work Intelligence (Agents read in it).
 */
export function readingZone(timeZone: string | undefined): string {
  return canonicalTimeZone(timeZone ?? localTimeZone());
}
