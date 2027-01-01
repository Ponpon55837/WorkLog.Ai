import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseInitializationError } from "../../packages/storage/src/database-connection.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import {
  type BackupCopy,
  journalBytesFor,
  planUpgradeSpace,
  SYSTEM_DISK,
  temporaryBytesFor,
  UPGRADE_HEADROOM_BYTES,
  type UpgradeDisk,
} from "../../packages/storage/src/upgrade-space.js";
import { backupDatabaseBeforeMigration } from "../../packages/storage/src/backup.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { INTERRUPTED_UPGRADE_FROM } from "../helpers/schema-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const MiB = 1024 * 1024;
const roots: string[] = [];
const mounts: string[] = [];

afterEach(() => {
  for (const mount of mounts.splice(0)) unmount(mount);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function oldFile(root = makeTemporaryDirectory("wi-upgrade-space-")) {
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

/**
 * The file's pages as the upgrade reads them: the backup's bytes, the page count and size, and what SQLite's temporary
 * files may hold (twice the largest b-tree).
 */
function pagesOf(path: string): { backup: number; pages: number; pageSize: number; temporary: number } {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const read = (pragma: string) => Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get()!)[0]);
    return {
      backup: (read("page_count") - read("freelist_count")) * read("page_size"),
      pages: read("page_count"),
      pageSize: read("page_size"),
      temporary: temporaryBytesFor(db),
    };
  } finally {
    db.close();
  }
}

/**
 * A disk of up to three volumes: the backup folder on "backup" unless `oneVolume`, SQLite's temporary folder on
 * "temporary" when `temporaryFree` is given, every other folder on "db".
 */
function disk(
  databaseFree: number | undefined,
  backupFree: number | undefined,
  oneVolume = false,
  temporaryFree?: number,
): UpgradeDisk {
  const volume = (directory: string) =>
    directory.endsWith("backups") && !oneVolume
      ? "backup"
      : directory.endsWith("sqlite-temporary") && temporaryFree !== undefined
        ? "temporary"
        : "db";
  return {
    free: (directory) => ({ backup: backupFree, temporary: temporaryFree, db: databaseFree })[volume(directory)],
    volume,
    temporaryDirectory: () => "/sqlite-temporary",
  };
}

/** The bytes in `directory`, a staging folder's included. */
function bytesIn(directory: string): number {
  if (!existsSync(directory)) return 0;
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size, 0);
}

/** `upgradeDisk`, with what the backup folder takes from now on off the free space of its volume, as on a real disk. */
function filling(upgradeDisk: UpgradeDisk, backupDirectory: string): UpgradeDisk {
  const before = bytesIn(backupDirectory);
  const backupVolume = upgradeDisk.volume(backupDirectory);
  return {
    ...upgradeDisk,
    free(directory) {
      const free = upgradeDisk.free(directory);
      if (free === undefined || upgradeDisk.volume(directory) !== backupVolume) return free;
      return free - (bytesIn(backupDirectory) - before);
    },
  };
}

