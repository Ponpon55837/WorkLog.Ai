import { describe, expect, it } from "vitest";
import type { WorkSessionRecord } from "../../../packages/core/src/index.js";
import { sessionBars, trendBars, trendPeriods, trendRequests } from "../../../apps/web/src/utils/report-trend";

const day = (date: string, sessions: number, passed: number, partial: number, failed: number) => ({
  date,
  sessions,
  passed,
  partial,
  failed,
});

const week = { from: "2026-12-21", to: "2026-12-27" };

describe("the last eight periods of the trend chapter", () => {
  it("steps back by calendar periods, the one on screen last", () => {
    expect(trendPeriods("week", week)[0]).toEqual({ from: "2026-11-02", to: "2026-11-08" });
    expect(trendPeriods("week", week).at(-1)).toEqual(week);
    expect(trendPeriods("day", { from: "2026-03-03", to: "2026-03-03" })[0]).toEqual({
      from: "2026-02-24",
      to: "2026-02-24",
    });
    expect(trendPeriods("month", { from: "2024-03-01", to: "2024-03-31" })[6]).toEqual({
      from: "2024-02-01",
      to: "2024-02-29",
    });
    expect(trendPeriods("quarter", { from: "2026-10-01", to: "2026-12-31" })[0]).toEqual({
      from: "2025-01-01",
      to: "2025-03-31",
    });
    expect(trendPeriods("year", { from: "2026-01-01", to: "2026-12-31" })[0]).toEqual({
      from: "2019-01-01",
      to: "2019-12-31",
    });
  });

  it("steps a custom range back by its own number of days", () => {
    const periods = trendPeriods("custom", { from: "2026-12-12", to: "2026-12-21" });
    expect(periods[6]).toEqual({ from: "2026-12-02", to: "2026-12-11" });
    expect(periods[0]).toEqual({ from: "2026-10-03", to: "2026-10-12" });
  });

  it.each([
    ["day", { from: "2026-12-25", to: "2026-12-25" }, 1],
    ["week", week, 1],
    ["month", { from: "2026-12-01", to: "2026-12-31" }, 1],
    ["quarter", { from: "2026-10-01", to: "2026-12-31" }, 2],
    ["year", { from: "2026-01-01", to: "2026-12-31" }, 8],
  ] as const)("asks for the %s periods in ranges of at most 366 days, up to today", (kind, range, count) => {
    const periods = trendPeriods(kind, range);
    const requests = trendRequests(periods, "2026-12-25");
    expect(requests).toHaveLength(count);
    expect(requests[0]?.from).toBe(periods[0]?.from);
    expect(requests.at(-1)?.to).toBe("2026-12-25");
    for (const request of requests) {
      const days = (Date.parse(request.to) - Date.parse(request.from)) / 86_400_000 + 1;
      expect(days).toBeLessThanOrEqual(366);
    }
  });

  it("takes the partly verified out of the passed, and failed work out of the unverified", () => {
    const periods = trendPeriods("week", week);
    const requests = trendRequests(periods, "2026-12-25");
    const bars = trendBars(periods, requests, [
      [day("2026-12-20", 1, 1, 0, 0), day("2026-12-21", 7, 4, 1, 2), day("2026-12-27", 2, 0, 0, 0)],
    ]);
    expect(bars.at(-1)?.counts).toEqual({ passed: 3, partial: 1, failed: 2, none: 3 });
    expect(bars.at(-2)?.counts).toEqual({ passed: 1, partial: 0, failed: 0, none: 0 });
    // A period without work is zero, not unread.
    expect(bars[0]?.counts).toEqual({ passed: 0, partial: 0, failed: 0, none: 0 });
  });

  it("leaves the work still in progress out of every column", () => {
    const periods = trendPeriods("week", week);
    const bars = trendBars(periods, trendRequests(periods, "2026-12-25"), [
      [{ ...day("2026-12-21", 5, 2, 0, 1), inProgress: 2 }],
    ]);
    expect(bars.at(-1)?.counts).toEqual({ passed: 2, partial: 0, failed: 1, none: 0 });
  });

  it("leaves the periods of a failed request unread instead of zero", () => {
    const periods = trendPeriods("quarter", { from: "2026-10-01", to: "2026-12-31" });
    const requests = trendRequests(periods, "2026-12-25");
    const bars = trendBars(periods, requests, [null, []]);
    const unread = bars.filter((bar) => bar.counts === null).map((bar) => bar.from);
    expect(unread).toEqual(periods.filter((period) => period.from <= requests[0]!.to).map((period) => period.from));
    expect(unread.length).toBeGreaterThan(0);
    expect(bars.at(-1)?.counts).toEqual({ passed: 0, partial: 0, failed: 0, none: 0 });
  });
});

describe("stacks from the report's own Sessions", () => {
  const session = (completedAt: string, verification?: WorkSessionRecord["verification"]) =>
    ({ completedAt, verification, changedFiles: [] }) as unknown as WorkSessionRecord;

  it("counts each on its day in the report's time zone, the four results apart", () => {
    const sessions = [
      session("2026-09-07T20:00:00.000Z", { status: "passed" }),
      session("2026-09-08T01:00:00.000Z", { status: "passed", gaps: ["Fictional device."] }),
      session("2026-09-08T02:00:00.000Z", { status: "failed" }),
      session("2026-09-08T03:00:00.000Z", { status: "not_run" }),
      session("2026-09-08T04:00:00.000Z"),
    ];
    const days = ["2026-09-07", "2026-09-08"].map((date) => ({ from: date, to: date }));

    expect(sessionBars(days, sessions, "Asia/Taipei").map((bar) => bar.counts)).toEqual([
      { passed: 0, partial: 0, failed: 0, none: 0 },
      { passed: 1, partial: 1, failed: 1, none: 2 },
    ]);
    expect(sessionBars(days, sessions, "UTC")[0]!.counts).toEqual({ passed: 1, partial: 0, failed: 0, none: 0 });
  });
});
