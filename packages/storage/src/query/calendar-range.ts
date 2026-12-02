import {
  addCalendarDays,
  canonicalTimeZone,
  dayBoundaries,
  dayStartIn,
  type DayBoundaries,
} from "@work-intelligence/core";
import { localTimeZone } from "@work-intelligence/shared";

/**
 * Calendar dates of a read are days of one IANA zone: the caller's when it sends one (the Web sends the browser's),
 * otherwise the zone of the machine running Work Intelligence. Every bound and every per-day bucket of the read comes
 * from the same zone, so a list and its counts agree.
 */
export function readingZone(timeZone: string | undefined): string {
  return canonicalTimeZone(timeZone ?? localTimeZone());
}

/** The days of an inclusive range of calendar dates; the input schemas refuse a range that is not one. */
export function rangeBoundaries(zone: string, from: string, to: string): DayBoundaries {
  const boundaries = dayBoundaries(zone, from, to);
  if (!boundaries) throw new RangeError(`Not a range of calendar dates: ${from} to ${to}.`);
  return boundaries;
}

/** The first instant of `date` in the zone; a string that is not a calendar date is compared as it is. */
export function dayStartBound(zone: string, date: string): string {
  return dayStartIn(zone, date) ?? date;
}

/** The first instant after `date` in the zone; a string that is not a calendar date keeps its prefix semantics. */
export function dayEndBound(zone: string, date: string): string {
  const next = addCalendarDays(date, 1);
  return next ? dayStartIn(zone, next)! : `${date}￿`;
}

/**
 * `[[date, start, end], ...]` for `json_each`, one entry per day of the range: a per-day count is a range read between
 * two neighbouring day starts.
 */
export function dayBucketsJson(boundaries: DayBoundaries): string {
  return JSON.stringify(
    boundaries.days.map((day, index) => [day.date, day.start, boundaries.days[index + 1]?.start ?? boundaries.end]),
  );
}