function plan(path: string, backupDirectory: string, upgradeDisk: UpgradeDisk, copy?: BackupCopy) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return planUpgradeSpace(db, path, backupDirectory, upgradeDisk, copy);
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
  const directory = makeTemporaryDirectory("wi-full-disk-");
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
  // MF-C (B32 round 5): SQLite's temporary folder is on the database's volume by default on macOS and Windows; what
  // index builds write there is outside `max_page_count`, so it is counted before the upgrade and left out of the room.
  it("one volume: the backup, SQLite's temporary files, the WAL of rewriting every page and the headroom, added up", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize, temporary } = pagesOf(databasePath);
    expect(temporary).toBeGreaterThan(0);
    const needed = backup + temporary + journalBytesFor(pages, pages, pageSize) + H;
    expect(plan(databasePath, backupDirectory, disk(needed - 1, undefined, true))).toEqual({
      fits: false,
      shortfall: {
        neededBytes: needed,
        freeBytes: needed - 1,
        backupBytes: backup,
        temporaryBytes: temporary,
        volume: "database",
        directory: dirname(databasePath),
      },
    });
    const fits = plan(databasePath, backupDirectory, disk(needed, undefined, true));
    expect(fits).toMatchObject({ fits: true, backupBytes: backup });
    // With exactly that room the transaction may not grow the file at all.
    expect(fits.fits && fits.maxPageCount).toBe(pages);
  });

  it("two volumes: the backup on the backup folder's, the WAL on the database's, each with its own headroom", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize, temporary } = pagesOf(databasePath);
    const journal = journalBytesFor(pages, pages, pageSize);
    expect(plan(databasePath, backupDirectory, disk(temporary + journal + H, backup + H - 1))).toEqual({
      fits: false,
      shortfall: {
        neededBytes: backup + H,
        freeBytes: backup + H - 1,
        backupBytes: backup,
        temporaryBytes: 0,
        volume: "backup",
        directory: backupDirectory,
      },
    });
    expect(plan(databasePath, backupDirectory, disk(temporary + journal + H, backup + H))).toMatchObject({
      fits: true,
    });
  });

  it("SQLite's temporary folder on a volume of its own is checked for what index builds write there", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize, temporary } = pagesOf(databasePath);
    const databaseRoom = journalBytesFor(pages, pages, pageSize) + H;
    expect(plan(databasePath, backupDirectory, disk(databaseRoom, backup + H, false, temporary + H - 1))).toEqual({
      fits: false,
      shortfall: {
        neededBytes: temporary + H,
        freeBytes: temporary + H - 1,
        backupBytes: 0,
        temporaryBytes: temporary,
        volume: "temporary",
        // As the plan resolves it (a drive letter on Windows).
        directory: resolve("/sqlite-temporary"),
      },
    });
    // Off the database's volume, the temporary files take nothing from the room the page cap leaves.
    expect(plan(databasePath, backupDirectory, disk(databaseRoom, backup + H, false, temporary + H))).toEqual({
      fits: true,
      backupBytes: backup,
      maxPageCount: pages,
    });
    const thrown = initializeError(databasePath, backupDirectory, disk(databaseRoom, backup + H, false, H));
    expect(thrown).toMatchObject({ code: "DATABASE_DISK_FULL", upgrade: { database: "unchanged", backup: "none" } });
    expect((thrown as Error).message).toContain(`SQLite 會在暫存資料夾（${resolve("/sqlite-temporary")}）寫入暫存檔`);
    expect((thrown as Error).message).toContain("請在暫存資料夾所在磁碟再釋放約");
  });

  it("the temporary folder on the backup folder's volume adds to the backup's need there", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize, temporary } = pagesOf(databasePath);
    const onBackup: UpgradeDisk = {
      ...disk(journalBytesFor(pages, pages, pageSize) + H, backup + temporary + H - 1),
      temporaryDirectory: () => join(backupDirectory, "..", "backups"),
    };
    expect(plan(databasePath, backupDirectory, onBackup)).toMatchObject({
      fits: false,
      shortfall: { volume: "backup", neededBytes: backup + temporary + H, temporaryBytes: temporary },
    });
  });

  // MF-A (4): round 3 checked only the backup folder's volume, so a database on a nearly full disk with its backups on
  // another one ran the upgrade and filled the database's disk with the WAL.
  it("checks the database's own volume when the backups go elsewhere", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { pages, pageSize, temporary } = pagesOf(databasePath);
    const journal = journalBytesFor(pages, pages, pageSize);
    expect(plan(databasePath, backupDirectory, disk(temporary + journal + H - 1, 1024 * MiB))).toMatchObject({
      fits: false,
      shortfall: { volume: "database", backupBytes: 0, neededBytes: temporary + journal + H },
    });
  });

  it("caps the page count at the most whose WAL, index and growth fit in the room left", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize, temporary } = pagesOf(databasePath);
    const room = journalBytesFor(pages + 40, pages, pageSize) + 100;
    const result = plan(databasePath, backupDirectory, disk(backup + temporary + room + H, undefined, true));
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

/**
 * The upgrade writes its backup copy first and compares it with the backups already there, so the space is checked
 * twice: before the copy, and with the copy made (or gone, being the same as one there).
 */
