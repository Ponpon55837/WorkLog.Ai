import { describe, expect, it } from "vitest";
import { SQLITE_SIDE_FILE_SUFFIXES as fromDatabasePath } from "../../packages/shared/src/database-path.js";
import { isSideFileName, SQLITE_SIDE_FILE_SUFFIXES } from "../../packages/shared/src/sqlite-side-files.js";

describe("SQLite side files", () => {
  it("is one list, read the same through database-path", () => {
    expect(fromDatabasePath).toBe(SQLITE_SIDE_FILE_SUFFIXES);
  });

  // A kept set reports its database file, or, when only side files were there, the first of them.
  it("tells a kept side file from a kept database file by its name alone", () => {
    const kept = "work.sqlite.replaced-20260101T000000Z-0a1b2c3d";
    expect(isSideFileName(kept)).toBe(false);
    for (const suffix of SQLITE_SIDE_FILE_SUFFIXES) expect(isSideFileName(`${kept}${suffix}`)).toBe(true);
    expect(isSideFileName("work.sqlite")).toBe(false);
  });
});
