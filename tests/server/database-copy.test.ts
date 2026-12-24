import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "@work-intelligence/storage";
import { copyDatabaseConsistently, removeMadeDatabase } from "../../apps/server/src/database-copy.js";
import { databaseName, holdDatabaseName } from "../../packages/storage/src/database-open.js";
import { readFileIdentity } from "../../packages/shared/src/file-identity.js";

const directories: string[] = [];

function tempDir(): string {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-copy-")));
  directories.push(directory);
  return directory;
}

/** A real store database with one project, left in WAL mode with its last writes still in the `-wal` file. */
function createSource(directory: string): string {
  const path = join(directory, "source.sqlite");
  const store = new WorkIntelligenceStore(path);
  store.close();
  return path;
}

function fingerprint(path: string): { bytes: string; mtimeMs: number } {
  return { bytes: readFileSync(path).toString("base64"), mtimeMs: statSync(path).mtimeMs };
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("copyDatabaseConsistently", () => {
  // issue 677: the copy opens its source read-only, so a hot journal beside it is never undone by the copy.
  it("answers needs-recovery for a source with a hot journal and leaves both of its files as they were", async () => {
    const directory = tempDir();
    const source = createSource(directory);
    const writer = new DatabaseSync(source);
    writer.exec("PRAGMA journal_mode = DELETE");
    writer.close();
    const script = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(${JSON.stringify(source)});
      db.exec("PRAGMA cache_size = 2; BEGIN IMMEDIATE; CREATE TABLE junk (v BLOB)");
      db.exec("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000) INSERT INTO junk SELECT randomblob(600) FROM c");
      process.kill(process.pid, "SIGKILL");`;
    spawnSync(process.execPath, ["-e", script]);
    const file = readFileSync(source);
    const journal = readFileSync(`${source}-journal`);
    const target = join(directory, "local", "copy.sqlite");

    const result = await copyDatabaseConsistently(source, target);

    expect(result.status).toBe("needs-recovery");
    expect(readFileSync(source).equals(file)).toBe(true);
    expect(readFileSync(`${source}-journal`).equals(journal)).toBe(true);
    expect(existsSync(target)).toBe(false);
  }, 60_000);

  it("copies a database, reports the copy's identity and leaves the source untouched", async () => {
    const directory = tempDir();
    const source = createSource(directory);
    const before = fingerprint(source);
    const target = join(directory, "local", "copy.sqlite");

    const result = await copyDatabaseConsistently(source, target);

    expect(result.status).toBe("ok");
    expect(result.identity?.realPath).toBe(target);
    expect(result.identity?.lineageId).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(target).size).toBeGreaterThan(0);
    const copy = new DatabaseSync(target, { readOnly: true });
    expect((copy.prepare("PRAGMA quick_check").get() as { quick_check: string }).quick_check).toBe("ok");
    copy.close();
    expect(fingerprint(source)).toEqual(before);
  });

  it("includes a change that only lives in the -wal file of a database another connection keeps open", async () => {
    const directory = tempDir();
    const source = createSource(directory);
    const writer = new DatabaseSync(source);
    writer.exec(
      "PRAGMA wal_autocheckpoint = 0; CREATE TABLE copy_probe (value TEXT); INSERT INTO copy_probe VALUES ('wal-only')",
    );
    try {
      expect(statSync(`${source}-wal`).size).toBeGreaterThan(0);
      const target = join(directory, "copy.sqlite");

      expect((await copyDatabaseConsistently(source, target)).status).toBe("ok");

      const copy = new DatabaseSync(target, { readOnly: true });
      expect(copy.prepare("SELECT value FROM copy_probe").all()).toEqual([{ value: "wal-only" }]);
      copy.close();
    } finally {
      writer.close();
    }
  });

  it("copies a database that is older than this build without migrating either file", async () => {
    const directory = tempDir();
    const source = createSource(directory);
    const old = new DatabaseSync(source);
    old.exec("DELETE FROM schema_migrations WHERE version = (SELECT MAX(version) FROM schema_migrations)");
    old.close();
    const before = fingerprint(source);
    const target = join(directory, "copy.sqlite");

    const result = await copyDatabaseConsistently(source, target);

    expect(result.status).toBe("ok");
    const copy = new DatabaseSync(target, { readOnly: true });
    const versions = (copy.prepare("SELECT COUNT(*) AS total FROM schema_migrations").get() as { total: number }).total;
    const original = new DatabaseSync(source, { readOnly: true });
    expect(versions).toBe(
      (original.prepare("SELECT COUNT(*) AS total FROM schema_migrations").get() as { total: number }).total,
    );
    copy.close();
    original.close();
    expect(fingerprint(source)).toEqual(before);
  });

  it("never overwrites: an existing target (even a dangling symlink) is target-exists and stays as it was", async () => {
    const directory = tempDir();
    const source = createSource(directory);
    const target = join(directory, "taken.sqlite");
    writeFileSync(target, "someone else's file");
    const link = join(directory, "dangling.sqlite");
    symlinkSync(join(directory, "nowhere"), link);

    expect((await copyDatabaseConsistently(source, target)).status).toBe("target-exists");
    expect((await copyDatabaseConsistently(source, link)).status).toBe("target-exists");
    expect(readFileSync(target, "utf8")).toBe("someone else's file");
  });

  it("answers failed for a source that is missing, and for one that is not a database", async () => {
    const directory = tempDir();
    const target = join(directory, "copy.sqlite");
    expect((await copyDatabaseConsistently(join(directory, "missing.sqlite"), target)).status).toBe("failed");
    const notDatabase = join(directory, "text.sqlite");
    writeFileSync(notDatabase, "not a database at all, just some text".repeat(40));
    expect((await copyDatabaseConsistently(notDatabase, target)).status).toBe("failed");
    expect(existsSync(target)).toBe(false);
  });

  it("answers integrity-failed and publishes nothing when the staged copy fails its check", async () => {
    const directory = tempDir();
    const source = createSource(directory);
    const target = join(directory, "copy.sqlite");

    const result = await copyDatabaseConsistently(source, target, {
      verifySnapshot: () => {
        throw new Error("The snapshot failed its integrity check: *** in database main ***");
      },
    });

    expect(result).toEqual({ status: "integrity-failed", detail: "the copy failed its integrity check" });
    expect(existsSync(target)).toBe(false);
  });

  it("answers no-space for a full disk, from an errno or from SQLite", async () => {
    const directory = tempDir();
    const source = createSource(directory);
    const full = (error: unknown) => ({
      verifySnapshot: () => {
        throw error;
      },
    });

    const errno = Object.assign(new Error("write failed"), { code: "ENOSPC" });
    expect((await copyDatabaseConsistently(source, join(directory, "a.sqlite"), full(errno))).status).toBe("no-space");
    const sqlite = Object.assign(new Error("database or disk is full"), { errcode: 13 });
    expect((await copyDatabaseConsistently(source, join(directory, "b.sqlite"), full(sqlite))).status).toBe("no-space");
    const message = new Error("database or disk is full");
    expect((await copyDatabaseConsistently(source, join(directory, "c.sqlite"), full(message))).status).toBe(
      "no-space",
    );
  });

  it("answers failed with a fixed detail for an unexpected error, never the error text", async () => {
    const directory = tempDir();
    const source = createSource(directory);
    const result = await copyDatabaseConsistently(source, join(directory, "d.sqlite"), {
      verifySnapshot: () => {
        throw new Error(`secret detail at ${directory}`);
      },
    });
    expect(result).toEqual({ status: "failed", detail: "the copy could not be made" });
  });

  it("answers failed when the target folder cannot be created", async () => {
    const directory = tempDir();
    const source = createSource(directory);
    const blocker = join(directory, "blocker");
    writeFileSync(blocker, "a file where a folder is needed");
    expect((await copyDatabaseConsistently(source, join(blocker, "inside", "copy.sqlite"))).status).toBe("failed");
    mkdirSync(join(directory, "ok"));
  });
});

describe("removeMadeDatabase (#659 M-r2: the App's cleanup, in the child, under the name lock)", () => {
  function identityOf(path: string) {
    const located = readFileIdentity(path);
    if (!located.ok) throw new Error("synthetic file unreadable");
    return { ...located.identity, lineageId: null };
  }

  it("removes the file it made and then its side files", () => {
    const directory = tempDir();
    const path = join(directory, "work.sqlite");
    for (const suffix of ["", "-wal", "-shm", "-journal"]) writeFileSync(`${path}${suffix}`, "x");
    expect(removeMadeDatabase(path, identityOf(path))).toBe("removed");
    for (const suffix of ["", "-wal", "-shm", "-journal"]) expect(existsSync(`${path}${suffix}`)).toBe(false);
    expect(existsSync(`${path}.name-lock`)).toBe(true);
  });

  it("keeps another file at the name, and answers absent when the file is gone", () => {
    const directory = tempDir();
    const path = join(directory, "work.sqlite");
    writeFileSync(path, "created");
    const made = identityOf(path);
    rmSync(path);
    expect(removeMadeDatabase(path, made)).toBe("absent");
    writeFileSync(join(directory, "filler.bin"), "keeps the old inode busy");
    writeFileSync(path, "someone else's");
    const now = identityOf(path);
    const stale = { ...made, fileId: now.fileId && { device: now.fileId.device, inode: `${now.fileId.inode}0` } };
    expect(removeMadeDatabase(path, stale)).toBe("kept");
    expect(readFileSync(path, "utf8")).toBe("someone else's");
  });

  it("keeps everything while another holds the name", () => {
    const directory = tempDir();
    const path = join(directory, "work.sqlite");
    writeFileSync(path, "x");
    writeFileSync(`${path}-wal`, "x");
    const made = identityOf(path);
    const held = holdDatabaseName(databaseName(path), 0, () => removeMadeDatabase(path, made));
    expect(held).toEqual({ done: "kept" });
    expect(existsSync(path)).toBe(true);
    expect(removeMadeDatabase(path, made)).toBe("removed");
    expect(existsSync(`${path}-wal`)).toBe(false);
  });

  it("keeps a file when either side has no file number: nothing says it is the one made", () => {
    const directory = tempDir();
    const path = join(directory, "work.sqlite");
    writeFileSync(path, "x");
    expect(removeMadeDatabase(path, { ...identityOf(path), fileId: null })).toBe("kept");
    expect(existsSync(path)).toBe(true);
  });
});
