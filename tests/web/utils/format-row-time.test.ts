import { describe, expect, it } from "vitest";
import { t } from "../../../apps/web/src/i18n";
import { formatClock, formatRowTime, formatShortDay } from "../../../apps/web/src/utils/format";

const now = new Date(2026, 0, 20, 9, 0);
const at = (year: number, month: number, day: number) => new Date(year, month - 1, day, 11, 52).toISOString();

describe("list row times", () => {
  it("shows the clock today and the day alone before that", () => {
    expect(formatRowTime(at(2026, 1, 20), now)).toBe(formatClock(at(2026, 1, 20)));
    expect(formatRowTime(at(2026, 1, 19), now)).toBe(t("common.yesterday"));
    expect(formatRowTime(at(2026, 1, 10), now)).toBe("1/10");
    expect(formatRowTime(at(2025, 12, 31), now)).toBe("2025/12/31");
  });

  it("names today where only the day is wanted", () => {
    expect(formatShortDay(at(2026, 1, 20), now)).toBe(t("common.today"));
  });
});
