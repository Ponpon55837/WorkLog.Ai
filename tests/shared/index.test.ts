import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  bindsPositionalParameters,
  localTimeZone,
  nowIso,
  serverClock,
  toLocalCalendarDate,
  truncateAtCodeUnitLimit,
  truncateText,
} from "../../packages/shared/src/index.js";
import { APP_VERSION } from "../../packages/shared/src/app-version.js";

describe("shared runtime helpers", () => {
  it("reports the server clock with its time zone and UTC offset", () => {
    const at = (iso: string, offsetMinutes: number) => {
      const date = new Date(iso);
      // getTimezoneOffset is minutes behind UTC, so UTC+8 is -480.
      date.getTimezoneOffset = () => offsetMinutes;
      return date;
    };
    expect(serverClock(at("2026-09-27T01:52:48.000Z", -480))).toEqual({
      serverTime: "2026-09-27T01:52:48.000Z",
      timeZone: localTimeZone(),
      utcOffset: "+08:00",
    });
    expect(serverClock(at("2026-09-27T01:52:48.000Z", 330)).utcOffset).toBe("-05:30");
    expect(serverClock(at("2026-09-27T01:52:48.000Z", 0)).utcOffset).toBe("+00:00");
    expect(serverClock().serverTime).toMatch(/Z$/);
  });

  it("exports application metadata", () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("formats timestamps and local calendar dates", () => {
    expect(Number.isNaN(Date.parse(nowIso()))).toBe(false);
    expect(localTimeZone().length).toBeGreaterThan(0);
    expect(toLocalCalendarDate("2026-09-26T12:00:00.000Z")).toBe("2026-09-26");
    expect(toLocalCalendarDate(new Date("2026-09-26T12:00:00.000Z"))).toBe("2026-09-26");
  });

  it("truncates long text and preserves shorter text", () => {
    expect(truncateText("short", 8)).toBe("short");
    expect(truncateText("abcdefgh", 5)).toBe("abcd…");
    expect(truncateText("x".repeat(241))).toHaveLength(240);
  });

  it("truncates at a code-unit limit without splitting a surrogate pair", () => {
    expect(truncateAtCodeUnitLimit("short", 8)).toEqual({ text: "short", truncated: false });
    expect(truncateAtCodeUnitLimit("abcdefgh", 5)).toEqual({ text: "abcd…", truncated: true });
    expect(truncateAtCodeUnitLimit("abc🐝defg", 5)).toEqual({ text: "abc…", truncated: true });
    expect(truncateAtCodeUnitLimit("abcdefgh", 0)).toEqual({ text: "", truncated: true });
  });
});

describe("bindsPositionalParameters", () => {
  it("passes on the running node:sqlite, which binds ?NNN by position", () => {
    const db = new DatabaseSync(":memory:");
    try {
      expect(bindsPositionalParameters(db)).toBe(true);
    } finally {
      db.close();
    }
  });

  it("fails on a binding that throws or maps ?2 to another value", () => {
    // Node.js 24.0–24.6 throw this exact error on `?1`.
    const throwing = {
      prepare: () => ({
        get: () => {
          throw new Error("column index out of range");
        },
      }),
    };
    const misbinding = { prepare: () => ({ get: (...values: number[]) => ({ second: values[0] }) }) };
    expect(bindsPositionalParameters(throwing)).toBe(false);
    expect(bindsPositionalParameters(misbinding)).toBe(false);
  });
});
