import { describe, expect, it } from "vitest";
import { t } from "../../../apps/web/src/i18n";
import { formatClock, formatPointerDay, formatPointerTime } from "../../../apps/web/src/utils/format";

const now = new Date(2026, 0, 20, 9, 0);
const at = (year: number, month: number, day: number) => new Date(year, month - 1, day, 11, 52).toISOString();

describe("list row times", () => {
  it("shows the clock today and the day alone before that", () => {
    expect(formatPointerTime(at(2026, 1, 20), false, now)).toBe(formatClock(at(2026, 1, 20)));
    expect(formatPointerTime(at(2026, 1, 19), false, now)).toBe(t("common.yesterday"));
    expect(formatPointerTime(at(2026, 1, 10), false, now)).toBe("1/10");
    expect(formatPointerTime(at(2025, 12, 31), false, now)).toBe("2025/12/31");
  });

  it("names today where only the day is wanted", () => {
    expect(formatPointerDay(at(2026, 1, 20), now)).toBe(t("common.today"));
  });
});
