import { describe, expect, it } from "vitest";
import { canonicalInstant, PROJECT_DATA_EXPORT_COLUMNS, PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";

describe("project-data export columns", () => {
  it("lists every project-data table exactly once", () => {
    expect(Object.keys(PROJECT_DATA_EXPORT_COLUMNS).sort()).toEqual([...PROJECT_DATA_TABLES].sort());
  });

  it("has unique columns per table, each starting with id", () => {
    for (const table of PROJECT_DATA_TABLES) {
      const columns = PROJECT_DATA_EXPORT_COLUMNS[table];
      expect(new Set(columns).size, table).toBe(columns.length);
      expect(columns[0], table).toBe("id");
    }
  });

  it("is the list the schema package validates imports with", () => {
    // toEqual, not toBe: the schema package resolves core through its package entry, this test through the source.
    expect(projectDataExportTableColumns).toEqual(PROJECT_DATA_EXPORT_COLUMNS);
  });
});

describe("canonical instants", () => {
  it("writes an instant with its zone as UTC with milliseconds and refuses any other text", () => {
    expect(canonicalInstant("2026-10-06T17:00:00+08:00")).toBe("2026-10-06T09:00:00.000Z");
    expect(canonicalInstant("2026-10-06T16:00+08:00")).toBe("2026-10-06T08:00:00.000Z");
    expect(canonicalInstant("2026-10-06T09:00:00.000Z")).toBe("2026-10-06T09:00:00.000Z");
    // Without a zone JavaScript reads local time and SQLite UTC, so it is not an instant.
    expect(canonicalInstant("2026-10-06T09:00:00")).toBeUndefined();
    expect(canonicalInstant("2026-02-30T09:00:00Z")).toBeUndefined();
    expect(canonicalInstant("2026-99-06T09:00:00Z")).toBeUndefined();
    expect(canonicalInstant("yesterday")).toBeUndefined();
  });
});

describe("canonical instant fields", () => {
  it("refuses an hour, second or offset out of range and drops digits past the millisecond", () => {
    expect(canonicalInstant("2026-10-06T24:00:00Z")).toBeUndefined();
    expect(canonicalInstant("2026-10-06T09:00:60Z")).toBeUndefined();
    expect(canonicalInstant("2026-10-06T09:00:00+24:00")).toBeUndefined();
    expect(canonicalInstant("2026-10-06T09:00:00+08:60")).toBeUndefined();
    expect(canonicalInstant("2026-10-06T09:00:00.1239-01:30")).toBe("2026-10-06T10:30:00.123Z");
    expect(canonicalInstant("2024-02-29T00:00:00.5Z")).toBe("2024-02-29T00:00:00.500Z");
  });
});
