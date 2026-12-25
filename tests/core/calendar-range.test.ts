import { describe, expect, it } from "vitest";
import {
  CALENDAR_RANGE_RULES,
  calendarRangeDays,
  dayBoundaries,
  isCalendarRangeIssue,
  readingZone,
  resolveCalendarRange,
  type CalendarRange,
  type CalendarRangeIssue,
  type ClosedCalendarRange,
} from "../../packages/core/src/index.js";

const NOON_2026_06_15 = Date.parse("2026-06-15T12:00:00.000Z");

function closed(value: ClosedCalendarRange | CalendarRangeIssue): ClosedCalendarRange {
  if (isCalendarRangeIssue(value)) throw new Error(value.reason);
  return value;
}

function issueOf(value: CalendarRange | CalendarRangeIssue): Pick<CalendarRangeIssue, "issue" | "field"> | undefined {
  return isCalendarRangeIssue(value) ? { issue: value.issue, field: value.field } : undefined;
}

describe("resolveCalendarRange", () => {
  it("refuses a date that does not exist, without throwing", () => {
    for (const rule of Object.values(CALENDAR_RANGE_RULES)) {
      expect(issueOf(resolveCalendarRange({ from: "2026-02-30", to: "2026-03-01" }, "UTC", rule))).toEqual({
        issue: "not_a_date",
        field: "from",
      });
      expect(issueOf(resolveCalendarRange({ from: "2026-02-01", to: "2026-13-01" }, "UTC", rule))).toEqual({
        issue: "not_a_date",
        field: "to",
      });
    }
    expect(issueOf(resolveCalendarRange({ to: "9999-12-31" }, "UTC", CALENDAR_RANGE_RULES.open))).toBeUndefined();
  });

  it("accepts 29 February in a leap year only", () => {
    expect(
      resolveCalendarRange({ from: "2028-02-29", to: "2028-02-29" }, "UTC", CALENDAR_RANGE_RULES.open),
    ).toMatchObject({ start: "2028-02-29T00:00:00.000Z", end: "2028-03-01T00:00:00.000Z" });
    expect(issueOf(resolveCalendarRange({ from: "2026-02-29" }, "UTC", CALENDAR_RANGE_RULES.open))).toEqual({
      issue: "not_a_date",
      field: "from",
    });
  });

  it("fills the timeline's defaults before checking order and length", () => {
    const range = closed(resolveCalendarRange({}, "UTC", CALENDAR_RANGE_RULES.timeline, NOON_2026_06_15));
    expect([range.from, range.to]).toEqual(["2026-05-17", "2026-06-15"]);
    // Only a future start: the end is today, so the range runs backwards.
    expect(
      issueOf(resolveCalendarRange({ from: "2099-01-01" }, "UTC", CALENDAR_RANGE_RULES.timeline, NOON_2026_06_15)),
    ).toEqual({ issue: "inverted", field: "to" });
    // Only an old start: the filled range is 36 years long.
    expect(
      issueOf(resolveCalendarRange({ from: "1990-01-01" }, "UTC", CALENDAR_RANGE_RULES.timeline, NOON_2026_06_15)),
    ).toEqual({ issue: "too_long", field: "from" });
    expect(
      resolveCalendarRange({ from: "2025-06-15" }, "UTC", CALENDAR_RANGE_RULES.timeline, NOON_2026_06_15),
    ).toMatchObject({ from: "2025-06-15", to: "2026-06-15" });
  });

  it("fills today in the reading zone", () => {
    // 2026-06-15T20:00Z is already 16 June in Taipei.
    const late = Date.parse("2026-06-15T20:00:00.000Z");
    expect(closed(resolveCalendarRange({}, "Asia/Taipei", CALENDAR_RANGE_RULES.timeline, late)).to).toBe("2026-06-16");
    expect(closed(resolveCalendarRange({}, "UTC", CALENDAR_RANGE_RULES.timeline, late)).to).toBe("2026-06-15");
  });

  it("applies no default without a clock: a continued page sends its range back", () => {
    expect(issueOf(resolveCalendarRange({}, "UTC", CALENDAR_RANGE_RULES.timeline))).toEqual({
      issue: "missing",
      field: "from",
    });
    expect(issueOf(resolveCalendarRange({ from: "2026-06-01" }, "UTC", CALENDAR_RANGE_RULES.activity))).toEqual({
      issue: "missing",
      field: "to",
    });
    expect(
      closed(resolveCalendarRange({ from: "2026-06-01", to: "2026-06-30" }, "UTC", CALENDAR_RANGE_RULES.timeline)),
    ).toMatchObject({ from: "2026-06-01", to: "2026-06-30" });
  });

  it("caps each closed rule at its length and leaves an open range uncapped", () => {
    const year = { from: "2025-01-01", to: "2026-01-02" }; // 367 days
    expect(issueOf(resolveCalendarRange(year, "UTC", CALENDAR_RANGE_RULES.timeline))).toEqual({
      issue: "too_long",
      field: "from",
    });
    expect(issueOf(resolveCalendarRange(year, "UTC", CALENDAR_RANGE_RULES.activity))).toBeUndefined();
    expect(issueOf(resolveCalendarRange({ from: "1990-01-01" }, "UTC", CALENDAR_RANGE_RULES.open))).toBeUndefined();
    expect(
      issueOf(resolveCalendarRange({ from: "2026-02-02", to: "2026-02-01" }, "UTC", CALENDAR_RANGE_RULES.open)),
    ).toEqual({ issue: "inverted", field: "to" });
  });

  it("bounds a range by the days of its zone", () => {
    const dates = { from: "2026-01-02", to: "2026-01-02" };
    expect(resolveCalendarRange(dates, "Asia/Taipei", CALENDAR_RANGE_RULES.open)).toMatchObject({
      timeZone: "Asia/Taipei",
      start: "2026-01-01T16:00:00.000Z",
      end: "2026-01-02T16:00:00.000Z",
    });
    expect(resolveCalendarRange(dates, "UTC", CALENDAR_RANGE_RULES.open)).toMatchObject({
      start: "2026-01-02T00:00:00.000Z",
      end: "2026-01-03T00:00:00.000Z",
    });
    expect(resolveCalendarRange({ to: "2026-01-02" }, "asia/taipei", CALENDAR_RANGE_RULES.open)).toEqual({
      timeZone: "Asia/Taipei",
      to: "2026-01-02",
      end: "2026-01-02T16:00:00.000Z",
    });
  });

  it("reads every year as written, from 0001-01-01 to 9999-12-31", () => {
    // Date.UTC reads years 0 to 99 as 1900 to 1999, and Intl names the days before AD 1 in the BC era.
    expect(resolveCalendarRange({ from: "0050-06-15", to: "0050-06-15" }, "UTC", CALENDAR_RANGE_RULES.open)).toEqual({
      timeZone: "UTC",
      from: "0050-06-15",
      start: "0050-06-15T00:00:00.000Z",
      to: "0050-06-15",
      end: "0050-06-16T00:00:00.000Z",
    });
    expect(resolveCalendarRange({ from: "0001-01-01" }, "UTC", CALENDAR_RANGE_RULES.open)).toMatchObject({
      start: "0001-01-01T00:00:00.000Z",
    });
    // Taipei kept local mean time (+08:06) until 1896, so its first day starts before AD 1 in UTC.
    expect(resolveCalendarRange({ from: "0001-01-01" }, "Asia/Taipei", CALENDAR_RANGE_RULES.open)).toMatchObject({
      start: "0000-12-31T15:54:00.000Z",
    });
    // No instant follows the last date: an open range ending there has no upper bound; a closed one needs its end.
    expect(resolveCalendarRange({ from: "9999-12-01", to: "9999-12-31" }, "UTC", CALENDAR_RANGE_RULES.open)).toEqual({
      timeZone: "UTC",
      from: "9999-12-01",
      start: "9999-12-01T00:00:00.000Z",
      to: "9999-12-31",
    });
    expect(
      issueOf(resolveCalendarRange({ from: "9999-12-01", to: "9999-12-31" }, "UTC", CALENDAR_RANGE_RULES.report)),
    ).toEqual({ issue: "not_a_date", field: "to" });
  });

  it("refuses the first day of year 0000 where it starts before the first timestamp", () => {
    const open = CALENDAR_RANGE_RULES.open;
    expect(issueOf(resolveCalendarRange({ from: "0000-01-01" }, "Asia/Taipei", open))).toEqual({
      issue: "not_a_date",
      field: "from",
    });
    expect(resolveCalendarRange({ from: "0000-01-01" }, "UTC", open)).toMatchObject({
      start: "0000-01-01T00:00:00.000Z",
    });
    expect(dayBoundaries("Asia/Taipei", "0000-01-01", "0000-01-02")).toBeUndefined();
    expect(dayBoundaries("Asia/Taipei", "0000-01-02", "0000-01-02")?.days).toHaveLength(1);
  });

  it("gives daylight saving days their real length, and the buckets end where the range ends", () => {
    const hours = (from: string, to: string) => {
      const range = closed(resolveCalendarRange({ from, to }, "America/New_York", CALENDAR_RANGE_RULES.activity));
      const days = calendarRangeDays(range);
      expect(days.days[0]!.start).toBe(range.start);
      expect(days.end).toBe(range.end);
      return (Date.parse(range.end) - Date.parse(range.start)) / 3_600_000;
    };
    expect(hours("2026-03-08", "2026-03-08")).toBe(23);
    expect(hours("2026-11-01", "2026-11-01")).toBe(25);
    expect(hours("2026-03-07", "2026-03-09")).toBe(71);
  });

  it("reads in the caller's zone, else the machine's", () => {
    expect(readingZone("asia/taipei")).toBe("Asia/Taipei");
    expect(readingZone(undefined)).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  });
});
