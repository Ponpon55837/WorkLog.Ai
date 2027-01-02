import { afterEach, describe, expect, it, vi } from "vitest";
import { locale, localeReady, t } from "../../../apps/web/src/i18n";
import {
  formatClock,
  formatPointerDay,
  formatPointerTime,
  formatTimeOfDay,
  formatWeekdayTime,
} from "../../../apps/web/src/utils/format";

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

describe("times written with a kept formatter", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    locale.value = "zh-TW";
  });

  it("read as a new one writes them, in each language, also after the computer changed its time zone", async () => {
    const numeric = { hour: "numeric", minute: "2-digit" } as const;
    const shapes = [
      [formatClock, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }],
      [formatTimeOfDay, numeric],
      [formatWeekdayTime, { month: "numeric", day: "numeric", weekday: "short", ...numeric }],
    ] as const;
    for (const language of ["zh-TW", "en-US"] as const) {
      locale.value = language;
      await localeReady();
      // Half-hour and quarter-hour zones, and both changes of the clock in New York.
      for (const zone of ["Asia/Taipei", "America/New_York", "Asia/Kathmandu", "Australia/Lord_Howe", "UTC"]) {
        vi.stubEnv("TZ", zone);
        // One per zone is as new as one per time, and building one is most of the work.
        const expected = shapes.map(
          ([format, options]) => [format, new Intl.DateTimeFormat(language, { ...options, timeZone: zone })] as const,
        );
        for (let at = Date.UTC(2026, 2, 7); at < Date.UTC(2026, 10, 3); at += 37 * 60_000 * 11) {
          const value = new Date(at).toISOString();
          for (const [format, asNew] of expected) expect(format(value)).toBe(asNew.format(new Date(at)));
        }
      }
    }
  });
});
