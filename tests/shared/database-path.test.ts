import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertNotDriveRelativePath,
  databaseName,
  isBackupFileName,
  isDriveRelativePath,
  isReservedName,
  resolveDatabasePath,
  isOwnStagingDirectory,
  isStagingDirectoryName,
  stagingDirectoryInUse,
  stagingDirectoryNameFor,
} from "../../packages/shared/src/database-path.js";
import type * as processStart from "../../packages/shared/src/process-start.js";

// The rule, not the system: a busy machine may not say in time when a process started, and it then counts as in use
// (process-start.test.ts). Linux reads that from a file, with no limit to run into.
vi.mock("../../packages/shared/src/process-start.js", async (importOriginal) => {
  const real = await importOriginal<typeof processStart>();
  const told = process.platform === "win32" ? "1798390219" : "2026-12-27 16:50:19";
  return { ...real, isProcessFrom: (id: number, start: number) => real.isProcessFrom(id, start, () => told) };
});

const posixOptions = {
  baseDirectory: "/fixture/repo",
  fallback: "/fixture/repo/data/synthetic.sqlite",
  platform: "linux" as const,
};
const win32Options = {
  baseDirectory: "C:\\fixture\\repo",
  fallback: "C:\\fixture\\repo\\data\\synthetic.sqlite",
  platform: "win32" as const,
};

describe("resolveDatabasePath", () => {
  it("falls back when the value is missing or blank", () => {
    expect(resolveDatabasePath(undefined, posixOptions)).toBe(posixOptions.fallback);
    expect(resolveDatabasePath("   ", posixOptions)).toBe(posixOptions.fallback);
  });

  it("keeps :memory: untouched", () => {
    expect(resolveDatabasePath(" :memory: ", posixOptions)).toBe(":memory:");
    expect(resolveDatabasePath(":memory:", win32Options)).toBe(":memory:");
  });

  it("resolves relative paths from the base directory", () => {
    expect(resolveDatabasePath("data/a.sqlite", posixOptions)).toBe(posix.resolve("/fixture/repo", "data/a.sqlite"));
    expect(resolveDatabasePath("..\\a.sqlite", win32Options)).toBe(win32.resolve("C:\\fixture\\repo", "..\\a.sqlite"));
  });

  it("normalizes absolute paths", () => {
    expect(resolveDatabasePath(" /other/./dir/../a.sqlite ", posixOptions)).toBe("/other/a.sqlite");
    expect(resolveDatabasePath("D:/other/dir/../a.sqlite", win32Options)).toBe("D:\\other\\a.sqlite");
    expect(resolveDatabasePath("D:\\other\\a.sqlite", win32Options)).toBe("D:\\other\\a.sqlite");
  });

  it("rejects drive-relative paths on win32 and names the original value", () => {
    expect(() => resolveDatabasePath("C:Usersfixturedata.sqlite", win32Options)).toThrow(
      /C:Usersfixturedata\.sqlite.*磁碟相對路徑.*正斜線/,
    );
    expect(() => resolveDatabasePath("c:data.sqlite", win32Options)).toThrow("磁碟相對路徑");
  });

  it("treats the same text as an ordinary relative file name on posix", () => {
    expect(resolveDatabasePath("C:data.sqlite", posixOptions)).toBe(posix.resolve("/fixture/repo", "C:data.sqlite"));
  });
});

describe("drive-relative detection", () => {
  it("only flags a drive letter that is not followed by a separator", () => {
    expect(isDriveRelativePath("C:foo", "win32")).toBe(true);
    expect(isDriveRelativePath("C:", "win32")).toBe(true);
    expect(isDriveRelativePath("C:\\foo", "win32")).toBe(false);
    expect(isDriveRelativePath("C:/foo", "win32")).toBe(false);
    expect(isDriveRelativePath("foo:bar", "win32")).toBe(false);
    expect(isDriveRelativePath("C:foo", "darwin")).toBe(false);
  });

  it("assert helper throws only for the drive-relative form", () => {
    expect(() => assertNotDriveRelativePath("C:foo", "win32")).toThrow("磁碟相對路徑");
    expect(() => assertNotDriveRelativePath("C:/foo", "win32")).not.toThrow();
  });
});

