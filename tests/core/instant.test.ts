import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { parseInstant } from "../../packages/core/src/index.js";

/** Gate B5's corpus: the years at the range's ends, offsets that cross a year, 1 to 9 fraction digits, impossible fields. */
const INSTANT_CORPUS: readonly string[] = [
  "0000-01-01T00:00:00.000Z",
  "0000-01-01T00:00:00+01:00",
  "0000-01-01T00:30:00-01:00",
  "0000-02-29T00:00:00Z",
  "0000-12-31T23:59:59.999Z",
  "0001-01-01T00:00:00.000Z",
  "0050-06-15T00:00:00.000Z",
  "0099-12-31T23:00:00-01:00",
  "0100-02-29T00:00:00Z",
  "1900-02-29T00:00:00Z",
  "2000-02-29T00:00:00Z",
  "2024-02-29T00:00:00.5Z",
  "2026-02-29T00:00:00Z",
  "2026-02-30T00:00:00Z",
  "2026-04-31T00:00:00Z",
  "2026-13-01T00:00:00Z",
  "2026-00-01T00:00:00Z",
  "2026-01-00T00:00:00Z",
  "2026-01-01T24:00:00Z",
  "2026-01-01T00:60:00Z",
  "2026-01-01T00:00:60Z",
  "2026-01-01T00:00Z",
  "2026-01-01T00:00+08:00",
  "2026-01-01t00:00:00z",
  "2026-01-01T00:00:00z",
  "2026-01-01T00:00:00",
  "2026-01-01T00:00:00+0100",
  "2026-01-01T00:00:00+01",
  "2026-01-01T00:00:00+23:59",
  "2026-01-01T00:00:00-23:59",
  "2026-01-01T00:00:00+24:00",
  "2026-01-01T00:00:00+08:60",
  "2026-01-01T00:00:00.Z",
  "2026-01-01T00:00:00.1Z",
  "2026-01-01T00:00:00.12Z",
  "2026-01-01T00:00:00.123Z",
  "2026-01-01T00:00:00.1239Z",
  "2026-01-01T00:00:00.12399Z",
  "2026-01-01T00:00:00.123999Z",
  "2026-01-01T00:00:00.1239999Z",
  "2026-01-01T00:00:00.12399999Z",
  "2026-01-01T00:00:00.999999999Z",
  "2026-12-31T23:59:59.9996Z",
  "2026-12-31T23:59:59.9996-01:00",
  "9999-12-31T23:59:59.999Z",
  "9999-12-31T23:59:59-01:00",
  "-000001-12-31T23:00:00.000Z",
  "-000001-12-31T22:59:59.999Z",
  "-000002-06-01T00:00:00.000Z",
  "-000000-01-01T00:00:00.000Z",
  "+010000-01-01T00:00:00.000Z",
  "+010000-01-01T00:00:00+23:59",
  "+275760-09-13T00:00:00.000Z",
  "+999999-12-31T23:59:59.999Z",
  "10000-01-01T00:00:00.000Z",
  "2026-1-01T00:00:00Z",
  " 2026-01-01T00:00:00Z",
  "2026-01-01T00:00:00Z ",
  "2026-01-01 00:00:00Z",
  "yesterday",
  "",
];

/** Every canonical value the corpus produces, so the recognizer is also checked on texts that are canonical. */
const CANONICAL_CORPUS = [
  ...new Set(INSTANT_CORPUS.flatMap((text) => parseInstant(text) ?? [])),
  "0000-01-01T00:00:00.000Z",
  "9999-12-31T23:59:59.999Z",
];

