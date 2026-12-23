import { describe, expect, it } from "vitest";
import {
  readInstant,
  readStoredJsonTimes,
  readStoredTime,
  StoredTimeFindings,
  storedTimeFinding,
  storedTimeFindingLine,
  storedTimeGroupLine,
  TIME_COLUMN_LIST,
  TIME_JSON_FIELDS,
  timeJsonFieldColumn,
  type TimeColumn,
} from "../../packages/core/src/index.js";

const plain: TimeColumn = { table: "sessions", column: "started_at" };
const kept: TimeColumn = { table: "knowledge_pages", column: "covered_through_completed_at", empty: "kept" };
const absent: TimeColumn = { table: "knowledge", column: "convention_confirmed_at", empty: "absent" };
const BEFORE = "-000001-12-31T23:00:00.000Z";

describe("stored time of one listed value", () => {
  it("names the two empty-text meanings on the columns that had one, and no other", () => {
    const readFrom = { table: "knowledge_page_versions", column: "read_from_completed_at", empty: "kept" };
    expect(TIME_COLUMN_LIST.filter((entry) => entry.empty)).toEqual([absent, readFrom, kept]);
  });

  it("reads NULL, the empty text by its column, other spellings and readings, and nothing else", () => {
    expect(readStoredTime(plain, null)).toEqual({ kind: "stored", value: null });
    expect(readStoredTime(plain, undefined)).toEqual({ kind: "stored", value: null });
    expect(readStoredTime(plain, 5)).toEqual({ kind: "unreadable" });
    expect(readStoredTime(kept, "")).toEqual({ kind: "stored", value: "" });
    expect(readStoredTime(absent, "")).toEqual({ kind: "stored", value: null });
    expect(readStoredTime(plain, "")).toEqual({ kind: "unreadable" });
    expect(readStoredTime(plain, "2026-11-02T17:00:00+08:00")).toEqual({
      kind: "stored",
      value: "2026-11-02T09:00:00.000Z",
    });
    expect(readStoredTime(plain, BEFORE)).toEqual(readInstant(BEFORE));
    expect(readStoredTime(plain, BEFORE).kind).toBe("outside");
    const readings = new Map([[BEFORE, "0000-01-01T00:01:00.000Z"]]);
    expect(readStoredTime(plain, BEFORE, readings)).toEqual({ kind: "stored", value: "0000-01-01T00:01:00.000Z" });
    expect(readStoredTime(plain, "noon", readings)).toEqual({ kind: "unreadable" });
  });

  it("is idempotent: storing what it stored gives the same value", () => {
    for (const value of ["2026-11-02T17:00:00+08:00", "2026-01-01T00:00:00Z", ""]) {
      for (const entry of [kept, absent]) {
        const once = readStoredTime(entry, value);
        if (once.kind !== "stored") continue;
        expect(readStoredTime(entry, once.value)).toEqual(once);
      }
    }
  });
});

