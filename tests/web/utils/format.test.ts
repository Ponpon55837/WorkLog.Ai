import { describe, expect, it } from "vitest";
import { ApiError } from "../../../apps/web/src/api/client.js";
import {
  errorMessage,
  formatBytes,
  formatDateRangeText,
  formatCalendar,
  formatDate,
  formatDayGroup,
  formatShortDay,
  formatDayTime,
  formatDuration,
  formatFullDate,
  formatMilliseconds,
  formatMonthDay,
  formatReadableSummary,
  formatRelative,
  formatReportTrendLabel,
  formatTimeOfDay,
  formatWeekdayTime,
  graphNodeLabel,
  graphNodeLabelTail,
  startOfMonth,
  toDateInputValue,
  wasUpdatedAfterFinalize,
} from "../../../apps/web/src/utils/format.js";
import { locale, localeReady, t } from "../../../apps/web/src/i18n/index.js";

describe("formatBytes", () => {
  it("keeps small sizes in bytes and scales larger sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1024 ** 3)).toBe("1.0 GB");
  });

  it("moves to the next unit when the shown figure would reach 1024", () => {
    expect(formatBytes(1024 ** 2 - 1)).toBe("1.0 MB");
    expect(formatBytes(1024 ** 3 - 1)).toBe("1.0 GB");
    expect(formatBytes(1024 ** 4)).toBe("1.0 TB");
  });
});

describe("formatDateRangeText", () => {
  it("writes one day once and a range with both ends", () => {
    expect(formatDateRangeText({ from: "2026-11-05", to: "2026-11-05" })).toBe("2026/11/05");
    expect(formatDateRangeText({ from: "2026-11-01", to: "2026-11-05" })).toBe("2026/11/01 – 2026/11/05");
  });

  it("shows an open end as an ellipsis", () => {
    expect(formatDateRangeText({ from: "2026-11-01", to: "" })).toBe("2026/11/01 – …");
    expect(formatDateRangeText({ from: "", to: "2026-11-05" })).toBe("… – 2026/11/05");
  });
});

describe("formatMilliseconds", () => {
  it("formats whole milliseconds with locale digit grouping", () => {
    expect(formatMilliseconds(0)).toBe(t("format.milliseconds", { value: "0" }));
    expect(formatMilliseconds(1234)).toBe(t("format.milliseconds", { value: "1,234" }));
  });
});

describe("formatDuration", () => {
  it("formats sub-minute, minute, hour, and day spans", () => {
    const start = Date.parse("2026-01-01T00:00:00.000Z");
    const end = (minutes: number): string => new Date(start + minutes * 60_000).toISOString();

    expect(formatDuration(end(0), end(0))).toBe(t("format.under1Minute"));
    expect(formatDuration(end(0), end(1))).toBe(t("format.durationMinutes", { rest: 1 }));
    expect(formatDuration(end(0), end(45))).toBe(t("format.durationMinutes", { rest: 45 }));
    expect(formatDuration(end(0), end(63))).toBe(
      `${t("format.durationHours", { hours: 1 })} ${t("format.durationMinutes", { rest: 3 })}`,
    );
    expect(formatDuration(end(0), end(1_620))).toBe(
      `${t("format.durationDays", { days: 1 })} ${t("format.durationHours", { hours: 3 })}`,
    );
  });

  it("returns an empty label for invalid or reversed intervals", () => {
    expect(formatDuration("invalid", "2026-01-01T00:00:00.000Z")).toBe("");
    expect(formatDuration("2026-01-02T00:00:00.000Z", "2026-01-01T00:00:00.000Z")).toBe("");
  });
});

