import { describe, expect, it } from "vitest";
import { datePresetRange, type DatePresetKey } from "../../../apps/web/src/utils/date-presets.js";

const keys: DatePresetKey[] = ["today", "yesterday", "7d", "month"];

describe("datePresetRange", () => {
  it.each([
    [
      "the first of a month",
      "2026-12-01",
      ["2026-12-01..2026-12-01", "2026-11-30..2026-11-30", "2026-11-25..2026-12-01", "2026-12-01..2026-12-01"],
    ],
    [
      "the end of a month",
      "2026-11-30",
      ["2026-11-30..2026-11-30", "2026-11-29..2026-11-29", "2026-11-24..2026-11-30", "2026-11-01..2026-11-30"],
    ],
    [
      "the first of a year",
      "2027-01-01",
      ["2027-01-01..2027-01-01", "2026-12-31..2026-12-31", "2026-12-26..2027-01-01", "2027-01-01..2027-01-01"],
    ],
    [
      "a leap day",
      "2028-02-29",
      ["2028-02-29..2028-02-29", "2028-02-28..2028-02-28", "2028-02-23..2028-02-29", "2028-02-01..2028-02-29"],
    ],
  ])("works from %s", (_name, today, expected) => {
    const ranges = keys.map((key) => datePresetRange(key, today));
    expect(ranges.map(({ from, to }) => `${from}..${to}`)).toEqual(expected);
  });

  it("has no bounds for any date", () => {
    expect(datePresetRange("all", "2026-12-01")).toEqual({ from: "", to: "" });
  });
});
