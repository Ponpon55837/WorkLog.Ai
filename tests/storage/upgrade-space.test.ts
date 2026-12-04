import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  DatabaseInitializationError,
  initializeWorkIntelligenceDatabase,
} from "../../packages/storage/src/database-initialization.js";
import { backupSpaceShortfall } from "../../packages/storage/src/upgrade-space.js";
import { createOldSchemaDatabase, DEFAULT_OLD_SCHEMA_VERSION } from "../helpers/migration-interruption.js";

const MiB = 1024 * 1024;
const MARGIN = 64 * MiB;
const roots: string[] = [];
const mounts: string[] = [];

afterEach(() => {
  for (const mount of mounts.splice(0)) unmount(mount);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function oldFile(root = mkdtempSync(join(tmpdir(), "wi-upgrade-space-"))) {
  roots.push(root);
  const databasePath = join(root, "work.sqlite");
  createOldSchemaDatabase(databasePath, join(root, "orchard"));
  return { root, databasePath, backupDirectory: join(root, "backups") };
}

function version(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("SELECT max(version) AS v FROM schema_migrations").get() as { v: number }).v;
  } finally {
    db.close();
  }
}

function committedBytes(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const read = (pragma: string) => Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get()!)[0]);
    return (read("page_count") - read("freelist_count")) * read("page_size");
  } finally {
    db.close();
  }
}

function initializeError(
  databasePath: string,
  backupDirectory: string,
  prepare: (db: DatabaseSync) => void = () => {},
) {
  const db = new DatabaseSync(databasePath);
  try {
    prepare(db);
    initializeWorkIntelligenceDatabase(db, databasePath, { directory: backupDirectory });
    return undefined;
  } catch (error) {
    return error;
  } finally {
    db.close();
  }
}

// A transaction that writes `megabytes` into the WAL and is killed before COMMIT, as an upgrade ended by QuitFlow's
// forced exit leaves it: the WAL stays on disk, its frames never committed.
async function leaveUncommittedWal(path: string, megabytes: number): Promise<void> {
  const script = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(path)});
    db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
    db.exec("BEGIN IMMEDIATE; CREATE TABLE ballast(b BLOB)");
    const insert = db.prepare("INSERT INTO ballast VALUES (randomblob(1048576))");
    for (let i = 0; i < ${megabytes}; i++) insert.run();
    process.stdout.write("mid\\n");
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolveMid) =>
    child.stdout.on("data", (chunk) => String(chunk).includes("mid") && resolveMid()),
  );
  child.kill("SIGKILL");
  await new Promise((resolveExit) => child.on("exit", resolveExit));
}

function tryMount(size: string): string | undefined {
  const directory = mkdtempSync(join(tmpdir(), "wi-full-disk-"));
  roots.push(directory);
  const sudo = process.getuid?.() === 0 ? [] : ["sudo", "-n"];
  try {
    const [command, ...args] = [...sudo, "mount", "-t", "tmpfs", "-o", `size=${size}`, "tmpfs", directory];
    execFileSync(command!, args, { stdio: "ignore" });
    mounts.push(directory);
    if (sudo.length > 0) execFileSync("sudo", ["-n", "chmod", "777", directory], { stdio: "ignore" });
    return directory;
  } catch {
    return undefined;
  }
}

function unmount(directory: string): void {
  const sudo = process.getuid?.() === 0 ? [] : ["sudo", "-n"];
  const [command, ...args] = [...sudo, "umount", directory];
  try {
    execFileSync(command!, args, { stdio: "ignore" });
  } catch {
    // Left for the runner to clean up.
  }
}

const canMountTmpfs = process.platform === "linux" && tryMount("1m") !== undefined;

