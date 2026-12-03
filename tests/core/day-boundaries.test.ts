import { describe, expect, it } from "vitest";
import {
  addCalendarDays,
  calendarDateIn,
  canonicalTimeZone,
  dayBoundaries,
  dayStartIn,
  hourIn,
  isTimeZone,
} from "../../packages/core/src/day-boundaries.js";

describe("day boundaries of a time zone", () => {
  it("accepts IANA zone names only", () => {
    expect(isTimeZone("Asia/Taipei")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("America/Argentina/Buenos_Aires")).toBe(true);
    expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isTimeZone("+08:00")).toBe(false);
    expect(isTimeZone("")).toBe(false);
    expect(canonicalTimeZone("asia/taipei")).toBe("Asia/Taipei");
    expect(() => canonicalTimeZone("Mars/Olympus_Mons")).toThrow(RangeError);
  });

  it("starts a day at local midnight, so the same date is a different instant in each zone", () => {
    expect(dayStartIn("Asia/Taipei", "2026-01-02")).toBe("2026-01-01T16:00:00.000Z");
    expect(dayStartIn("UTC", "2026-01-02")).toBe("2026-01-02T00:00:00.000Z");
    expect(dayStartIn("America/Los_Angeles", "2026-01-02")).toBe("2026-01-02T08:00:00.000Z");
    expect(calendarDateIn("Asia/Taipei", "2026-01-01T16:00:00.000Z")).toBe("2026-01-02");
    expect(calendarDateIn("UTC", Date.parse("2026-01-01T16:00:00.000Z"))).toBe("2026-01-01");
    expect(calendarDateIn("UTC", new Date("2026-01-01T23:59:59.999Z"))).toBe("2026-01-01");
    // Years as written: 0050 is not 1950, 1 BC is year 0000 and earlier years carry their sign, so dates still sort.
    expect(calendarDateIn("UTC", "0050-06-15T12:00:00.000Z")).toBe("0050-06-15");
    expect(calendarDateIn("UTC", "0000-12-31T12:00:00.000Z")).toBe("0000-12-31");
    expect(calendarDateIn("UTC", "-000100-06-15T12:00:00.000Z")).toBe("-0100-06-15");
    expect(hourIn("Asia/Taipei", "2026-01-01T16:30:00.000Z")).toBe(0);
    expect(hourIn("UTC", "2026-01-01T16:30:00.000Z")).toBe(16);
  });

  it("follows daylight saving changes: 23- and 25-hour days, and a change that skips midnight", () => {
    const spring = dayBoundaries("America/New_York", "2026-03-07", "2026-03-09")!;
    expect(spring.days.map((day) => day.start)).toEqual([
      "2026-03-07T05:00:00.000Z",
      "2026-03-08T05:00:00.000Z",
      "2026-03-09T04:00:00.000Z",
    ]);
    expect(Date.parse(spring.days[2]!.start) - Date.parse(spring.days[1]!.start)).toBe(23 * 3_600_000);
    const autumn = dayBoundaries("America/New_York", "2026-11-01", "2026-11-01")!;
    expect(Date.parse(autumn.end) - Date.parse(autumn.days[0]!.start)).toBe(25 * 3_600_000);
    // Chile moves 24:00 to 01:00, so 2026-09-06 has no midnight and starts at 01:00 (-03).
    expect(dayStartIn("America/Santiago", "2026-09-06")).toBe("2026-09-06T04:00:00.000Z");
    expect(dayStartIn("America/Santiago", "2026-09-05")).toBe("2026-09-05T04:00:00.000Z");
  });

  it("lists every day of a range with its exclusive end, in the canonical zone name", () => {
    expect(dayBoundaries("asia/taipei", "2025-12-31", "2026-01-01")).toEqual({
      timeZone: "Asia/Taipei",
      days: [
        { date: "2025-12-31", start: "2025-12-30T16:00:00.000Z" },
        { date: "2026-01-01", start: "2025-12-31T16:00:00.000Z" },
      ],
      end: "2026-01-01T16:00:00.000Z",
    });
    expect(dayBoundaries("UTC", "2026-01-02", "2026-01-01")).toBeUndefined();
    expect(dayBoundaries("UTC", "2026-02-30", "2026-03-01")).toBeUndefined();
    expect(dayBoundaries("UTC", "2026-01-01", "soon")).toBeUndefined();
    expect(dayStartIn("UTC", "not-a-date")).toBeUndefined();
    expect(addCalendarDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addCalendarDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addCalendarDays("2026-13-01", 1)).toBeUndefined();
    expect(addCalendarDays("9999-12-31", 1)).toBeUndefined();
    expect(dayBoundaries("UTC", "9999-12-30", "9999-12-31")).toBeUndefined();
  });
});
