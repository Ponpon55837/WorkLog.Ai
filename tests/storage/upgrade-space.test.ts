import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseInitializationError } from "../../packages/storage/src/database-connection.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import {
  journalBytesFor,
  planUpgradeSpace,
  SYSTEM_DISK,
  UPGRADE_HEADROOM_BYTES,
  type UpgradeDisk,
} from "../../packages/storage/src/upgrade-space.js";
import { backupDatabaseBeforeMigration } from "../../packages/storage/src/backup.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { INTERRUPTED_UPGRADE_FROM } from "../helpers/schema-versions.js";

const MiB = 1024 * 1024;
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

/** The file's pages as the upgrade reads them: the backup's bytes, the page count and size. */
function pagesOf(path: string): { backup: number; pages: number; pageSize: number } {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const read = (pragma: string) => Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get()!)[0]);
    return {
      backup: (read("page_count") - read("freelist_count")) * read("page_size"),
      pages: read("page_count"),
      pageSize: read("page_size"),
    };
  } finally {
    db.close();
  }
}

/** A disk of two volumes: the database's folder on "db", every other folder on "backup" unless `oneVolume`. */
function disk(databaseFree: number | undefined, backupFree: number | undefined, oneVolume = false): UpgradeDisk {
  return {
    free: (directory) => (directory.endsWith("backups") && !oneVolume ? backupFree : databaseFree),
    volume: (directory) => (directory.endsWith("backups") && !oneVolume ? "backup" : "db"),
  };
}

function plan(path: string, backupDirectory: string, upgradeDisk: UpgradeDisk) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return planUpgradeSpace(db, path, backupDirectory, upgradeDisk);
  } finally {
    db.close();
  }
}

function freeOn(directory: string): number {
  return Number(execFileSync("df", ["--output=avail", "-B1", directory]).toString().trim().split("\n").pop());
}

function sqliteFiles(directory: string): string[] {
  try {
    return readdirSync(directory).filter((name) => name.endsWith(".sqlite"));
  } catch {
    return [];
  }
}

function initializeError(databasePath: string, backupDirectory: string, upgradeDisk?: UpgradeDisk) {
  const db = new DatabaseSync(databasePath);
  try {
    initializeWorkIntelligenceDatabase(
      db,
      databasePath,
      { directory: backupDirectory },
      upgradeDisk ? { disk: upgradeDisk } : {},
    );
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

const H = UPGRADE_HEADROOM_BYTES;

describe("the free space an upgrade needs, from the file's pages (B32 round 4, MF-A)", () => {
  it("one volume: the backup, the WAL of rewriting every page and the headroom, added up", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize } = pagesOf(databasePath);
    const needed = backup + journalBytesFor(pages, pages, pageSize) + H;
    expect(plan(databasePath, backupDirectory, disk(needed - 1, undefined, true))).toEqual({
      fits: false,
      shortfall: { neededBytes: needed, freeBytes: needed - 1, backupBytes: backup, databaseVolume: true },
    });
    const fits = plan(databasePath, backupDirectory, disk(needed, undefined, true));
    expect(fits).toMatchObject({ fits: true, backupBytes: backup });
    // With exactly that room the transaction may not grow the file at all.
    expect(fits.fits && fits.maxPageCount).toBe(pages);
  });

  it("two volumes: the backup on the backup folder's, the WAL on the database's, each with its own headroom", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize } = pagesOf(databasePath);
    const journal = journalBytesFor(pages, pages, pageSize);
    expect(plan(databasePath, backupDirectory, disk(journal + H, backup + H - 1))).toEqual({
      fits: false,
      shortfall: { neededBytes: backup + H, freeBytes: backup + H - 1, backupBytes: backup, databaseVolume: false },
    });
    expect(plan(databasePath, backupDirectory, disk(journal + H, backup + H))).toMatchObject({ fits: true });
  });

  // MF-A (4): round 3 checked only the backup folder's volume, so a database on a nearly full disk with its backups on
  // another one ran the upgrade and filled the database's disk with the WAL.
  it("checks the database's own volume when the backups go elsewhere", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { pages, pageSize } = pagesOf(databasePath);
    const journal = journalBytesFor(pages, pages, pageSize);
    expect(plan(databasePath, backupDirectory, disk(journal + H - 1, 1024 * MiB))).toMatchObject({
      fits: false,
      shortfall: { databaseVolume: true, backupBytes: 0, neededBytes: journal + H },
    });
  });

  it("caps the page count at the most whose WAL, index and growth fit in the room left", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize } = pagesOf(databasePath);
    const room = journalBytesFor(pages + 40, pages, pageSize) + 100;
    const result = plan(databasePath, backupDirectory, disk(backup + room + H, undefined, true));
    expect(result).toMatchObject({ fits: true, maxPageCount: pages + 40 });
    expect(journalBytesFor(pages + 41, pages, pageSize)).toBeGreaterThan(room);
  });

  it("runs uncapped when a volume cannot say how much is free", () => {
    const { databasePath, backupDirectory } = oldFile();
    expect(plan(databasePath, backupDirectory, disk(undefined, undefined))).toMatchObject({
      fits: true,
      maxPageCount: undefined,
    });
  });

  it("does not count the WAL an interrupted upgrade left behind (MF-1)", async () => {
    const { databasePath, backupDirectory } = oldFile();
    const needed = () => {
      const result = plan(databasePath, backupDirectory, disk(0, 0, true));
      return result.fits ? 0 : result.shortfall.neededBytes;
    };
    const clean = needed();
    await leaveUncommittedWal(databasePath, 24);
    expect(statSync(`${databasePath}-wal`).size).toBeGreaterThan(20 * MiB);
    expect(needed()).toBe(clean);
  });

  it("refuses before the backup and before any change, naming what the user has to free", () => {
    const { databasePath, backupDirectory } = oldFile();
    const before = readFileSync(databasePath);
    const thrown = initializeError(databasePath, backupDirectory, disk(MiB, MiB, true));
    expect(thrown).toBeInstanceOf(DatabaseInitializationError);
    expect((thrown as DatabaseInitializationError).code).toBe("DATABASE_DISK_FULL");
    expect((thrown as Error).message).toContain("尚未修改資料庫");
    expect((thrown as Error).message).toMatch(/再釋放約 [\d.]+ GiB/);
    expect(readFileSync(databasePath).equals(before)).toBe(true);
    expect(version(databasePath)).toBe(INTERRUPTED_UPGRADE_FROM);
    expect(sqliteFiles(backupDirectory)).toEqual([]);
  });
});

