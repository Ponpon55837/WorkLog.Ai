import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SQLITE_SIDE_FILE_SUFFIXES as fromDatabasePath,
  KEPT_SET_MARK,
  leftoversWithoutDatabase,
  RESTORE_STAGING_MARK,
} from "../../packages/shared/src/database-path.js";
import { isSideFileName, SQLITE_SIDE_FILE_SUFFIXES } from "../../packages/shared/src/sqlite-side-files.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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

describe("leftoversWithoutDatabase", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  function databaseIn(...names: string[]): string {
    const root = makeTemporaryDirectory("work-intelligence-leftovers-");
    roots.push(root);
    for (const name of names) writeFileSync(join(root, name), "");
    return join(root, "work.sqlite");
  }

  it("finds nothing when the database file is there, whatever is beside it", () => {
    expect(leftoversWithoutDatabase(databaseIn("work.sqlite", "work.sqlite-journal"))).toBeUndefined();
    expect(leftoversWithoutDatabase(":memory:")).toBeUndefined();
  });

  it("finds nothing where nothing of the database is, or its folder is missing", () => {
    expect(leftoversWithoutDatabase(databaseIn("other.sqlite-journal", "work.sqlite.bak"))).toBeUndefined();
    expect(leftoversWithoutDatabase(join(databaseIn(), "missing", "work.sqlite"))).toBeUndefined();
  });

  it.each(SQLITE_SIDE_FILE_SUFFIXES)("finds a %s left without its database", (suffix) => {
    expect(leftoversWithoutDatabase(databaseIn(`work.sqlite${suffix}`))).toBe("side-files");
  });

  it("finds a set a restore keeps aside or is putting in place", () => {
    expect(leftoversWithoutDatabase(databaseIn(`work.sqlite${KEPT_SET_MARK}20260101T000000Z-0a1b2c3d`))).toBe(
      "restore-set",
    );
    expect(leftoversWithoutDatabase(databaseIn(`work.sqlite${RESTORE_STAGING_MARK}`))).toBe("restore-set");
  });
});
