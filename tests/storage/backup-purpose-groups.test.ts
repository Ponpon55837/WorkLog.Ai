import { readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { backupDatabase, listDatabaseBackups, restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { maintainDatabase } from "../../packages/storage/src/database-maintenance.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * #659: two backups share a kept count only when they were made for the same purpose. Only newer manual backups push a
 * manual backup out; what the program makes before maintenance and before a restore rotates among its own kind.
 */
const KEEP = 3;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Place {
  readonly databasePath: string;
  readonly directory: string;
}

function place(): Place {
  const root = makeTemporaryDirectory("wi-backup-purpose-");
  roots.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  new WorkIntelligenceStore(databasePath).close();
  return { databasePath, directory: join(root, "backups") };
}

function manual({ databasePath, directory }: Place, second: number): string {
  const db = new DatabaseSync(databasePath);
  try {
    const now = new Date(Date.UTC(2020, 0, 1, 0, 0, second));
    return backupDatabase(db, databasePath, { directory, keep: KEEP, now }).created.fileName;
  } finally {
    db.close();
  }
}

function maintain({ databasePath, directory }: Place): string {
  return maintainDatabase({ databasePath, backup: { directory, keep: KEEP } }).backupFileName;
}

function restore({ databasePath, directory }: Place, source: string): string {
  const { safetyBackup } = restoreDatabase({
    source: join(directory, source),
    databasePath,
    upgradeAllowedAt: databaseName(databasePath),
    backup: { directory, keep: KEEP },
    initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
  });
  if (safetyBackup === undefined) throw new Error("The restore wrote no safety backup.");
  return safetyBackup;
}

const times = <T>(count: number, run: () => T): T[] => Array.from({ length: count }, run);

function names({ databasePath, directory }: Place, kind?: string): string[] {
  return listDatabaseBackups(databasePath, directory)
    .filter((backup) => kind === undefined || backup.kind === kind)
    .map((backup) => backup.fileName)
    .sort();
}

describe("backups made for different purposes do not push each other out", () => {
  it("three manual backups are all there after four maintenance runs and four restores", () => {
    const target = place();
    const made = [1, 2, 3].map((second) => manual(target, second));
    const maintenance = times(4, () => maintain(target));
    const safety = times(4, () => restore(target, made[0]!));

    expect(names(target, "manual")).toEqual(made);
    expect(names(target, "maintenance")).toEqual(maintenance.slice(-KEEP).sort());
    expect(names(target, "restore")).toEqual(safety.slice(-KEEP).sort());
    expect(names(target)).toHaveLength(3 * KEEP);
  });

  it("only a newer manual backup pushes a manual one out, and it pushes out nothing else", () => {
    const target = place();
    const made = [1, 2, 3].map((second) => manual(target, second));
    const automatic = [maintain(target), restore(target, made[0]!)];

    const newer = manual(target, 4);

    expect(names(target)).toEqual([made[1]!, made[2]!, newer, ...automatic].sort());
  });

  it("maintenance and restores do not push each other out", () => {
    const target = place();
    const source = manual(target, 1);
    const beforeMaintenance = maintain(target);
    const beforeRestore = restore(target, source);

    times(KEEP, () => restore(target, source));
    expect(names(target, "maintenance")).toEqual([beforeMaintenance]);
    expect(names(target, "restore")).not.toContain(beforeRestore);
    const kept = names(target, "restore");
    times(KEEP, () => maintain(target));
    expect(names(target, "restore")).toEqual(kept);
  });
});

describe("the backup before a restore", () => {
  it("leaves one an earlier version named as a manual backup where it is, counted as a manual backup", () => {
    const target = place();
    const source = manual(target, 1);
    // An earlier version named the backup before a restore as a manual one.
    const written = restore(target, source);
    const old = written.replace("-pre-restore-", "-manual-");
    renameSync(join(target.directory, written), join(target.directory, old));
    const bytes = readFileSync(join(target.directory, old));

    times(KEEP + 1, () => restore(target, source));
    times(KEEP + 1, () => maintain(target));

    expect(names(target, "manual")).toEqual([source, old].sort());
    expect(readFileSync(join(target.directory, old)).equals(bytes)).toBe(true);
  });
});
