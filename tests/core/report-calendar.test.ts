import { describe, expect, it } from "vitest";
import {
  previousReportRange,
  reportCalendarInstants,
  reportCalendarIssue,
  reportCalendarParts,
  serializeReportCalendar,
  storedCalendarRange,
} from "../../packages/core/src/index.js";

const at = (iso: string) => Date.parse(iso);

describe("the stored report calendar", () => {
  it("names the period before a range for every period", () => {
    expect(previousReportRange("day", { from: "2026-03-01", to: "2026-03-01" })).toEqual({
      from: "2026-02-28",
      to: "2026-02-28",
    });
    expect(previousReportRange("week", { from: "2026-01-05", to: "2026-01-11" })).toEqual({
      from: "2025-12-29",
      to: "2026-01-04",
    });
    expect(previousReportRange("month", { from: "2026-01-01", to: "2026-01-31" })).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
    expect(previousReportRange("quarter", { from: "2026-04-01", to: "2026-06-30" })).toEqual({
      from: "2026-01-01",
      to: "2026-03-31",
    });
    expect(previousReportRange("year", { from: "2026-01-01", to: "2026-12-31" })).toEqual({
      from: "2025-01-01",
      to: "2025-12-31",
    });
    expect(previousReportRange("custom", { from: "2026-03-10", to: "2026-03-12" })).toEqual({
      from: "2026-03-07",
      to: "2026-03-09",
    });
  });

  it("lists the previous start, each day start, a day report's slots and the end, from zone rules", () => {
    const taipei = reportCalendarInstants("Asia/Taipei", "day", { from: "2026-01-02", to: "2026-01-02" })!;
    expect(taipei).toEqual(
      [
        "2025-12-31T16:00:00.000Z",
        "2026-01-01T16:00:00.000Z",
        "2026-01-01T20:00:00.000Z",
        "2026-01-02T00:00:00.000Z",
        "2026-01-02T04:00:00.000Z",
        "2026-01-02T08:00:00.000Z",
        "2026-01-02T12:00:00.000Z",
        "2026-01-02T16:00:00.000Z",
      ].map(at),
    );
    // Two names of one zone give one calendar; a zone whose rules differ on these dates gives another.
    const range = { from: "2026-03-01", to: "2026-03-31" };
    expect(reportCalendarInstants("Asia/Calcutta", "month", range)!).toEqual(
      reportCalendarInstants("Asia/Kolkata", "month", range)!,
    );
    expect(reportCalendarInstants("America/Denver", "month", range)!).not.toEqual(
      reportCalendarInstants("America/Phoenix", "month", range)!,
    );
    expect(reportCalendarInstants("UTC", "week", { from: "2026-01-05", to: "2026-01-11" })!).toHaveLength(9);
    // The previous period would start before the first timestamp there is.
    const second = { from: "0000-01-02", to: "0000-01-02" };
    expect(reportCalendarInstants("Asia/Taipei", "day", second)).toBeUndefined();
    expect(reportCalendarInstants("UTC", "day", second)).toHaveLength(8);
  });

  it("starts a slot at the first second its hour is reached, and at the next day when it never is", () => {
    // Santiago skipped 00:00 to 01:00 on 2026-09-06: the day starts at 01:00 local, the slots stay on their hours.
    const santiago = reportCalendarInstants("America/Santiago", "day", { from: "2026-09-06", to: "2026-09-06" })!;
    expect(santiago[1]).toBe(at("2026-09-06T04:00:00.000Z"));
    expect(santiago[2]).toBe(at("2026-09-06T07:00:00.000Z"));
    // Samoa skipped all of 2011-12-30: that day has no hour, so every slot is the next day's start.
    const samoa = reportCalendarInstants("Pacific/Apia", "day", { from: "2011-12-30", to: "2011-12-30" })!;
    expect(samoa.slice(2, 7)).toEqual(Array(5).fill(samoa[7]));
  });

  it("checks a stored text against its period and dates without zone rules", () => {
    const range = { from: "2026-01-02", to: "2026-01-02" };
    const instants = reportCalendarInstants("Asia/Taipei", "day", range)!;
    const text = serializeReportCalendar(instants);
    expect(reportCalendarIssue(text, "day", range)).toBeUndefined();
    expect(reportCalendarIssue("{", "day", range)).toBe("is not JSON");
    const week = { from: "2026-01-05", to: "2026-01-11" };
    expect(
      reportCalendarIssue(serializeReportCalendar(reportCalendarInstants("UTC", "week", week)!), "week", week),
    ).toBeUndefined();
    expect(reportCalendarIssue(text, "week", week)).toBe("must be a list of 9 instants");
    expect(reportCalendarIssue(text, "day", { from: "2026-02-30", to: "2026-03-01" })).toBe("has no valid range");
    expect(reportCalendarIssue(text, "day", { from: "2026-01-02", to: "bad" })).toBe("has no valid range");
    expect(reportCalendarIssue(text, "day", { from: "2026-01-03", to: "2026-01-02" })).toBe("has no valid range");
    expect(reportCalendarIssue("{}", "day", range)).toBe("must be a list of 8 instants");
    expect(reportCalendarIssue(serializeReportCalendar(instants.slice(1)), "day", range)).toBe(
      "must be a list of 8 instants",
    );
    expect(reportCalendarIssue(JSON.stringify([...instants.slice(0, 7), 1.5]), "day", range)).toBe(
      "must hold integers only",
    );
    expect(reportCalendarIssue(serializeReportCalendar([...instants].reverse()), "day", range)).toBe(
      "must not decrease",
    );
    const shifted = instants.map((instant) => instant + 2 * 86_400_000);
    expect(reportCalendarIssue(serializeReportCalendar(shifted), "day", range)).toBe(
      "has a day start more than 24 hours from its date",
    );
  });

  it("reads a stored calendar back into its parts", () => {
    const day = { from: "2026-01-02", to: "2026-01-02" };
    const instants = reportCalendarInstants("UTC", "day", day)!;
    expect(reportCalendarParts(instants, "day", day)).toEqual({
      previous: { from: "2026-01-01", to: "2026-01-01" },
      previousStart: at("2026-01-01T00:00:00.000Z"),
      days: [{ date: "2026-01-02", start: at("2026-01-02T00:00:00.000Z") }],
      slotStarts: [0, 4, 8, 12, 16, 20].map((hour) => at("2026-01-02T00:00:00.000Z") + hour * 3_600_000),
      end: at("2026-01-03T00:00:00.000Z"),
    });
    const week = { from: "2026-01-05", to: "2026-01-11" };
    const parts = reportCalendarParts(reportCalendarInstants("UTC", "week", week)!, "week", week);
    expect(parts.days).toHaveLength(7);
    expect(parts.slotStarts).toEqual([]);
    expect(storedCalendarRange("UTC", week, parts.days[0]!.start, parts.end)).toEqual({
      timeZone: "UTC",
      from: "2026-01-05",
      to: "2026-01-11",
      start: "2026-01-05T00:00:00.000Z",
      end: "2026-01-12T00:00:00.000Z",
    });
  });
});