describe("the space around a backup copy that is compared first (#676)", () => {
  const INJECTED = "injected: the upgrade started";

  /** One attempt that is stopped, when it gets that far, at the first change of the upgrade itself. */
  function attempt(
    databasePath: string,
    backupDirectory: string,
    upgradeDisk: UpgradeDisk,
  ): DatabaseInitializationError {
    const db = new DatabaseSync(databasePath);
    const stopsAtUpgrade = new Proxy(db, {
      get(target, key) {
        if (key === "exec")
          return (sql: string) => {
            if (sql.includes("CREATE TABLE IF NOT EXISTS sessions")) throw new Error(INJECTED);
            return target.exec(sql);
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    try {
      initializeWorkIntelligenceDatabase(
        stopsAtUpgrade,
        databasePath,
        { directory: backupDirectory },
        { disk: upgradeDisk },
      );
    } catch (error) {
      return error as DatabaseInitializationError;
    } finally {
      db.close();
    }
    throw new Error("The upgrade was not stopped.");
  }

  const startedUpgrade = (error: DatabaseInitializationError): boolean =>
    (error.cause as Error | undefined)?.message === INJECTED;

  /** Every file under the backup folder, a staging folder's included, with its bytes. */
  function contents(backupDirectory: string): Map<string, string> {
    if (!existsSync(backupDirectory)) return new Map();
    return new Map(
      readdirSync(backupDirectory, { recursive: true, withFileTypes: true }).map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path, entry.isFile() ? readFileSync(path).toString("base64") : "folder"];
      }),
    );
  }

  /** A file with one pre-upgrade backup of the state it has, and the shares of the space the next upgrade needs. */
  function withBackup() {
    const file = oldFile();
    const db = new DatabaseSync(file.databasePath);
    backupDatabaseBeforeMigration(db, file.databasePath, 57, { directory: file.backupDirectory }).keep();
    db.close();
    const { backup, pages, pageSize, temporary } = pagesOf(file.databasePath);
    return { ...file, backup, temporary, journal: journalBytesFor(pages, pages, pageSize) };
  }

  function rename(databasePath: string): void {
    const db = new DatabaseSync(databasePath);
    db.exec("UPDATE projects SET name = 'Another state'; PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
  }

  it("no backup to compare with, one volume: the copy is sure to stay, so it is added to the upgrade's writes", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize, temporary } = pagesOf(databasePath);
    const needed = H + backup + temporary + journalBytesFor(pages, pages, pageSize);
    const tooSmall = attempt(
      databasePath,
      backupDirectory,
      filling(disk(needed - 1, undefined, true), backupDirectory),
    );
    expect(tooSmall.code).toBe("DATABASE_DISK_FULL");
    expect(contents(backupDirectory).size).toBe(0);
    const enough = attempt(databasePath, backupDirectory, filling(disk(needed, undefined, true), backupDirectory));
    expect(startedUpgrade(enough)).toBe(true);
  });

  it("a backup to compare with, one volume: the copy uses the room the upgrade needs anyway", () => {
    const { databasePath, backupDirectory, backup, temporary, journal } = withBackup();
    const needed = H + temporary + journal;
    expect(journal).toBeGreaterThan(backup);
    const before = contents(backupDirectory);
    const tooSmall = attempt(
      databasePath,
      backupDirectory,
      filling(disk(needed - 1, undefined, true), backupDirectory),
    );
    expect(tooSmall.code).toBe("DATABASE_DISK_FULL");
    expect(tooSmall.message).toMatch(/更新前會先寫一份約 [\d.]+ GiB 的備份和現有的比對，相同就不會留下/);
    // On one disk, removing the backup of this state gives no room: the next attempt would keep a new one.
    expect(tooSmall.message).not.toContain("刪除");
    expect(tooSmall.message).toContain("尚未修改資料庫，也沒有留下任何檔案");
    expect(contents(backupDirectory)).toEqual(before);
    const enough = attempt(databasePath, backupDirectory, filling(disk(needed, undefined, true), backupDirectory));
    expect(startedUpgrade(enough)).toBe(true);
    expect(contents(backupDirectory)).toEqual(before);
  });

  it.each([
    ["the database's", (temporary: number) => ({ onDatabase: temporary, onBackup: 0 })],
    ["the backup folder's", (temporary: number) => ({ onDatabase: 0, onBackup: temporary })],
  ])("backups on another volume, SQLite's temporary folder on %s: each volume needs its own", (_label, place) => {
    const { databasePath, backupDirectory, backup, temporary, journal } = withBackup();
    const { onDatabase, onBackup } = place(temporary);
    const databaseNeeds = H + journal + onDatabase;
    const backupNeeds = H + Math.max(backup, onBackup);
    const attemptWith = (databaseFree: number, backupFree: number) =>
      attempt(
        databasePath,
        backupDirectory,
        filling(
          {
            ...disk(databaseFree, backupFree),
            temporaryDirectory: () => (onBackup > 0 ? backupDirectory : "/sqlite-temporary"),
          },
          backupDirectory,
        ),
      );
    expect(attemptWith(databaseNeeds - 1, 1024 * MiB).message).toContain("請在資料庫所在磁碟再釋放");
    const { message } = attemptWith(databaseNeeds, backupNeeds - 1);
    expect(message).toContain("請在備份資料夾所在磁碟再釋放");
    expect(message).toMatch(/更新前會先寫一份約 [\d.]+ GiB 的備份和現有的比對，相同就不會留下/);
    expect(message).toMatch(/備份資料夾裡已有 1 份這個資料庫的更新前備份，共約 [\d.]+ GiB/);
    // Removing backups there helps only when it is their room that is short.
    expect(message.includes("不再需要的可以刪除")).toBe(onBackup === 0);
    expect(startedUpgrade(attemptWith(databaseNeeds, backupNeeds))).toBe(true);
    expect(sqliteFiles(backupDirectory)).toHaveLength(1);
  });

  it("another state, and no room for the upgrade beside its copy: refused, the copy gone, the folder as it was", () => {
    const { databasePath, backupDirectory, temporary, journal } = withBackup();
    rename(databasePath);
    const before = contents(backupDirectory);
    // The copy as it is on disk: the check after it is made reads the disk, not the estimate from before.
    const needed = H + temporary + journal + bytesIn(backupDirectory);
    const refused = attempt(databasePath, backupDirectory, filling(disk(needed - 1, undefined, true), backupDirectory));
    expect(refused).toMatchObject({
      code: "DATABASE_DISK_FULL",
      upgrade: { database: "unchanged", backup: "none" },
    });
    expect(startedUpgrade(refused)).toBe(false);
    expect(refused.message).toContain("剛才寫的備份已經刪除");
    expect(contents(backupDirectory)).toEqual(before);
    // With that room too, the copy is published and the upgrade starts.
    const enough = attempt(databasePath, backupDirectory, filling(disk(needed, undefined, true), backupDirectory));
    expect(startedUpgrade(enough)).toBe(true);
    expect(sqliteFiles(backupDirectory)).toHaveLength(2);
  });

  it.each(["kept", "compared", "none"] as const)(
    "a volume that cannot say what is free is not checked (%s)",
    (copy) => {
      const { databasePath, backupDirectory } = oldFile();
      expect(plan(databasePath, backupDirectory, disk(undefined, undefined), copy)).toMatchObject({
        fits: true,
        maxPageCount: undefined,
      });
    },
  );

  it("caps the pages by the room left once the copy is made, not by an estimate from before it", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { pages, pageSize, temporary } = pagesOf(databasePath);
    const room = journalBytesFor(pages + 40, pages, pageSize) + 100;
    expect(plan(databasePath, backupDirectory, disk(H + temporary + room, undefined, true), "none")).toEqual({
      fits: true,
      backupBytes: 0,
      maxPageCount: pages + 40,
    });
  });

  it("a disk with room for one backup and the upgrade lets every attempt at the same state start it", () => {
    const { databasePath, backupDirectory } = oldFile();
    const { backup, pages, pageSize, temporary } = pagesOf(databasePath);
    const room = H + backup + temporary + journalBytesFor(pages, pages, pageSize);
    const upgradeDisk = filling(disk(room, undefined, true), backupDirectory);
    let first: Map<string, string> | undefined;
    for (let tries = 0; tries < 3; tries += 1) {
      expect(startedUpgrade(attempt(databasePath, backupDirectory, upgradeDisk))).toBe(true);
      first ??= contents(backupDirectory);
      expect(contents(backupDirectory)).toEqual(first);
    }
    expect(sqliteFiles(backupDirectory)).toHaveLength(1);
  });

  it.skipIf(!canMountTmpfs)(
    "a copy that fills the disk is a backup that could not be written, and leaves nothing",
    () => {
      const { databasePath } = oldFile();
      const backupDirectory = tryMount("64k")!;
      const lying: UpgradeDisk = { ...SYSTEM_DISK, free: () => 1024 ** 4 };
      const refused = attempt(databasePath, backupDirectory, lying);
      expect(refused).toMatchObject({ code: "DATABASE_DISK_FULL", upgrade: { database: "unchanged", backup: "none" } });
      expect(refused.message).toContain("寫不下更新前的備份");
      expect(contents(backupDirectory).size).toBe(0);
    },
  );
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
  function roomForNoGrowth(databasePath: string, backupDirectory: string): UpgradeDisk {
    const { backup, pages, pageSize, temporary } = pagesOf(databasePath);
    const free = backup + temporary + journalBytesFor(pages, pages, pageSize) + H;
    return filling(disk(free, undefined, true), backupDirectory);
  }

  it("a migration that needs more pages than the room allows stops at the cap, before the disk is full", () => {
    const { databasePath, backupDirectory } = oldFile();
    // No free pages left, so the migration has to grow the file past the cap.
    const compact = new DatabaseSync(databasePath);
    compact.exec("VACUUM");
    compact.close();
    // Two snapshots of earlier upgrades: the failed attempt must not prune either.
    const earlier = [46, 47].map((schema) => {
      const writer = new DatabaseSync(databasePath);
      // Of two states: a copy of the same one is not written twice (#676).
      writer.exec(`UPDATE projects SET name = 'Before schema ${schema}'`);
      const backup = backupDatabaseBeforeMigration(writer, databasePath, schema, { directory: backupDirectory }).keep();
      // The upgrade starts from a third state.
      writer.exec("UPDATE projects SET name = 'Before the upgrade'");
      writer.close();
      return backup;
    });
    const before = readFileSync(databasePath);

    const thrown = initializeError(databasePath, backupDirectory, roomForNoGrowth(databasePath, backupDirectory));

    expectRolledBack(databasePath, before, thrown);
    expect((thrown as Error).message).toMatch(/下次更新會沿用這一份，不會多留一份；比對時會暫時多用約 [\d.]+ GiB。/);
    // The backup this attempt wrote is there beside the earlier ones (#676), and the WAL is empty.
    const kept = sqliteFiles(backupDirectory);
    expect(kept).toEqual(expect.arrayContaining(earlier.map((backup) => backup.created.fileName)));
    expect(kept).toHaveLength(earlier.length + 1);
    expect(existsSync(`${databasePath}-wal`) ? statSync(`${databasePath}-wal`).size : 0).toBe(0);
    // The next attempt, with the room, upgrades the same file.
    expect(initializeError(databasePath, backupDirectory)).toBeUndefined();
    expect(version(databasePath)).toBeGreaterThan(INTERRUPTED_UPGRADE_FROM);
  });

  // S-i (B32 round 6): SQLITE_FULL is one code for the page cap, the database's disk, the backup and SQLite's temporary
  // files. With the temporary folder on its own volume, round 5 still told the user to free the database's disk, which
  // may be the wrong one. Every disk the upgrade writes to is named now, with its folder and what it has free.
  it("names each disk the upgrade writes to when the temporary folder is on another one", () => {
    const { databasePath, backupDirectory } = oldFile();
    const compact = new DatabaseSync(databasePath);
    compact.exec("VACUUM");
    compact.close();
    const before = readFileSync(databasePath);
    const { backup, pages, pageSize, temporary } = pagesOf(databasePath);
    const room = backup + journalBytesFor(pages, pages, pageSize) + H;
    const thrown = initializeError(
      databasePath,
      backupDirectory,
      filling(disk(room, undefined, true, temporary + H + 7 * MiB), backupDirectory),
    );
    expectRolledBack(databasePath, before, thrown);
    const message = (thrown as Error).message;
    expect(message).toContain(`SQLite 的暫存資料夾（${resolve("/sqlite-temporary")}）所在的磁碟，現在可用`);
    expect(message).toContain(
      `資料庫（${dirname(resolve(databasePath))}）、備份資料夾（${resolve(backupDirectory)}）所在的磁碟`,
    );
    expect(message).not.toContain("請釋放資料庫所在磁碟");
    // One volume for all three: that disk, and the temporary folder on it, are named.
    const one = oldFile();
    const compactOne = new DatabaseSync(one.databasePath);
    compactOne.exec("VACUUM");
    compactOne.close();
    const single = initializeError(
      one.databasePath,
      one.backupDirectory,
      roomForNoGrowth(one.databasePath, one.backupDirectory),
    );
    expect((single as Error).message).toContain(`SQLite 的暫存資料夾 ${resolve("/sqlite-temporary")} 也在這個磁碟上`);
    expect((single as Error).message).toContain("請釋放資料庫所在磁碟的空間後再試");
  });

  // S-f (B32 round 5): a rollback-journal file (1.7.28 wrote its fixture so) switches to WAL after the upgrade commits,
  // and that switch writes. Run out of space there (another program filled the disk meanwhile), round 4 took it for a
  // failed upgrade: it deleted the only backup from before the committed upgrade and said nothing had changed.
  it("a disk that fills after the commit keeps the backup and says the database is on the new version", () => {
    const { databasePath, backupDirectory } = oldFile();
    const rollbackJournal = new DatabaseSync(databasePath);
    rollbackJournal.exec("PRAGMA journal_mode = DELETE");
    rollbackJournal.close();
    const full = Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 });
    const db = new DatabaseSync(databasePath);
    // The connection as the upgrade sees it, except that the switch to WAL meets a full disk.
    const fillsAtSwitch = new Proxy(db, {
      get(target, key) {
        // The switch is a prepared statement (the read probe counts those) and, in older code, an exec.
        if (key === "exec" || key === "prepare")
          return (sql: string) => {
            if (/journal_mode = WAL/.test(sql)) throw full;
            return target[key](sql);
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    let thrown: unknown;
    try {
      initializeWorkIntelligenceDatabase(fillsAtSwitch, databasePath, { directory: backupDirectory });
    } catch (error) {
      thrown = error;
    } finally {
      db.close();
    }
    expect(thrown).toMatchObject({ code: "DATABASE_DISK_FULL", upgrade: { database: "upgraded", backup: "kept" } });
    expect((thrown as Error).message).toContain("資料庫已更新到新版本，更新前的備份已保留");
    expect((thrown as Error).message).not.toContain("更新前的版本");
    expect(version(databasePath)).toBeGreaterThan(INTERRUPTED_UPGRADE_FROM);
    expect(sqliteFiles(backupDirectory)).toHaveLength(1);
    // The next open finds the schema current and only switches.
    expect(initializeError(databasePath, backupDirectory)).toBeUndefined();
    const reopened = new DatabaseSync(databasePath, { readOnly: true });
    expect(reopened.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    reopened.close();
    expect(sqliteFiles(backupDirectory)).toHaveLength(1);
  });

  it("a current rollback-journal file whose switch to WAL fails is not called updated (#677 L3)", () => {
    const { databasePath, backupDirectory } = oldFile();
    expect(initializeError(databasePath, backupDirectory)).toBeUndefined();
    rmSync(backupDirectory, { recursive: true, force: true });
    const rollbackJournal = new DatabaseSync(databasePath);
    rollbackJournal.exec("PRAGMA journal_mode = DELETE");
    rollbackJournal.close();
    const failure = Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 10 });
    const db = new DatabaseSync(databasePath);
    const failsAtSwitch = new Proxy(db, {
      get(target, key) {
        if (key === "exec" || key === "prepare")
          return (sql: string) => {
            if (/journal_mode = WAL/.test(sql)) throw failure;
            return target[key](sql);
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    let thrown: unknown;
    try {
      initializeWorkIntelligenceDatabase(failsAtSwitch, databasePath, { directory: backupDirectory });
    } catch (error) {
      thrown = error;
    } finally {
      db.close();
    }
    expect(thrown).toMatchObject({
      code: "DATABASE_MIGRATION_FAILED",
      upgrade: { database: "upgraded", backup: "none" },
    });
    expect((thrown as Error).message).toContain("資料庫已是新版本，不需要更新");
    expect((thrown as Error).message).not.toContain("已更新");
    expect(sqliteFiles(backupDirectory)).toHaveLength(0);
  });

  it("a step after the commit that fails for another reason says the database is on the new version (#677)", () => {
    const { databasePath, backupDirectory } = oldFile();
    const rollbackJournal = new DatabaseSync(databasePath);
    rollbackJournal.exec("PRAGMA journal_mode = DELETE");
    rollbackJournal.close();
    const full = Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 10 });
    const db = new DatabaseSync(databasePath);
    // The connection as the upgrade sees it, except that the switch to WAL meets a full disk.
    const fillsAtSwitch = new Proxy(db, {
      get(target, key) {
        // The switch is a prepared statement (the read probe counts those) and, in older code, an exec.
        if (key === "exec" || key === "prepare")
          return (sql: string) => {
            if (/journal_mode = WAL/.test(sql)) throw full;
            return target[key](sql);
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    let thrown: unknown;
    try {
      initializeWorkIntelligenceDatabase(fillsAtSwitch, databasePath, { directory: backupDirectory });
    } catch (error) {
      thrown = error;
    } finally {
      db.close();
    }
    expect(thrown).toMatchObject({
      code: "DATABASE_MIGRATION_FAILED",
      upgrade: { database: "upgraded", backup: "kept" },
    });
    expect((thrown as Error).message).toContain("資料庫已更新到新版本，更新前的備份已保留");
    expect((thrown as Error).message).not.toContain("更新前的版本");
    expect(version(databasePath)).toBeGreaterThan(INTERRUPTED_UPGRADE_FROM);
    expect(sqliteFiles(backupDirectory)).toHaveLength(1);
    // The next open finds the schema current and only switches.
    expect(initializeError(databasePath, backupDirectory)).toBeUndefined();
    const reopened = new DatabaseSync(databasePath, { readOnly: true });
    expect(reopened.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    reopened.close();
    expect(sqliteFiles(backupDirectory)).toHaveLength(1);
  });

  describe.skipIf(!canMountTmpfs)("on a real file system (Linux tmpfs)", () => {
    const bytesOnDisk = (file: string): number => statSync(file).blocks * 512;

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
        // All but the backup, which the next attempt uses (#676).
        const [backup, ...more] = sqliteFiles(backupDirectory);
        expect(more).toEqual([]);
        expect(freeOn(mount)).toBeGreaterThanOrEqual(freeBefore - bytesOnDisk(join(backupDirectory, backup!)));
      } finally {
        other?.close();
      }
    });

    // A volume that over-reports its free space lets the write reach the real end of the disk: SQLite's own
    // SQLITE_FULL then rolls the upgrade back. Here the WAL fills at COMMIT, and an error from a WAL COMMIT does not say
    // whether the commit frame reached the disk (B32 round 9), so the backup stays and the message says it cannot tell;
    // the file is unchanged, and the next open finds schema 56.
    it("a disk that fills for real at COMMIT: the file unchanged, the backup kept, the message as it is", () => {
      // Room for the backup and a little more, far less than the upgrade's WAL.
      const { databasePath, backupDirectory, before } = onFullDisk(
        ({ databasePath: path }) => pagesOf(path).backup + 256 * 1024,
      );
      const lying: UpgradeDisk = { ...SYSTEM_DISK, free: () => 1024 ** 4 };
      const thrown = initializeError(databasePath, backupDirectory, lying);
      expect((thrown as DatabaseInitializationError).code).toBe("DATABASE_DISK_FULL");
      expect((thrown as Error).message).toContain("無法確認資料庫仍是更新前的版本");
      expect((thrown as Error).message).not.toContain("沒有任何變更");
      expect(readFileSync(databasePath).equals(before)).toBe(true);
      expect(version(databasePath)).toBe(INTERRUPTED_UPGRADE_FROM);
      expect(sqliteFiles(backupDirectory)).toHaveLength(1);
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
      const [backup, ...more] = sqliteFiles(backupDirectory);
      expect(more).toEqual([]);
      expect(version(databasePath)).toBe(INTERRUPTED_UPGRADE_FROM);
      // The reader has gone: the next attempt empties the WAL before it measures, then is refused or capped again.
      const again = initializeError(databasePath, backupDirectory);
      expect((again as DatabaseInitializationError).code).toBe("DATABASE_DISK_FULL");
      expect(sqliteFiles(backupDirectory)).toEqual([backup]);
      expect(freeOn(mount)).toBeGreaterThanOrEqual(freeBefore - bytesOnDisk(join(backupDirectory, backup!)));
      expect(existsSync(`${databasePath}-wal`) ? statSync(`${databasePath}-wal`).size : 0).toBe(0);
    });
  });
});

/** The files this process holds open whose name is gone (SQLite's temporary files), with their sizes (Linux). */
function deletedOpenFiles(): Map<string, number> {
  const files = new Map<string, number>();
  for (const fd of readdirSync("/proc/self/fd")) {
    try {
      const target = readlinkSync(`/proc/self/fd/${fd}`);
      if (target.endsWith("(deleted)")) files.set(`${fd} ${target}`, statSync(`/proc/self/fd/${fd}`).size);
    } catch {
      // The descriptor closed while it was listed.
    }
  }
  return files;
}

// MF-C (B32 round 5): `max_page_count` bounds the database and its WAL only. SQLite writes a statement journal for a
// statement that may change many rows and may abort, holding every page it first changes, to the temporary folder; one
// UPDATE per table made that the size of the table (211.6 MiB of a 216 MiB file in the red team's strace), uncapped and
// unplanned, on the database's disk where the temporary folder is on it. Every write of the respelling is one row now.
describe.skipIf(process.platform !== "linux")(
  "the upgrade writes nothing the size of a table to the temporary folder (B32 round 5, MF-C)",
  () => {
    it("leaves no temporary file with content open inside the upgrade's transaction", () => {
      const { databasePath } = oldFile();
      const db = new DatabaseSync(databasePath);
      try {
        // 4,000 events, about 120 pages, each stored with an offset as 1.7 could have written it.
        db.exec(`INSERT INTO work_events (id, session_id, type, summary, occurred_at)
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000)
        SELECT 'offset-' || i, (SELECT id FROM sessions ORDER BY rowid LIMIT 1), 'note',
          'An event the upgrade respells, number ' || i || '.',
          strftime('%Y-%m-%dT%H:%M:%S', '2026-01-01', '+' || i || ' minutes') || '+08:00'
        FROM n`);
        const before = deletedOpenFiles();
        db.exec("BEGIN IMMEDIATE");
        try {
          applySchemaMigrations(db, { timeHashes: null });
          // Inside the transaction, where SQLite still holds every temporary file it wrote.
          const written = [...deletedOpenFiles()].filter(([name, size]) => !before.has(name) && size > 0);
          expect(written).toEqual([]);
          expect(db.prepare("SELECT count(*) AS n FROM work_events WHERE occurred_at LIKE '%+08:00'").get()).toEqual({
            n: 0,
          });
        } finally {
          db.exec("ROLLBACK");
        }
      } finally {
        db.close();
      }
    });

    // Two bulk UPDATEs of the upgrade could abort halfway, so SQLite journalled every page of their table: migration 55
    // numbered `walk_seq` after the table's guard and business triggers were back (22 of the 86 MiB of the bench's tier S
    // file, sessions alone), and migration 47 numbered the audit `sequence`, a NOT NULL column. Migration 55 runs before
    // any update trigger is there now, and migration 47 as OR ROLLBACK. What stays is the journal and the sort of
    // CREATE INDEX, at most an index's size, which `planUpgradeSpace` counts on the temporary folder's volume.
    it("numbers walk_seq and the audit sequence without a journal the size of the table, within the counted bytes", () => {
      const { databasePath } = oldFile();
      const db = new DatabaseSync(databasePath);
      try {
        undoMigrationsAfter(db, 46);
        // Sessions and audit rows of about 2 MiB each, their indexes a few pages: a journal of either table stands out
        // from one of an index.
        db.exec("UPDATE sessions SET summary = summary || ' ' || hex(zeroblob(350000))");
        db.exec("PRAGMA foreign_keys = OFF");
        db.exec(`INSERT INTO knowledge_audit (id, knowledge_id, project_id, action, after_json, occurred_at)
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600)
        SELECT 'audit-' || i, 'knowledge-' || (i % 7), (SELECT id FROM projects LIMIT 1), 'updated',
          json_object('pad', hex(zeroblob(1600))), '2026-01-01T00:00:00.000Z' FROM n`);
        db.exec("PRAGMA foreign_keys = ON");
        const bytesOf = (name: string) =>
          (db.prepare("SELECT sum(pgsize) AS bytes FROM dbstat WHERE name = ?").get(name) as { bytes: number }).bytes;
        const tableBytes = Math.min(bytesOf("sessions"), bytesOf("knowledge_audit"));
        expect(tableBytes).toBeGreaterThan(2 * MiB);
        const counted = temporaryBytesFor(db);
        const before = deletedOpenFiles();
        db.exec("BEGIN IMMEDIATE");
        try {
          applySchemaMigrations(db, { timeHashes: null });
          const written = [...deletedOpenFiles()].filter(([name]) => !before.has(name)).map(([, size]) => size);
          const largest = Math.max(0, ...written);
          expect(largest).toBeLessThan(tableBytes / 4);
          expect(db.prepare("SELECT count(*) AS n FROM knowledge_audit WHERE sequence = 0").get()).toEqual({ n: 0 });
          expect(written.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(counted);
          expect(db.prepare("SELECT count(*) AS n FROM sessions WHERE walk_seq IS NULL").get()).toEqual({ n: 0 });
        } finally {
          db.exec("ROLLBACK");
        }
      } finally {
        db.close();
      }
    });

    // S-h (B32 round 6): a one-row UPDATE is still a multi-row write when a trigger fires, and the temporary copy
    // triggers' UPDATEs check NOT NULL with ABORT, so SQLite opened a statement journal for every respelled Session and
    // Knowledge record: that row's pages and its index copies, written to the temporary folder once per row (3.1 GiB for
    // the red team's 369 MiB file). The file stays small, so only the bytes written show it: on Linux, the write calls
    // this process makes while the transaction is open, where WAL mode writes nothing to the database itself.
    it("respells Sessions with index copies without writing a statement journal per row", () => {
      const writtenBytes = () => Number(/^wchar: (\d+)$/m.exec(readFileSync("/proc/self/io", "utf8"))![1]);
      const respellSessions = (summaryBytes: number): { sessions: number; written: number } => {
        const { databasePath } = oldFile();
        const db = new DatabaseSync(databasePath);
        try {
          undoMigrationsAfter(db, 46);
          expect(db.prepare("PRAGMA journal_mode = WAL").get()).toEqual({ journal_mode: "wal" });
          // Room for every changed page, so none spills to the WAL before the commit.
          db.exec("PRAGMA cache_size = -262144");
          // Each Session stored with an offset, so the upgrade respells every one and its copies.
          db.prepare(
            `UPDATE sessions SET summary = summary || ' ' || hex(zeroblob(?)),
               completed_at = substr(completed_at, 1, 19) || '+00:00' WHERE completed_at IS NOT NULL`,
          ).run(summaryBytes / 2);
          const offsets = db.prepare("SELECT count(*) AS n FROM sessions WHERE completed_at LIKE '%+00:00'");
          expect((offsets.get() as { n: number }).n).toBeGreaterThanOrEqual(3);
          const { sessions } = db
            .prepare("SELECT sum(pgsize) AS sessions FROM dbstat WHERE name = 'sessions'")
            .get() as { sessions: number };
          db.exec("BEGIN IMMEDIATE");
          try {
            const before = writtenBytes();
            applySchemaMigrations(db, { timeHashes: null });
            const written = writtenBytes() - before;
            expect(offsets.get()).toEqual({ n: 0 });
            return { sessions, written };
          } finally {
            db.exec("ROLLBACK");
          }
        } finally {
          db.close();
        }
      };
      const small = respellSessions(700_000);
      const large = respellSessions(2_800_000);
      // One journal per row writes at least every respelled Session's pages, the size of the table, so it grows with the
      // Sessions. What the changes of the schema journal is a few pages each, the same for any Sessions.
      expect(large.written - small.written).toBeLessThan((large.sessions - small.sessions) / 4);
    });
  },
);