describe("findings and their lines", () => {
  it("gives no finding for a storable value and one per class otherwise", () => {
    expect(storedTimeFinding(plain, "2026-01-01T00:00:00.000Z", 3)).toBeUndefined();
    const outside = readInstant(BEFORE);
    if (outside.kind !== "outside") throw new Error("expected outside");
    expect(storedTimeFinding(plain, BEFORE, 2)).toEqual({
      kind: "outside",
      side: "before",
      exact: outside.exact,
      table: "sessions",
      column: "started_at",
      value: BEFORE,
      count: 2,
    });
    expect(storedTimeFinding(plain, 7, 1)).toMatchObject({ kind: "unreadable", value: 7 });
    expect(storedTimeFinding(plain, 7n, 1)).toMatchObject({ kind: "unreadable", value: 7 });
    expect(storedTimeFinding(plain, new Uint8Array(4), 1)).toMatchObject({ value: { blobBytes: 4 } });
    expect(storedTimeFinding(plain, true, 1)).toMatchObject({ value: "true" });
    expect(storedTimeFinding(plain, "noon", 1)).not.toHaveProperty("side");
  });

  it("writes class, column, value, count and meaning on one line", () => {
    const outside = storedTimeFinding(plain, BEFORE, 2)!;
    expect(storedTimeFindingLine(outside)).toBe(
      `  sessions.started_at ${JSON.stringify(BEFORE)} ×2 — outside:before, reads as ${outside.exact}: a valid time an earlier version accepted; 1.8 stores UTC years 0000–9999`,
    );
    expect(storedTimeFindingLine(storedTimeFinding(plain, 7, 1)!)).toBe(
      "  sessions.started_at the number 7 ×1 — unreadable: not a time",
    );
    expect(storedTimeFindingLine(storedTimeFinding(plain, new Uint8Array(4), 1)!)).toContain("a BLOB of 4 bytes");
    // A line that stands for several values says so between the count and the meaning.
    expect(storedTimeGroupLine(storedTimeFinding(plain, 7, 1)!, " and 2 other value(s) in 3 row(s)")).toBe(
      "  sessions.started_at the number 7 ×1 and 2 other value(s) in 3 row(s) — unreadable: not a time",
    );
  });

  it("collects one finding per (column, value) with its count, in the order first met", () => {
    const findings = new StoredTimeFindings();
    expect(findings.add(plain, "noon")).toBe(true);
    expect(findings.add(plain, "2026-01-01T00:00:00.000Z")).toBe(false);
    expect(findings.add(plain, BEFORE)).toBe(true);
    expect(findings.add(plain, "noon")).toBe(true);
    expect(findings.add(kept, "noon")).toBe(true);
    expect(findings.add(plain, new Uint8Array(2))).toBe(true);
    expect(findings.add(plain, new Uint8Array(2))).toBe(true);
    expect(findings.list.map((finding) => [finding.column, finding.value, finding.count])).toEqual([
      ["started_at", "noon", 2],
      ["started_at", BEFORE, 1],
      ["covered_through_completed_at", "noon", 1],
      ["started_at", { blobBytes: 2 }, 2],
    ]);
  });
});

describe("readStoredJsonTimes", () => {
  const [field] = TIME_JSON_FIELDS;

  it("names the JSON field as its table and a column path", () => {
    expect(timeJsonFieldColumn(field!)).toEqual({ table: "knowledge_pages", column: "sections_json[].sourcedThrough" });
  });

  it("returns a text that is not a JSON array unchanged, for its own check to refuse", () => {
    for (const text of ["{", '{"sourcedThrough":"2026-01-01T00:00:00Z"}', "null"])
      expect(readStoredJsonTimes(field!, text)).toEqual({ value: text, rewritten: 0, refused: [] });
  });

  it("reads each element's own key and keeps the text when nothing is respelled", () => {
    const text = JSON.stringify([
      { sourcedThrough: "2026-01-01T00:00:00.000Z" },
      { sourcedThrough: null },
      { heading: "no key" },
      null,
      ["sourcedThrough"],
      "sourcedThrough",
    ]);
    expect(readStoredJsonTimes(field!, text)).toEqual({ value: text, rewritten: 0, refused: [] });
  });

  it("respells other spellings, takes readings by text and lists what it cannot store", () => {
    const text = JSON.stringify([
      { heading: "a", sourcedThrough: "2026-01-01T08:00:00+08:00" },
      { heading: "b", sourcedThrough: BEFORE },
      { heading: "c", sourcedThrough: "2026-02-30T00:00:00Z" },
      { heading: "d", sourcedThrough: 5 },
    ]);
    const read = readStoredJsonTimes(field!, text, new Map([[BEFORE, "0000-01-01T00:00:00.000Z"]]));
    expect(read.rewritten).toBe(2);
    expect(read.refused).toEqual(["2026-02-30T00:00:00Z", 5]);
    expect(JSON.parse(read.value)).toEqual([
      { heading: "a", sourcedThrough: "2026-01-01T00:00:00.000Z" },
      { heading: "b", sourcedThrough: "0000-01-01T00:00:00.000Z" },
      { heading: "c", sourcedThrough: "2026-02-30T00:00:00Z" },
      { heading: "d", sourcedThrough: 5 },
    ]);
  });
});
