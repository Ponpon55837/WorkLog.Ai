import {
  CALENDAR_RANGE_RULES,
  dayBoundaries,
  dayStartIn,
  isCalendarRangeIssue,
  resolveCalendarRange,
} from "../../packages/core/src/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

/** Timestamps have four-digit years; a day of year 0000 can start before them, and a period can precede them. */
const ZONES = ["Asia/Taipei", "Pacific/Kiritimati", "UTC", "America/New_York", "Etc/GMT+12"];
const EDGES = ["0000-01-01", "0000-01-02", "0000-12-31", "0001-01-01", "9999-12-30", "9999-12-31"];
const TIMESTAMP = /^\d{4}-/;
const NOT_A_DATE = { outcome: "invalid_range", issue: "not_a_date" };

describe("dates whose instants are no timestamp", () => {
  let store: WorkIntelligenceStore;

  beforeEach(() => {
    store = new WorkIntelligenceStore(":memory:");
  });

  afterEach(() => {
    store.close();
  });

  it("every end of a resolved range is a timestamp, whatever the zone", () => {
    for (const zone of ZONES) {
      for (const date of EDGES) {
        for (const rule of [CALENDAR_RANGE_RULES.open, CALENDAR_RANGE_RULES.timeline]) {
          for (const input of [{ from: date, to: date }, { from: date }, { to: date }]) {
            const range = resolveCalendarRange(input, zone, rule);
            if (isCalendarRangeIssue(range)) continue;
            for (const instant of [range.start, range.end]) {
              if (instant !== undefined) expect(instant, `${zone} ${date}`).toMatch(TIMESTAMP);
            }
          }
        }
      }
    }
    expect(dayStartIn("Asia/Taipei", "0000-01-01")).toBeUndefined();
    expect(dayBoundaries("Asia/Taipei", "0000-01-01", "0000-01-02")).toBeUndefined();
    expect(dayStartIn("UTC", "0000-01-01")).toBe("0000-01-01T00:00:00.000Z");
  });

  it("a list and a timeline refuse such a date instead of failing", () => {
    const query = { from: "0000-01-01", to: "0000-01-01", timeZone: "Asia/Taipei" };
    expect(store.getTimeline(query)).toMatchObject({ ...NOT_A_DATE, field: "from" });
    expect(store.listSessionsPage({ from: query.from, timeZone: query.timeZone })).toMatchObject(NOT_A_DATE);
  });

  it("a report refuses a period whose previous period has no timestamps", () => {
    for (const timeZone of ZONES) {
      for (const period of ["day", "week", "month", "quarter", "year"] as const) {
        for (const date of EDGES) {
          const report = store.getReport({ language: "en-US", period, date, timeZone });
          // Every named period at the start of year 0000 compares with one before it; only the day after the first has a
          // previous day, and east of UTC that day starts before the first timestamp.
          // Kiritimati was west of UTC by its mean solar time then.
          const eastOfUtc = timeZone === "Asia/Taipei";
          const refused = date === "0000-01-01" || (date === "0000-01-02" && (period !== "day" || eastOfUtc));
          if (refused) expect(report, `${timeZone} ${period} ${date}`).toMatchObject(NOT_A_DATE);
          else expect(["report", "invalid_range"]).toContain(report.outcome);
        }
      }
      for (const date of EDGES) {
        const custom = { language: "en-US" as const, period: "day" as const, from: date, to: date, timeZone };
        expect(["report", "invalid_range"]).toContain(store.getReport(custom).outcome);
      }
      expect(store.getReport({ language: "en-US", period: "year", date: "0000-06-01", timeZone })).toMatchObject(
        NOT_A_DATE,
      );
    }
  });

  it("a report synthesis request refuses the same dates", () => {
    const request = { language: "en-US" as const, period: "day" as const, date: "0000-01-01", timeZone: "UTC" };
    expect(store.createReportSynthesisRequest(request)).toMatchObject(NOT_A_DATE);
  });
});