describe("parseInstant", () => {
  it("writes an instant with its zone as UTC with milliseconds, and refuses a text without a zone", () => {
    expect(parseInstant("2026-10-06T17:00:00+08:00")).toBe("2026-10-06T09:00:00.000Z");
    expect(parseInstant("2026-10-06T16:00+08:00")).toBe("2026-10-06T08:00:00.000Z");
    expect(parseInstant("2026-10-06T09:00:00.000Z")).toBe("2026-10-06T09:00:00.000Z");
    expect(parseInstant("2026-10-06T09:00:00.1239-01:30")).toBe("2026-10-06T10:30:00.123Z");
    expect(parseInstant("2026-10-06T09:00:00")).toBeUndefined();
    expect(parseInstant("yesterday")).toBeUndefined();
  });

  it("takes years 0000 to 0099 as written", () => {
    expect(parseInstant("0050-06-15T00:00:00.000Z")).toBe("0050-06-15T00:00:00.000Z");
    expect(parseInstant("0000-02-29T12:00:00Z")).toBe("0000-02-29T12:00:00.000Z");
    expect(parseInstant("0099-12-31T23:00:00-01:00")).toBe("0100-01-01T00:00:00.000Z");
  });

  it("checks every field against the calendar", () => {
    for (const text of [
      "2026-02-29T00:00:00Z",
      "1900-02-29T00:00:00Z",
      "2026-04-31T00:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-00-01T00:00:00Z",
      "2026-01-00T00:00:00Z",
      "2026-01-01T24:00:00Z",
      "2026-01-01T00:60:00Z",
      "2026-01-01T00:00:60Z",
      "2026-01-01T00:00:00+24:00",
      "2026-01-01T00:00:00+08:60",
      "-000000-01-01T00:00:00.000Z",
    ])
      expect(parseInstant(text), text).toBeUndefined();
    expect(parseInstant("2000-02-29T00:00:00Z")).toBe("2000-02-29T00:00:00.000Z");
  });

  it("drops digits past the millisecond, so a value never moves into the next second, day or year", () => {
    expect(parseInstant("2026-01-01T00:00:00.1239Z")).toBe("2026-01-01T00:00:00.123Z");
    expect(parseInstant("2026-12-31T23:59:59.999999999Z")).toBe("2026-12-31T23:59:59.999Z");
    expect(parseInstant("2026-01-01T00:00:00.5Z")).toBe("2026-01-01T00:00:00.500Z");
  });

  it("stores an instant outside years 0000 to 9999 as the range's nearest end", () => {
    // What 1.7 stored for `0000-01-01T00:00:00+01:00`.
    expect(parseInstant("-000001-12-31T23:00:00.000Z")).toBe("0000-01-01T00:00:00.000Z");
    expect(parseInstant("0000-01-01T00:00:00+01:00")).toBe("0000-01-01T00:00:00.000Z");
    expect(parseInstant("-000002-06-01T00:00:00.000Z")).toBe("0000-01-01T00:00:00.000Z");
    expect(parseInstant("9999-12-31T23:59:59-01:00")).toBe("9999-12-31T23:59:59.999Z");
    expect(parseInstant("+010000-01-01T00:00:00-01:00")).toBe("9999-12-31T23:59:59.999Z");
    // An expanded year whose offset brings it inside the range is that instant.
    expect(parseInstant("+010000-01-01T00:00:00+23:59")).toBe("9999-12-31T00:01:00.000Z");
    expect(parseInstant("+999999-12-31T23:59:59.999Z")).toBe("9999-12-31T23:59:59.999Z");
  });

  it("gives every value it returns back unchanged, and text order is time order", () => {
    const values = INSTANT_CORPUS.flatMap((text) => parseInstant(text) ?? []);
    for (const value of values) {
      expect(parseInstant(value)).toBe(value);
      expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    const byText = [...values].sort();
    const byTime = [...values].sort((left, right) => Date.parse(left) - Date.parse(right));
    expect(byText).toEqual(byTime);
  });

  it("B5: the triggers' SQL recognizer agrees with parseInstant(x) === x on the corpus", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const recognize = db.prepare("SELECT ? IS strftime('%Y-%m-%dT%H:%M:%fZ', ?) AS canonical");
      for (const text of [...INSTANT_CORPUS, ...CANONICAL_CORPUS]) {
        const { canonical } = recognize.get(text, text) as { canonical: number };
        expect(canonical === 1, text).toBe(parseInstant(text) === text);
      }
    } finally {
      db.close();
    }
  });
});