describe("errorMessage", () => {
  it("localizes API errors by machine-readable code", () => {
    expect(errorMessage(new ApiError("project_name_mismatch", 409, "English message"), "fallback")).toBe(
      t("format.theNameDoesNotMatch"),
    );
    expect(errorMessage(new ApiError("database_busy", 503, "English message"), "fallback")).toBe(
      t("format.theDatabaseIsBusyPlease"),
    );
    expect(errorMessage(new ApiError("database_read_only", 503, "English message"), "fallback")).toBe(
      t("format.theDatabaseIsReadOnly"),
    );
    expect(errorMessage(new ApiError("database_disk_full", 507, "English message"), "fallback")).toBe(
      t("format.theDiskIsFull"),
    );
    expect(errorMessage(new ApiError("backup_worker_out_of_memory", 413, "English message"), "fallback")).toBe(
      t("format.theOperationRanOutOfMemory"),
    );
  });

  it("uses the caller fallback for unknown API codes instead of exposing server text", () => {
    expect(errorMessage(new ApiError("new_server_code", 500, "private internal message"), "fallback")).toBe("fallback");
    expect(errorMessage(new ApiError("internal_error", 500, "Internal server error."), "刪除作業未完成。")).toBe(
      "刪除作業未完成。",
    );
  });

  it("uses an Error message for local errors and the fallback for non-errors", () => {
    expect(errorMessage(new Error("Local issue"), "fallback")).toBe("Local issue");
    expect(errorMessage("unexpected", "fallback")).toBe("fallback");
    expect(errorMessage({ code: 10, status: 500 }, "fallback")).toBe("fallback");
  });
});

describe("date and summary formatting", () => {
  it("formats dates and summary markers for readable display", () => {
    expect(formatDate("2026-09-27T12:00:00.000Z")).not.toBe("");
    expect(formatReadableSummary("  ")).toBe("");
    expect(formatReadableSummary("# Title | blockedWork\n\n\nStatus signals: ready")).toBe(
      "# Title | blockedWork\n\nStatus signals:\n ready",
    );
    expect(toDateInputValue(new Date(2026, 8, 7))).toBe("2026-09-07");
    const month = startOfMonth(new Date(2026, 8, 27, 16));
    expect([month.getFullYear(), month.getMonth(), month.getDate()]).toEqual([2026, 8, 1]);
  });

  it("sets a month's number off from its word, like every other date", () => {
    expect(formatCalendar(new Date(2026, 11, 1), { month: "short" })).toBe(t("common.monthName", { month: 12 }));
  });

  it("shows a summary's own words, bars and number signs as they were written", () => {
    for (const summary of [
      "The completed task is pending review; blockedness was not reverted.",
      "Run `a || b` and compare the | separated columns.",
      "#123 is fixed. # not a heading",
    ]) {
      expect(formatReadableSummary(summary)).toBe(summary);
    }
  });

  it("formats trend labels and truncates graph labels using CJK display width", () => {
    expect(formatReportTrendLabel("2026-09-27", "day")).toBe("09/27");
    expect(formatReportTrendLabel("2026-09-01", "month")).toBe("2026/09");
    expect(graphNodeLabel("abc", 3)).toBe("abc");
    expect(graphNodeLabel("A中文B", 4)).toBe("A中…");
    expect(graphNodeLabelTail("/one/two", 20)).toBe("/one/two");
    expect(graphNodeLabelTail("/very/long/path/name", 8)).toMatch(/^…/);
  });

  it("uses relative time and day grouping across current, previous, and older dates", () => {
    const now = new Date("2026-09-27T12:00:00.000Z");
    expect(formatRelative("2026-09-27T11:59:45.000Z", now)).toBe(t("format.justNow"));
    expect(formatRelative("2026-09-27T11:40:00.000Z", now)).toBe(t("format.minutesAgo", { diffMinutes: 20 }));
    expect(formatRelative("2026-09-27T06:00:00.000Z", now)).toBe(t("format.hoursAgo", { value: 6 }));
    expect(formatRelative("2026-09-26T06:00:00.000Z", now)).toContain(t("common.yesterday"));
    expect(formatRelative("2025-09-27T06:00:00.000Z", now)).not.toBe("");
    expect(formatDayGroup("2026-09-27T06:00:00.000Z", now)).toBe(t("common.today"));
    expect(formatDayGroup("2026-09-26T06:00:00.000Z", now)).toBe(t("common.yesterday"));
    expect(formatDayGroup("2025-09-27T06:00:00.000Z", now)).not.toBe("");
  });

  it("treats only changes beyond one minute as an update after finalization", () => {
    const createdAt = "2026-09-27T00:00:00.000Z";
    expect(wasUpdatedAfterFinalize({ createdAt, updatedAt: "2026-09-27T00:01:00.000Z" })).toBe(false);
    expect(wasUpdatedAfterFinalize({ createdAt, updatedAt: "2026-09-27T00:01:01.000Z" })).toBe(true);
  });
});

