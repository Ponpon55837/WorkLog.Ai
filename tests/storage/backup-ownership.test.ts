import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  backupDatabase,
  backupDatabaseBeforeMaintenance,
  backupDatabaseBeforeMigration,
  isBackupDue,
  listDatabaseBackups,
  restoreDatabase,
} from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * #700: the rotation removes only what it can show is this database's own: a single-file copy (rollback-journal header)
 * that carries the database's lineage, the oldest `schema_migrations` row. A file name alone proves nothing.
 */
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function root(): string {
  const directory = makeTemporaryDirectory("wi-backup-ownership-");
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
        // Each attempt from another state: the backup of an unchanged one is used again (#676).
        db.exec("UPDATE change_revisions SET data_revision = data_revision + 1");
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

function restore(databasePath: string, source: string, directory: string, keep: number): string {
  const result = restoreDatabase({
    source,
    databasePath,
    upgradeAllowedAt: databaseName(databasePath),
    initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
    backup: { directory, keep },
  });
  return result.safetyBackup!;
}

const oldest = (databasePath: string, directory: string): string =>
  listDatabaseBackups(databasePath, directory).at(-1)!.fileName;

describe("a restore rotates by the settings it is given and keeps its source", () => {
  it("with ten kept, restoring the oldest of six leaves all six and the safety backup", () => {
    const folder = root();
    const directory = join(folder, "elsewhere");
    const databasePath = createDatabase(folder);
    const made = [1, 2, 3, 4, 5, 6].map((second) => backUp(databasePath, directory, second, 10));
    const source = oldest(databasePath, directory);

    const safety = restore(databasePath, join(directory, source), directory, 10);

    expect(source).toBe(made[0]);
    expect(present(directory)).toEqual([...made, safety].sort());
  });

  it("with a full set of three, the source stays beside them until the next restore", () => {
    const folder = root();
    const directory = join(folder, "backups");
    const databasePath = createDatabase(folder);
    const manual = backUp(databasePath, directory, 1);
    const made = [1, 2, 3].map(() => restore(databasePath, join(directory, manual), directory, 3));

    const safety = restore(databasePath, join(directory, made[0]!), directory, 3);
    expect(present(directory)).toEqual([manual, ...made, safety].sort());

    // The next restore ranks the set again: the two newest of the others stay, that source no longer spared.
    const next = restore(databasePath, join(directory, manual), directory, 3);
    expect(present(directory)).toEqual([manual, made[2], safety, next].sort());
  });

  it.skipIf(process.platform === "win32")("a source named through a link is spared like the file itself", () => {
    const folder = root();
    const directory = join(folder, "backups");
    const databasePath = createDatabase(folder);
    const manual = backUp(databasePath, directory, 1);
    const [source] = [1, 2, 3].map(() => restore(databasePath, join(directory, manual), directory, 3));
    const link = join(folder, "link.sqlite");
    symlinkSync(join(directory, source!), link);

    restore(databasePath, link, directory, 3);
    expect(present(directory)).toContain(source);
  });

  it("restoring another database here keeps the replaced one's backups and its safety backup", () => {
    const directory = join(root(), "shared");
    const databasePath = createDatabase();
    const other = createDatabase();
    const replaced = [1, 2].map((second) => backUp(databasePath, directory, second));
    const source = backUp(other, directory, 3);

    const safety = restore(databasePath, join(directory, source), directory, 3);
    const later = [11, 12, 13, 14].map((second) => backUp(databasePath, directory, second));

    // The restored database has the source's lineage, so the source is one of its set and ranks out with it.
    expect(present(directory)).toEqual([...replaced, safety, ...later.slice(-3)].sort());
  });
});

describe("whether today's automatic backup is due follows the database's own backups", () => {
  const today = new Date("2030-01-01T12:00:00Z");

  it("another database's automatic backup of today does not make this one's done", () => {
    const directory = join(root(), "shared");
    const [first, second] = [createDatabase(), createDatabase()].map(
      (databasePath) => new WorkIntelligenceStore(databasePath, { backup: { directory } }),
    );
    try {
      expect(second!.backupIfDue(today)).not.toBeNull();

      expect(first!.backupIfDue(today)).not.toBeNull();
      expect(first!.backupIfDue(today)).toBeNull();
    } finally {
      first!.close();
      second!.close();
    }
  });

  it("with no lineage the file name decides, so a backup is not made at every check", () => {
    const folder = root();
    const directory = join(folder, "backups");
    const databasePath = createDatabase(folder);
    withDatabase(databasePath, (db) => backupDatabase(db, databasePath, { directory, kind: "automatic", now: today }));

    expect(isBackupDue(databasePath, directory, today, null)).toBe(false);
  });
});

describe("the lineage a backup is judged by survives an upgrade", () => {
  const oldestRow = (path: string): unknown =>
    withDatabase(path, (db) =>
      db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version LIMIT 1").get(),
    );

  it.each(Array.from({ length: 16 }, (_, index) => 31 + index))(
    "schema %i: the same before and after, and in the pre-upgrade backup",
    (version) => {
      const folder = root();
      const directory = join(folder, "backups");
      const databasePath = join(folder, "work-intelligence.sqlite");
      copyFileSync(join(import.meta.dirname, "../fixtures/upgrade", `schema-${version}.sqlite`), databasePath);
      const before = oldestRow(databasePath);

      new WorkIntelligenceStore(databasePath, { backup: { directory } }).close();

      const backup = listDatabaseBackups(databasePath, directory).find((entry) => entry.kind === "migration")!;
      expect(oldestRow(databasePath)).toEqual(before);
      expect(oldestRow(join(directory, backup.fileName))).toEqual(before);
    },
  );
});
