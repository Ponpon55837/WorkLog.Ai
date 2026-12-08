import type { CalendarRange, DayBoundaries } from "@work-intelligence/core";
import { assertKeyValue } from "./cursor-codec.js";

/**
 * `[[date, start, end], ...]` for `json_each`, one entry per day of the range: a per-day count is a range read between
 * two neighbouring day starts, so a list and its totals use the same boundaries.
 */
export function dayBucketsJson({ days, end }: DayBoundaries): string {
  return JSON.stringify(days.map((day, index) => [day.date, day.start, days[index + 1]?.start ?? end]));
}

/**
 * The condition that `column` lies in the day bucket `day`, a `json_each` row of `dayBucketsJson`: the read end of that
 * format. Buckets made from a range cover it exactly, so the range's own bounds on `column` are implied and a reader
 * writes only these (two conditions on one side of an indexed column would let SQLite bound the index by the wider one).
 */
export function dayBucketSql(column: string, day: string): string {
  return `${column} >= ${day}.value ->> 1 AND ${column} < ${day}.value ->> 2`;
}

/**
 * SQL clauses bounding `column` to `[from, before)` (either end may be open), with their parameters: the one way a reader
 * turns instants into a comparison.
 */
export function instantClauses(
  column: string,
  bounds: { from?: string; before?: string },
): { clauses: string[]; parameters: string[] } {
  const clauses: string[] = [];
  const parameters: string[] = [];
  if (bounds.from !== undefined) {
    clauses.push(`${column} >= ?`);
    parameters.push(bounds.from);
  }
  if (bounds.before !== undefined) {
    clauses.push(`${column} < ?`);
    parameters.push(bounds.before);
  }
  return { clauses, parameters };
}

/**
 * The instants that lie in every one of `bounds`: the latest start and the earliest end. Two bounds on one side of one
 * column would leave SQLite to bound its index by one and test the other on every row it passes. Each value must be a
 * canonical instant (`assertKeyValue`): ASCII text, whose string order is SQLite's order.
 */
export function intersectInstants(...bounds: ReadonlyArray<{ from?: string; before?: string }>): {
  from?: string;
  before?: string;
} {
  let from: string | undefined;
  let before: string | undefined;
  for (const bound of bounds) {
    for (const end of [bound.from, bound.before]) if (end !== undefined) assertKeyValue(end, "timestamp");
    if (bound.from !== undefined && (from === undefined || bound.from > from)) from = bound.from;
    if (bound.before !== undefined && (before === undefined || bound.before < before)) before = bound.before;
  }
  return { ...(from === undefined ? {} : { from }), ...(before === undefined ? {} : { before }) };
}

/** The clauses of `column` within the days of a range. */
export function rangeClauses(
  column: string,
  range: CalendarRange | undefined,
): { clauses: string[]; parameters: string[] } {
  return instantClauses(column, { from: range?.start, before: range?.end });
}

/** A range as a cursor filter value: the instants it reads, so a cursor continues only the range it was made for. */
export function rangeFilterValue(range: CalendarRange | undefined): string | undefined {
  return range === undefined ? undefined : `${range.start ?? ""}/${range.end ?? ""}`;
}