describe("formatTimeOfDay", () => {
  it("shows only the local time of day", () => {
    const value = new Date(2031, 2, 5, 18, 7).toISOString();
    expect(formatTimeOfDay(value)).toMatch(/6:07/);
    expect(formatTimeOfDay(value)).not.toMatch(/2031/);
  });
});

describe("formatShortDay", () => {
  const now = new Date(2026, 11, 25, 18, 0);

  it("says today and yesterday, and writes the year only when it is another one", () => {
    expect(formatShortDay(new Date(2026, 11, 25, 9).toISOString(), now)).toBe(t("common.today"));
    expect(formatShortDay(new Date(2026, 11, 24, 23).toISOString(), now)).toBe(t("common.yesterday"));
    expect(formatShortDay(new Date(2026, 11, 23).toISOString(), now)).not.toContain("2026");
    expect(formatShortDay(new Date(2025, 11, 23).toISOString(), now)).toContain("2025");
  });
});

describe("formatMonthDay", () => {
  const now = new Date(2026, 11, 25, 18, 0);

  it("writes the date without a weekday, also for today, and the year only when it is another one", () => {
    expect(formatMonthDay(new Date(2026, 11, 25, 9).toISOString(), now)).toBe("12 月 25 日");
    expect(formatMonthDay(new Date(2025, 11, 3).toISOString(), now)).toBe("2025 年 12 月 3 日");
  });
});

describe("formatWeekdayTime", () => {
  it("shows the day, weekday and time without the year", () => {
    const value = new Date(2031, 2, 5, 18, 7).toISOString();
    expect(formatWeekdayTime(value)).toMatch(/3.*5/);
    expect(formatWeekdayTime(value)).toMatch(/6:07/);
    expect(formatWeekdayTime(value)).not.toMatch(/2031/);
  });
});

describe("formatFullDate", () => {
  it("spells out the day in the current locale and keeps the unpadded day number", async () => {
    const value = new Date(2026, 10, 5);
    expect(formatFullDate(value)).toBe("2026 年 11 月 5 日");
    locale.value = "en-US";
    await localeReady();
    expect(formatFullDate(value)).toBe("November 5, 2026");
    locale.value = "zh-TW";
    await localeReady();
  });
});

describe("formatDayTime", () => {
  const now = new Date(2026, 11, 25, 12, 0);

  it("names today and yesterday, then the date, with the year only when it differs", () => {
    expect(formatDayTime(new Date(2026, 11, 25, 9, 5).toISOString(), now)).toBe("今天 09:05");
    expect(formatDayTime(new Date(2026, 11, 24, 17, 20).toISOString(), now)).toBe("昨天 17:20");
    expect(formatDayTime(new Date(2026, 11, 19, 8, 0).toISOString(), now)).toBe("12 月 19 日 08:00");
    expect(formatDayTime(new Date(2025, 0, 3, 8, 0).toISOString(), now)).toBe("2025 年 1 月 3 日 08:00");
  });
});

describe("formatCalendar", () => {
  it("sets the numbers of a Chinese date off from its words", () => {
    const value = new Date(2026, 11, 25, 15, 5);
    expect(formatCalendar(value, { year: "numeric", month: "long" })).toBe("2026 年 12 月");
    expect(formatCalendar(value, { month: "long", day: "numeric", weekday: "short" })).toBe("12 月 25 日 週五");
    expect(formatDate(value.toISOString())).toBe("2026 年 12 月 25 日 下午3:05");
  });
});
