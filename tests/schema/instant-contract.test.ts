import { afterEach, describe, expect, it, vi } from "vitest";
import { readInstant } from "../../packages/core/src/index.js";
import { workTimestampSchema } from "../../packages/schema/src/index.js";
// The zod the 1.7 write validation was built with, for its frozen copy below.
import { z } from "../../packages/schema/node_modules/zod/index.js";

// Gate B5 and B18, differential part (plan K2, r7n): every text the 1.7 write validation accepted, and every text it
// stored, reads under `readInstant` as the same instant with the fraction dropped: an instant inside UTC years
// 0000–9999, or `outside` with that exact instant. Nothing is moved into the range.

/** Frozen copy of the 1.7 write validation, without its future check (a business rule beside the contract). */
const writeValidation17 = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(Date.parse(value)).toISOString());

const FIRST_MS = Date.parse("0000-01-01T00:00:00.000Z");
const LAST_MS = Date.parse("9999-12-31T23:59:59.999Z");

function corpus(): string[] {
  const years = [
    "0000",
    "0001",
    "0050",
    "0099",
    "0100",
    "1900",
    "1969",
    "1970",
    "2000",
    "2024",
    "2026",
    "9998",
    "9999",
  ];
  const days = ["01-01", "02-28", "02-29", "02-30", "04-30", "04-31", "06-15", "12-31", "13-01", "00-10"];
  const clocks = ["00:00", "00:00:00", "12:34:56", "23:59:59", "24:00:00", "23:60:00", "23:59:60"];
  const fractions = ["", ".", ".1", ".12", ".123", ".1239", ".12399", ".123999", ".9999999", ".999999999"];
  const zones = ["Z", "z", "", "+00:00", "+01:00", "-01:00", "+08:00", "+14:00", "+23:59", "-23:59", "+24:00", "+0100"];
  const texts: string[] = [];
  for (const year of years)
    for (const day of days)
      for (const clock of clocks)
        for (const fraction of clock.length === 8 ? fractions : [""])
          for (const zone of zones) texts.push(`${year}-${day}T${clock}${fraction}${zone}`);
  return texts;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the instant contract against the 1.7 write validation", () => {
  it("B5: every text 1.7 accepted, and every value it stored, reads as the old instant truncated, never moved", () => {
    let accepted = 0;
    let outside = 0;
    for (const text of corpus()) {
      const old = writeValidation17.safeParse(text);
      if (!old.success) continue;
      accepted += 1;
      const ms = Date.parse(text);
      const exact = new Date(ms).toISOString();
      const expected =
        ms < FIRST_MS
          ? { kind: "outside", side: "before", exact }
          : ms > LAST_MS
            ? { kind: "outside", side: "after", exact }
            : { kind: "instant", value: exact };
      if (expected.kind === "outside") outside += 1;
      expect(readInstant(text), text).toEqual(expected);
      expect(readInstant(old.data), old.data).toEqual(expected);
    }
    // The corpus reaches the validation's accepting side broadly, including the year -1 form it stored.
    expect(accepted).toBeGreaterThan(10_000);
    expect(outside).toBeGreaterThan(50);
    expect(writeValidation17.parse("0000-01-01T00:00:00+01:00")).toBe("-000001-12-31T23:00:00.000Z");
  });

  it("the write boundary stores readInstant's value and refuses a time outside the range by the range (B18)", () => {
    const schema = workTimestampSchema("completedAt");
    expect(schema.parse("0000-01-01T00:00:00Z")).toBe("0000-01-01T00:00:00.000Z");
    expect(schema.parse("2026-01-01T00:00:00.1239+08:00")).toBe("2025-12-31T16:00:00.123Z");
    expect(schema.parse("2026-01-01T08:00+08:00")).toBe("2026-01-01T00:00:00.000Z");
    const before = schema.safeParse("0000-01-01T00:00:00+01:00");
    expect(before.error?.issues[0]?.message).toBe(
      "completedAt 0000-01-01T00:00:00+01:00 is -000001-12-31T23:00:00.000Z in UTC, outside the stored range: a time must be in UTC years 0000 to 9999.",
    );
    const refused = schema.safeParse("2026-02-30T00:00:00Z");
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.message).toMatch(/completedAt must be an ISO 8601 time with its UTC offset/);
  });

  it("quotes at most 64 units of an out-of-range time, however long its fraction is", () => {
    const schema = workTimestampSchema("completedAt");
    const messageFor = (digits: number) => {
      const refused = schema.safeParse(`+275760-01-01T00:00:00.${"1".repeat(digits)}Z`);
      expect(refused.error?.issues).toHaveLength(1);
      return refused.error?.issues[0]?.message ?? "";
    };
    const short = messageFor(100);
    expect(short).toContain("outside the stored range");
    expect(short).toContain(`completedAt +275760-01-01T00:00:00.${"1".repeat(41)}… is `);
    expect(messageFor(1_000_000).length).toBe(short.length);
  });

  it("refuses a time after year 9999 by the range, also with the clock set past it (B18)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.UTC(10_001, 0, 1)));
    const refused = workTimestampSchema("completedAt").safeParse("9999-12-31T23:59:59-14:00");
    expect(refused.error?.issues.map((issue) => issue.message)).toEqual([
      "completedAt 9999-12-31T23:59:59-14:00 is +010000-01-01T13:59:59.000Z in UTC, outside the stored range: a time must be in UTC years 0000 to 9999.",
    ]);
  });
});