describe("the free space checked before an upgrade (B32 round 3)", () => {
  it("asks only for the backup copy plus a fixed margin, on the backup folder's volume", () => {
    const { databasePath, backupDirectory } = oldFile();
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const backup = committedBytes(databasePath);
      expect(backupSpaceShortfall(db, backupDirectory, () => backup + MARGIN - 1)).toEqual({
        neededBytes: backup + MARGIN,
        freeBytes: backup + MARGIN - 1,
      });
      expect(backupSpaceShortfall(db, backupDirectory, () => backup + MARGIN)).toBeUndefined();
      expect(backupSpaceShortfall(db, backupDirectory, () => undefined)).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("does not count the WAL an interrupted upgrade left behind (MF-1)", async () => {
    const { databasePath, backupDirectory } = oldFile();
    const read = () => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return backupSpaceShortfall(db, backupDirectory, () => 0)!.neededBytes;
      } finally {
        db.close();
      }
    };
    const clean = read();
    await leaveUncommittedWal(databasePath, 24);
    expect(statSync(`${databasePath}-wal`).size).toBeGreaterThan(20 * MiB);
    // Round 2 counted the leftover WAL twice (the WAL peak and the backup): +48 MiB here, +56% at the red team's size.
    expect(read()).toBe(clean);
  });

  it("refuses before the backup and before any change when the backup cannot fit", () => {
    const { databasePath, backupDirectory } = oldFile();
    const before = readFileSync(databasePath);
    const db = new DatabaseSync(databasePath);
    let thrown: unknown;
    try {
      initializeWorkIntelligenceDatabase(db, databasePath, { directory: backupDirectory }, { freeBytes: () => MiB });
    } catch (error) {
      thrown = error;
    } finally {
      db.close();
    }
    expect(thrown).toBeInstanceOf(DatabaseInitializationError);
    expect((thrown as DatabaseInitializationError).code).toBe("DATABASE_DISK_FULL");
    expect((thrown as Error).message).toContain("尚未修改資料庫");
    expect(readFileSync(databasePath).equals(before)).toBe(true);
    expect(version(databasePath)).toBe(DEFAULT_OLD_SCHEMA_VERSION);
    mkdirSync(backupDirectory, { recursive: true });
    expect(readdirSync(backupDirectory)).toEqual([]);
  });

  it("runs the upgrade when only the backup fits, however little room the WAL would have", () => {
    const { databasePath, backupDirectory } = oldFile();
    const db = new DatabaseSync(databasePath);
    try {
      const backup = committedBytes(databasePath);
      initializeWorkIntelligenceDatabase(
        db,
        databasePath,
        { directory: backupDirectory },
        { freeBytes: () => backup + MARGIN },
      );
    } finally {
      db.close();
    }
    expect(version(databasePath)).toBeGreaterThan(DEFAULT_OLD_SCHEMA_VERSION);
    expect(readdirSync(backupDirectory)).toHaveLength(1);
  });
});

describe("a disk that fills during the upgrade's transaction (B32 round 3)", () => {
  function expectRolledBack(databasePath: string, before: Buffer, thrown: unknown): void {
    expect(thrown).toBeInstanceOf(DatabaseInitializationError);
    expect((thrown as DatabaseInitializationError).code).toBe("DATABASE_DISK_FULL");
    expect((thrown as Error).message).toContain("更新已整個取消");
    // Not committed: the main file is the same bytes and still holds the old version.
    expect(readFileSync(databasePath).equals(before)).toBe(true);
    expect(version(databasePath)).toBe(DEFAULT_OLD_SCHEMA_VERSION);
  }

  it("SQLITE_FULL from the page limit rolls the whole upgrade back", () => {
    const { databasePath, backupDirectory } = oldFile();
    // No free pages left, so the migration has to grow the file past the limit.
    const compact = new DatabaseSync(databasePath);
    compact.exec("VACUUM");
    compact.close();
    const before = readFileSync(databasePath);
    const thrown = initializeError(databasePath, backupDirectory, (db) => {
      const { page_count: pages } = db.prepare("PRAGMA page_count").get() as { page_count: number };
      db.exec(`PRAGMA max_page_count = ${pages}`);
    });
    expectRolledBack(databasePath, before, thrown);
    // The next attempt, with the room, upgrades the same file.
    expect(initializeError(databasePath, backupDirectory)).toBeUndefined();
    expect(version(databasePath)).toBeGreaterThan(DEFAULT_OLD_SCHEMA_VERSION);
  });

  it.skipIf(!canMountTmpfs)(
    "a real full file system: the WAL write fails, the upgrade rolls back and says how far it got",
    () => {
      const disk = tryMount("4m")!;
      mkdirSync(join(disk, "data"));
      const { databasePath } = oldFile(join(disk, "data"));
      const backupDirectory = join(mkdtempSync(join(tmpdir(), "wi-full-disk-backups-")), "backups");
      roots.push(backupDirectory);
      const before = readFileSync(databasePath);
      // Leave the -shm room and a little more, far less than the upgrade's WAL.
      const free = Number(execFileSync("df", ["--output=avail", "-B1", disk]).toString().trim().split("\n").pop());
      writeFileSync(join(disk, "filler"), Buffer.alloc(Math.max(0, free - 96 * 1024)));
      const thrown = initializeError(databasePath, backupDirectory);
      expectRolledBack(databasePath, before, thrown);
      expect((thrown as Error).message).toMatch(/暫存寫到約 [\d.]+ GiB 時磁碟已滿/);
      expect(readdirSync(backupDirectory)).toHaveLength(1);
    },
  );
});
