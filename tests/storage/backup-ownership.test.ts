import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  backupDatabase,
  backupDatabaseBeforeMaintenance,
  backupDatabaseBeforeMigration,
} from "../../packages/storage/src/backup.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/*
 * #700: the rotation removes only what it can show is this database's own: a single-file copy (rollback-journal header)
 * that carries the database's lineage, the oldest `schema_migrations` row. A file name alone proves nothing.
 */
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function root(): string {
  const directory = mkdtempSync(join(tmpdir(), "wi-backup-ownership-"));
  roots.push(directory);
  return directory;
}

function createDatabase(folder = root()): string {
  mkdirSync(folder, { recursive: true });
  const databasePath = join(folder, "work-intelligence.sqlite");
  new WorkIntelligenceStore(databasePath).close();
  return databasePath;
}

const at = (second: number): Date => new Date(Date.UTC(2030, 0, 1, 0, 0, second));
const stamped = (second: number): string => `work-intelligence-manual-20300101T0000${String(second).padStart(2, "0")}Z`;

function withDatabase<T>(path: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function backUp(databasePath: string, directory: string, second: number, keep = 3): string {
  return withDatabase(
    databasePath,
    (db) => backupDatabase(db, databasePath, { directory, keep, now: at(second) }).created.fileName,
  );
}

const present = (directory: string): string[] => readdirSync(directory).sort();

describe("the rotation removes only backups that carry this database's lineage", () => {
  it("two databases of one file name sharing a folder each keep their own count", () => {
    const directory = join(root(), "shared");
    const first = createDatabase();
    const second = createDatabase();
    const firsts: string[] = [];
    const seconds: string[] = [];
    for (let round = 0; round < 3; round += 1) {
      firsts.push(backUp(first, directory, round * 2 + 1));
      seconds.push(backUp(second, directory, round * 2 + 2));
    }
    expect(present(directory)).toEqual([...firsts, ...seconds].sort());

    firsts.push(backUp(first, directory, 11));
    seconds.push(backUp(second, directory, 12));
    expect(present(directory)).toEqual([...firsts.slice(-3), ...seconds.slice(-3)].sort());
  });

  it("a database made again at the same path removes none of the earlier database's backups", () => {
    const folder = root();
    const directory = join(folder, "backups");
    const databasePath = createDatabase(folder);
    const earlier = [1, 2, 3].map((second) => backUp(databasePath, directory, second));
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
    createDatabase(folder);

    const later = [11, 12, 13, 14].map((second) => backUp(databasePath, directory, second));

    expect(present(directory)).toEqual([...earlier, ...later.slice(-3)].sort());
  });

  it("junk, a WAL copy and truncated files under backup names stay, take no place and gain no side files", () => {
    const folder = root();
    const directory = join(folder, "backups");
    const databasePath = createDatabase(folder);
    const own = [21, 22, 23].map((second) => backUp(databasePath, directory, second));
    const whole = readFileSync(join(directory, own[0]!));
    const foreign: string[] = [];
    const plant = (second: number, write: (path: string) => void): void => {
      const name = `${stamped(second)}.sqlite`;
      write(join(directory, name));
      foreign.push(name);
    };
    // Older and newer than every own backup: neither is removed, and neither pushes an own one out.
    for (const base of [1, 40]) {
      plant(base, (path) => writeFileSync(path, "synthetic junk ".repeat(64)));
      plant(base + 1, (path) => writeFileSync(path, whole.subarray(0, 100)));
      plant(base + 2, (path) => writeFileSync(path, whole.subarray(0, Math.floor(whole.length / 2))));
      // A copy of the database file itself, in WAL mode: same lineage, but not a backup the product wrote.
      plant(base + 3, (path) => copyFileSync(databasePath, path));
    }
    expect(readFileSync(databasePath)[18]).toBe(2);

    const made = backUp(databasePath, directory, 30);

    expect(present(directory)).toEqual([...own.slice(1), made, ...foreign].sort());
  });

  it("a database with no lineage removes nothing", () => {
    const folder = root();
    const directory = join(folder, "backups");
    const databasePath = join(folder, "work-intelligence.sqlite");
    withDatabase(databasePath, (db) => db.exec("CREATE TABLE notes (body TEXT)"));
    const made = [1, 2, 3].map(() =>
      withDatabase(
        databasePath,
        (db) => backupDatabaseBeforeMaintenance(db, databasePath, { directory, keep: 1 }).created.fileName,
      ),
    );

    expect(present(directory)).toEqual(made.sort());
  });

  it("the clean-up before a pre-upgrade backup leaves another database's pre-upgrade backups", () => {
    const directory = join(root(), "shared");
    const first = createDatabase();
    const second = createDatabase();
    const upgradeBackup = (databasePath: string): string =>
      withDatabase(databasePath, (db) => {
        const pending = backupDatabaseBeforeMigration(db, databasePath, LATEST_SCHEMA_VERSION, { directory });
        pending.close();
        return pending.fileName;
      });
    // Three uncommitted attempts of the first leave three copies; the second's clean-up must not take any.
    const firsts = [upgradeBackup(first), upgradeBackup(first), upgradeBackup(first)];
    const seconds = upgradeBackup(second);

    expect(present(directory)).toEqual([...firsts, seconds].sort());
  });
});