// #659 M-r2: the names the name-lock scheme reads, by their closed forms.
describe("names beside a database", () => {
  it("reads the owner of a staging directory from its name and nothing else", () => {
    const id = "0badc0de-0000-4000-8000-000000000001";
    const asked: number[] = [];
    const inUse = (name: string) => stagingDirectoryInUse(name, (processId) => asked.push(processId) > 0);
    expect(inUse(`.wi-4242-${id}.tmp`)).toBe(true);
    expect(asked).toEqual([4242]);
    // Not staging directories: no id, another prefix, a pid of 0, one past the safe integers.
    for (const name of [
      ".wi-4242.tmp",
      `wi-4242-${id}.tmp`,
      `.wi-0-${id}.tmp`,
      `.wi-0-77-${id}.tmp`,
      `.wi-9007199254740992-${id}.tmp`,
    ]) {
      expect(isStagingDirectoryName(name), name).toBe(false);
      expect(inUse(name), name).toBe(false);
    }
    expect(asked).toEqual([4242]);
  });

  it("tells the process that made a staging directory from a later one with the same id", () => {
    const own = stagingDirectoryNameFor("0badc0de000040008000000000000001");
    const alive = () => true;
    expect(isStagingDirectoryName(own)).toBe(true);
    expect(isOwnStagingDirectory(own)).toBe(true);
    expect(stagingDirectoryInUse(own, alive)).toBe(true);

    // What an earlier holder of this process's id left, and what the parent's id left before the parent had it.
    for (const processId of [process.pid, process.ppid]) {
      const left = `.wi-${processId}-1-0badc0de-0000-4000-8000-000000000001.tmp`;
      expect(isOwnStagingDirectory(left)).toBe(false);
      expect(stagingDirectoryInUse(left, alive)).toBe(false);
      // A name of an earlier version does not say when its process started: the id alone decides.
      const unknown = `.wi-${processId}-0badc0de-0000-4000-8000-000000000001.tmp`;
      expect(stagingDirectoryInUse(unknown, alive)).toBe(true);
    }
  });

  it("reserves the lock file, side files, kept sets and the old staging name, not the database itself", () => {
    for (const name of [
      "work.sqlite.name-lock",
      "work.sqlite-journal",
      "work.sqlite-wal",
      "work.sqlite-shm",
      "work.sqlite.replaced-20261210T000000Z-0badc0de.leaving",
      "work.sqlite.restoring",
    ])
      expect(isReservedName(`/synthetic/data/${name}`), name).toBe(true);
    expect(isReservedName("/synthetic/data/work.sqlite")).toBe(false);
    expect(isReservedName("/synthetic/data/name-lock-notes.sqlite")).toBe(false);
  });

  it("knows a backup name by a split at any dash, whatever the database stem", () => {
    expect(isBackupFileName("work-automatic-20260101T000000Z.sqlite")).toBe(true);
    expect(isBackupFileName("my-work-db-pre-migration-v46-20260101T000000Z.sqlite")).toBe(true);
    expect(isBackupFileName("work-automatic-20260101T000000Z.db")).toBe(false);
    expect(isBackupFileName("work-notes.sqlite")).toBe(false);
    expect(isBackupFileName("work-automatic-yesterday.sqlite")).toBe(false);
  });
});

// Making symbolic links needs a right on Windows. How the name decides a lock and a restore is in
// tests/storage/database-name-links.test.ts.
describe.skipIf(process.platform === "win32")("databaseName", () => {
  let root = "";

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = "";
  });

  function sandbox(): string {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-name-")));
    return root;
  }

  it("returns a path that is not a link, or where nothing is, as it is", () => {
    const at = sandbox();
    expect(databaseName(at)).toBe(at);
    expect(databaseName(join(at, "none", "work.sqlite"))).toBe(join(at, "none", "work.sqlite"));
  });

  it("follows a chain of links to a file that does not exist, `..` leaving the real folder", () => {
    const at = sandbox();
    mkdirSync(join(at, "deep", "folder"), { recursive: true });
    symlinkSync(join(at, "deep", "folder"), join(at, "shortcut"));
    symlinkSync(join("..", "data.sqlite"), join(at, "deep", "folder", "work.sqlite"));
    symlinkSync(join("shortcut", "work.sqlite"), join(at, "alias.sqlite"));
    expect(databaseName(join(at, "alias.sqlite"))).toBe(join(at, "deep", "data.sqlite"));
  });

  it("refuses a loop of links", () => {
    const at = sandbox();
    symlinkSync("b.sqlite", join(at, "a.sqlite"));
    symlinkSync("a.sqlite", join(at, "b.sqlite"));
    expect(() => databaseName(join(at, "a.sqlite"))).toThrow(expect.objectContaining({ code: "ELOOP" }));
  });
});
