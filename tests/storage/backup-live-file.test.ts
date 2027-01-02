import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, type TestContext } from "vitest";
import { compareBackup } from "../../packages/storage/src/backup-compare.js";
import { deleteDatabaseBackup, isBackupDue, listDatabaseBackups } from "../../packages/storage/src/backup.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { readDatabaseLineageId } from "../../packages/storage/src/database-lineage.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const FIXTURE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const edit = (path: string, sql: string) => {
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
};

/*
 * Hard links need no right on any platform, so those cases run everywhere. A symbolic link on Windows needs developer
 * mode or an administrator (the CI runner is one): where it is refused, that case alone is reported as skipped, by name.
 */
const LINKS = {
  "the database path is a symbolic link to the backup": (
    databasePath: string,
    backup: string,
    context: TestContext,
  ) => {
    copyFileSync(databasePath, backup);
    rmSync(databasePath);
    try {
      symlinkSync(backup, databasePath, "file");
    } catch (error) {
      if (process.platform !== "win32" || (error as { code?: unknown }).code !== "EPERM") throw error;
      context.skip("this Windows user may not create symbolic links");
    }
  },
  "the backup's name is a hard link of the database file": (databasePath: string, backup: string) =>
    linkSync(databasePath, backup),
} as const;

const OLDEST = "work-pre-migration-v47-20250101T000000Z.sqlite";

/** A rollback-journal database, whose locks are on the file itself, that is also there under a backup's name. */
function linked(link: keyof typeof LINKS, context: TestContext, name = OLDEST) {
  const root = makeTemporaryDirectory("backup-live-file-");
  directories.push(root);
  const databasePath = join(root, "work.sqlite");
  const directory = join(root, "backups");
  mkdirSync(directory);
  copyFileSync(FIXTURE, databasePath);
  edit(databasePath, "PRAGMA journal_mode = DELETE");
  LINKS[link](databasePath, join(directory, name), context);
  return { databasePath, directory, name };
}

/** A write by another program, which takes the lock on the file itself. */
const writeElsewhere = (databasePath: string) =>
  spawnSync(
    process.execPath,
    [
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const db = new DatabaseSync(process.argv[1], { timeout: 0 });
       try {
         db.exec("UPDATE projects SET name = 'written by another program'");
         console.log("committed");
       } catch (error) {
         console.log(error.message);
       }
       db.close();`,
      databasePath,
    ],
    { encoding: "utf8" },
  ).stdout.trim();

/** Upgrades, and answers what another program's write met once the backup was made and the older ones were judged. */
function upgradeWatched(databasePath: string, directory: string): string {
  const db = openDatabaseConnection(databasePath);
  const exec = db.exec.bind(db);
  let answer = "never asked";
  db.exec = (sql: string) => {
    if (sql.includes("CREATE TABLE IF NOT EXISTS sessions")) answer = writeElsewhere(databasePath);
    exec(sql);
  };
  try {
    initializeWorkIntelligenceDatabase(db, databasePath, { directory });
  } finally {
    db.close();
  }
  return answer;
}

const integrity = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("PRAGMA integrity_check").get();
  } finally {
    db.close();
  }
};

describe.each(Object.keys(LINKS) as (keyof typeof LINKS)[])("the live database is no backup: %s (#676)", (link) => {
  it("an upgrade looking for a backup to use again keeps its lock", (context) => {
    const { databasePath, directory, name } = linked(link, context);
    expect(upgradeWatched(databasePath, directory)).toBe("database is locked");
    expect(integrity(databasePath)).toEqual({ integrity_check: "ok" });
    // The live file under its other name, and the one backup the upgrade made.
    expect(readdirSync(directory).filter((file) => file.endsWith(".sqlite"))).toHaveLength(2);
    expect(existsSync(join(directory, name))).toBe(true);
  });

  it("the clean-up after an upgrade neither opens nor removes it, and does not count it", (context) => {
    const { databasePath, directory, name } = linked(link, context);
    const older = ["20250102", "20250103"].map((day) => {
      const file = `work-pre-migration-v47-${day}T000000Z.sqlite`;
      copyFileSync(FIXTURE, join(directory, file));
      edit(join(directory, file), `PRAGMA journal_mode = DELETE; UPDATE projects SET name = '${day}'`);
      return file;
    });
    expect(upgradeWatched(databasePath, directory)).toBe("database is locked");
    const left = readdirSync(directory).filter((file) => file.endsWith(".sqlite"));
    expect(left).toContain(name);
    expect(left).toContain(older[1]);
    expect(left).not.toContain(older[0]);
    expect(integrity(databasePath)).toEqual({ integrity_check: "ok" });
  });

  it("it cannot be deleted as a backup", (context) => {
    const { databasePath, directory, name } = linked(link, context);
    expect(deleteDatabaseBackup(databasePath, name, { directory })).toEqual({ outcome: "backup_not_found" });
    expect(existsSync(join(directory, name))).toBe(true);
    expect(integrity(databasePath)).toEqual({ integrity_check: "ok" });
  });

  it("it is not listed, and the real backups beside it are", (context) => {
    const { databasePath, directory } = linked(link, context);
    const real = "work-manual-20250102T000000Z.sqlite";
    writeFileSync(join(directory, real), "a file");
    expect(listDatabaseBackups(databasePath, directory).map((backup) => backup.fileName)).toEqual([real]);
  });

  it("it is not today's automatic backup", (context) => {
    const now = new Date(2030, 0, 1, 12);
    const stamp = now
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}Z$/, "Z");
    const { databasePath, directory, name } = linked(link, context, `work-automatic-${stamp}.sqlite`);
    const db = new DatabaseSync(databasePath, { readOnly: true });
    const lineage = readDatabaseLineageId(db);
    db.close();
    expect(isBackupDue(databasePath, directory, now, lineage)).toBe(true);
    // With the database a file of its own again, what has that name is a copy of it, and is.
    rmSync(databasePath);
    copyFileSync(join(directory, name), databasePath);
    expect(isBackupDue(databasePath, directory, now, lineage)).toBe(false);
  });

  it("it is refused as the backup to compare the database with", (context) => {
    const { databasePath, directory, name } = linked(link, context);
    expect(() => compareBackup(join(directory, name), databasePath)).toThrow(
      expect.objectContaining({ code: "RESTORE_SAME_FILE" }),
    );
  });
});
