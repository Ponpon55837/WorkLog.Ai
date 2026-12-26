import {
  appendFileSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  haveSamePages,
  isSealedCopyOf,
  readBackupSource,
  sealBackup,
} from "../../packages/storage/src/backup-source.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A database in `mode`, and a copy of it made as a backup is. */
function copied(mode = "DELETE") {
  const root = mkdtempSync(join(tmpdir(), "backup-source-"));
  directories.push(root);
  const path = join(root, "live.sqlite");
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = ${mode}; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('one')`);
  const copy = join(root, "copy.sqlite");
  db.prepare("VACUUM INTO ?").run(copy);
  return { root, db, copy };
}

function withFile<T>(path: string, read: (fd: number) => T): T {
  const fd = openSync(path, "r");
  try {
    return read(fd);
  } finally {
    closeSync(fd);
  }
}

describe("the state a pre-upgrade backup copies (#676)", () => {
  it("is named by the pages the connection reads, the ones only in the WAL included", () => {
    const { db } = copied("WAL");
    const before = readBackupSource(db);
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    expect(readBackupSource(db)).toBe(before);
    db.exec("UPDATE t SET v = 'two'");
    expect(readBackupSource(db)).not.toBe(before);
    db.close();
  });

  it("has no name when the connection cannot hand the pages over", () => {
    const { db } = copied();
    db.close();
    expect(readBackupSource(db)).toBeUndefined();
  });

  it("is carried by the copy, which SQLite reads as before and a copy of it drops", () => {
    const { db, copy, root } = copied();
    const source = readBackupSource(db)!;
    db.close();
    const pages = readFileSync(copy);
    sealBackup(copy, source);
    expect(readFileSync(copy).subarray(0, pages.length)).toEqual(pages);
    expect(withFile(copy, (fd) => isSealedCopyOf(fd, source))).toBe(true);
    const sealed = new DatabaseSync(copy, { readOnly: true });
    expect(sealed.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    const again = join(root, "again.sqlite");
    sealed.prepare("VACUUM INTO ?").run(again);
    sealed.close();
    // A copy of the sealed file is as long as its pages: the seal is not carried on.
    expect(readFileSync(again)).toHaveLength(pages.length);
  });

  it.each([
    ["no seal", (file: string, length: number) => truncateSync(file, length)],
    ["cut inside its pages", (file: string) => truncateSync(file, 500)],
    ["emptied", (file: string) => truncateSync(file, 0)],
    ["something after the seal", (file: string) => appendFileSync(file, "x")],
    [
      "one letter of a page changed",
      (file: string) => {
        const bytes = readFileSync(file);
        bytes[bytes.lastIndexOf("one")]! ^= 1;
        writeFileSync(file, bytes);
      },
    ],
  ])("is not shown by a copy with %s", (_name, damage) => {
    const { db, copy } = copied();
    const source = readBackupSource(db)!;
    db.close();
    const length = readFileSync(copy).length;
    sealBackup(copy, source);
    damage(copy, length);
    expect(withFile(copy, (fd) => isSealedCopyOf(fd, source))).toBe(false);
  });

  it("is not shown for another state, and two copies of one state have the same pages sealed or not", () => {
    const { db, copy, root } = copied();
    const source = readBackupSource(db)!;
    const twin = join(root, "twin.sqlite");
    db.prepare("VACUUM INTO ?").run(twin);
    sealBackup(copy, source);
    expect(withFile(copy, (fd) => isSealedCopyOf(fd, "0".repeat(64)))).toBe(false);
    expect(withFile(copy, (left) => withFile(twin, (right) => haveSamePages(left, right)))).toBe(true);
    db.exec("UPDATE t SET v = 'two'");
    const changed = join(root, "changed.sqlite");
    db.prepare("VACUUM INTO ?").run(changed);
    db.close();
    expect(withFile(copy, (left) => withFile(changed, (right) => haveSamePages(left, right)))).toBe(false);
  });
});