describe("a failed upgrade gives back the space it took (B32 round 4, MF-A)", () => {
  function expectRolledBack(databasePath: string, before: Buffer, thrown: unknown): void {
    expect(thrown).toBeInstanceOf(DatabaseInitializationError);
    expect((thrown as DatabaseInitializationError).code).toBe("DATABASE_DISK_FULL");
    expect((thrown as Error).message).toContain("更新已整個取消");
    // Not committed: the main file is the same bytes and still holds the old version.
    expect(readFileSync(databasePath).equals(before)).toBe(true);
    expect(version(databasePath)).toBe(INTERRUPTED_UPGRADE_FROM);
  }

  /** Room for the backup and the WAL of the pages the file has, and for no page more. */
  function roomForNoGrowth(databasePath: string): UpgradeDisk {
    const { backup, pages, pageSize } = pagesOf(databasePath);
    return disk(backup + journalBytesFor(pages, pages, pageSize) + H, undefined, true);
  }

  it("a migration that needs more pages than the room allows stops at the cap, before the disk is full", () => {
    const { databasePath, backupDirectory } = oldFile();
    // No free pages left, so the migration has to grow the file past the cap.
    const compact = new DatabaseSync(databasePath);
    compact.exec("VACUUM");
    compact.close();
    // Two snapshots of earlier upgrades: the failed attempt must not prune either.
    const writer = new DatabaseSync(databasePath, { readOnly: true });
    const earlier = [46, 47].map((schema) =>
      backupDatabaseBeforeMigration(writer, databasePath, schema, { directory: backupDirectory }).keep(),
    );
    writer.close();
    const before = readFileSync(databasePath);

    const thrown = initializeError(databasePath, backupDirectory, roomForNoGrowth(databasePath));

    expectRolledBack(databasePath, before, thrown);
    expect((thrown as Error).message).toMatch(/刪除了這次寫出的更新前備份/);
    // The backup this attempt wrote is gone, the earlier ones are all there, and the WAL is empty.
    expect(sqliteFiles(backupDirectory).sort()).toEqual(earlier.map((backup) => backup.created.fileName).sort());
    expect(existsSync(`${databasePath}-wal`) ? statSync(`${databasePath}-wal`).size : 0).toBe(0);
    // The next attempt, with the room, upgrades the same file.
    expect(initializeError(databasePath, backupDirectory)).toBeUndefined();
    expect(version(databasePath)).toBeGreaterThan(INTERRUPTED_UPGRADE_FROM);
  });

  describe.skipIf(!canMountTmpfs)("on a real file system (Linux tmpfs)", () => {
    /** The file on a fresh tmpfs with `free` bytes left, its backups beside it (one volume). */
    function onFullDisk(leave: (paths: { databasePath: string }) => number, before?: (databasePath: string) => void) {
      const mount = tryMount("256m")!;
      mkdirSync(join(mount, "data"));
      const { databasePath, backupDirectory } = oldFile(join(mount, "data"));
      // No free pages left, so the migration has to grow the file.
      const compact = new DatabaseSync(databasePath);
      compact.exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
      compact.close();
      before?.(databasePath);
      const target = leave({ databasePath });
      writeFileSync(join(mount, "filler"), Buffer.alloc(Math.max(0, freeOn(mount) - target)));
      return { mount, databasePath, backupDirectory, before: readFileSync(databasePath) };
    }

    /** Room for the backup and the WAL of every page the file has, and a few pages more: less than the upgrade adds. */
    const tight = ({ databasePath }: { databasePath: string }) => {
      const { backup, pages, pageSize } = pagesOf(databasePath);
      return backup + journalBytesFor(pages, pages, pageSize) + H + 4 * pageSize;
    };

    it.each([
      ["no other connection", "none"],
      ["a read-only connection open and idle (a 1.7 MCP, the App's preview)", "idle"],
    ] as const)("the cap stops it, and the free space is back to what it was (%s)", (_label, reader) => {
      const { mount, databasePath, backupDirectory, before } = onFullDisk(tight);
      const other = reader === "idle" ? new DatabaseSync(databasePath, { readOnly: true }) : undefined;
      try {
        other?.prepare("SELECT count(*) FROM sessions").get();
        const freeBefore = freeOn(mount);
        const thrown = initializeError(databasePath, backupDirectory);
        expectRolledBack(databasePath, before, thrown);
        expect(freeOn(mount)).toBeGreaterThanOrEqual(freeBefore);
        expect(sqliteFiles(backupDirectory)).toEqual([]);
      } finally {
        other?.close();
      }
    });

    // A volume that over-reports its free space lets the write reach the real end of the disk: SQLite's own
    // SQLITE_FULL then rolls the upgrade back, and what it took is given back the same way.
    it("a disk that fills for real: rolled back, the WAL and the backup given back", () => {
      // Room for the backup and a little more, far less than the upgrade's WAL.
      const { mount, databasePath, backupDirectory, before } = onFullDisk(
        ({ databasePath: path }) => pagesOf(path).backup + 256 * 1024,
      );
      const freeBefore = freeOn(mount);
      const lying: UpgradeDisk = { free: () => 1024 ** 4, volume: SYSTEM_DISK.volume };
      const thrown = initializeError(databasePath, backupDirectory, lying);
      expectRolledBack(databasePath, before, thrown);
      expect(freeOn(mount)).toBeGreaterThanOrEqual(freeBefore);
      expect(sqliteFiles(backupDirectory)).toEqual([]);
    });

    // A reader inside a read transaction on the WAL keeps SQLite from emptying it. The message says so; the next
    // attempt after the reader has gone gives the space back before it checks it.
    it("a reader still reading: the WAL stays, the message says why, and the next attempt gives it back", () => {
      // A write another connection committed, still in the WAL (that connection stays open, so its close does not
      // checkpoint), and a reader whose snapshot reads it: SQLite cannot reset the WAL under that reader. Both are
      // there before the disk is filled, so the room left is measured with that WAL on disk.
      let writer: DatabaseSync | undefined;
      let reading: DatabaseSync | undefined;
      const { mount, databasePath, backupDirectory } = onFullDisk(tight, (path) => {
        writer = new DatabaseSync(path);
        reading = new DatabaseSync(path, { readOnly: true });
        writer.exec("UPDATE projects SET name = name || ' (renamed)'");
        expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
        reading.exec("BEGIN");
        reading.prepare("SELECT count(*) FROM sessions").get();
      });
      const freeBefore = freeOn(mount);
      let thrown: unknown;
      try {
        thrown = initializeError(databasePath, backupDirectory);
      } finally {
        // The writer goes first, while the reader still holds the WAL, and a read-only close cannot checkpoint: the
        // WAL is still there when the reader has gone, for the next attempt to give back.
        writer!.close();
        reading!.exec("COMMIT");
        reading!.close();
      }
      expect(statSync(`${databasePath}-wal`).size).toBeGreaterThan(0);
      expect((thrown as DatabaseInitializationError).code).toBe("DATABASE_DISK_FULL");
      expect((thrown as Error).message).toMatch(/還沒有歸還：還有其他程式/);
      expect(sqliteFiles(backupDirectory)).toEqual([]);
      expect(version(databasePath)).toBe(INTERRUPTED_UPGRADE_FROM);
      // The reader has gone: the next attempt empties the WAL before it measures, then is refused or capped again.
      const again = initializeError(databasePath, backupDirectory);
      expect((again as DatabaseInitializationError).code).toBe("DATABASE_DISK_FULL");
      expect(freeOn(mount)).toBeGreaterThanOrEqual(freeBefore);
      expect(existsSync(`${databasePath}-wal`) ? statSync(`${databasePath}-wal`).size : 0).toBe(0);
    });
  });
});
