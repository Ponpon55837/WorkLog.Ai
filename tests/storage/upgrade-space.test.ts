import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  DatabaseInitializationError,
  initializeWorkIntelligenceDatabase,
  UPGRADE_WAL_PEAK_FRACTION,
  upgradeSpaceNeeded,
  upgradeSpaceShortfall,
} from "../../packages/storage/src/index.js";
import { createOldSchemaDatabase, DEFAULT_OLD_SCHEMA_VERSION } from "../helpers/migration-interruption.js";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function oldFile() {
  const root = mkdtempSync(join(tmpdir(), "wi-upgrade-space-"));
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

describe("the free space an upgrade needs (B32)", () => {
  it("covers the measured WAL peak: 2.04 GiB of a 2.18 GiB file at tier L, variant W", () => {
    const file = Math.round(2.18 * GiB);
    expect(UPGRADE_WAL_PEAK_FRACTION * file).toBeGreaterThanOrEqual(2.04 * GiB);
    const sameVolume = upgradeSpaceNeeded(file, true);
    // Backup (at most the file) + WAL peak + margin on the one volume.
    expect(sameVolume.databaseVolume).toBe(file + file + Math.ceil(file * 0.1));
    expect(sameVolume.backupVolume).toBe(0);
    const split = upgradeSpaceNeeded(file, false);
    expect(split.databaseVolume + split.backupVolume).toBeGreaterThan(sameVolume.databaseVolume);
    // A small file still gets the fixed margin.
    expect(upgradeSpaceNeeded(10 * MiB, true).databaseVolume).toBe(20 * MiB + 64 * MiB);
  });

  it("names the shortfall of the database's volume and says nothing when a volume cannot tell", () => {
    const { databasePath, backupDirectory } = oldFile();
    const bytes = statSync(databasePath).size;
    const need = upgradeSpaceNeeded(bytes, true).databaseVolume;
    expect(upgradeSpaceShortfall(databasePath, backupDirectory, () => need - 1)).toEqual({
      neededBytes: need,
      freeBytes: need - 1,
    });
    expect(upgradeSpaceShortfall(databasePath, backupDirectory, () => need)).toBeUndefined();
    expect(upgradeSpaceShortfall(databasePath, backupDirectory, () => undefined)).toBeUndefined();
  });

  it("refuses the upgrade before the backup and before any change when the disk is short", () => {
    const { databasePath, backupDirectory } = oldFile();
    const before = readFileSync(databasePath);
    const db = new DatabaseSync(databasePath);
    try {
      let thrown: unknown;
      try {
        initializeWorkIntelligenceDatabase(db, databasePath, { directory: backupDirectory }, { freeBytes: () => MiB });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(DatabaseInitializationError);
      expect((thrown as DatabaseInitializationError).code).toBe("DATABASE_DISK_FULL");
      expect((thrown as Error).message).toContain("尚未修改資料庫");
    } finally {
      db.close();
    }
    expect(readFileSync(databasePath).equals(before)).toBe(true);
    expect(version(databasePath)).toBe(DEFAULT_OLD_SCHEMA_VERSION);
    mkdirSync(backupDirectory, { recursive: true });
    expect(readdirSync(backupDirectory)).toEqual([]);
  });

  it("runs the upgrade when the disk has the room", () => {
    const { databasePath, backupDirectory } = oldFile();
    const db = new DatabaseSync(databasePath);
    try {
      initializeWorkIntelligenceDatabase(
        db,
        databasePath,
        { directory: backupDirectory },
        { freeBytes: () => 64 * GiB },
      );
    } finally {
      db.close();
    }
    expect(version(databasePath)).toBeGreaterThan(DEFAULT_OLD_SCHEMA_VERSION);
    expect(readdirSync(backupDirectory)).toHaveLength(1);
  });
});
