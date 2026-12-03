import { describe, expect, it } from "vitest";
import { parseInstant } from "../../packages/core/src/index.js";
import { workTimestampSchema } from "../../packages/schema/src/index.js";
// The zod the 1.7 write validation was built with, for its frozen copy below.
import { z } from "../../packages/schema/node_modules/zod/index.js";

// Gate B5, differential part (review-r6.md, r6b): every text the 1.7 write validation accepted, and every text it
// stored, has a value under `parseInstant`, equal to the old instant with the fraction dropped and the range's ends
// applied. So no value a product writer stored can stop an upgrade or an import.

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

describe("the instant contract against the 1.7 write validation", () => {
  it("B5: every text 1.7 accepted, and every value it stored, reads as the old instant truncated and kept in range", () => {
    let accepted = 0;
    for (const text of corpus()) {
      const old = writeValidation17.safeParse(text);
      if (!old.success) continue;
      accepted += 1;
      const expected = new Date(Math.min(LAST_MS, Math.max(FIRST_MS, Date.parse(text)))).toISOString();
      expect(parseInstant(text), text).toBe(expected);
      expect(parseInstant(old.data), old.data).toBe(expected);
    }
    // The corpus reaches the validation's accepting side broadly, including the year -1 form it stored.
    expect(accepted).toBeGreaterThan(10_000);
    expect(writeValidation17.parse("0000-01-01T00:00:00+01:00")).toBe("-000001-12-31T23:00:00.000Z");
  });

  it("the write boundary stores parseInstant's value", () => {
    const schema = workTimestampSchema("completedAt");
    expect(schema.parse("0000-01-01T00:00:00+01:00")).toBe("0000-01-01T00:00:00.000Z");
    expect(schema.parse("2026-01-01T00:00:00.1239+08:00")).toBe("2025-12-31T16:00:00.123Z");
    expect(schema.parse("2026-01-01T08:00+08:00")).toBe("2026-01-01T00:00:00.000Z");
    const refused = schema.safeParse("2026-02-30T00:00:00Z");
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.message).toMatch(/completedAt must be an ISO 8601 time with its UTC offset/);
  });
});
