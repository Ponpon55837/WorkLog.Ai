import { describe, expect, it } from "vitest";
import { shiftReportDate } from "../../../apps/web/src/utils/report-period";

describe("shiftReportDate", () => {
  it.each([
    ["day", "2026-03-01", -1, "2026-02-28"],
    ["day", "2026-12-31", 1, "2027-01-01"],
    ["week", "2026-01-03", -1, "2025-12-27"],
    ["week", "2026-10-29", 1, "2026-11-05"],
    ["month", "2026-01-31", 1, "2026-02-01"],
    ["month", "2026-03-31", -1, "2026-02-01"],
    ["quarter", "2026-11-30", 1, "2027-02-01"],
    ["quarter", "2026-05-31", -1, "2026-02-01"],
    ["year", "2028-02-29", 1, "2029-02-01"],
  ] as const)("moves a %s from %s by %i to %s", (period, date, step, expected) => {
    expect(shiftReportDate(period, date, step)).toBe(expected);
  });
});
