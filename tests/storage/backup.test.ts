import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backupDatabase,
  backupDatabaseBeforeMaintenance,
  backupDatabaseBeforeMigration,
  backupBeforeWrite,
  cleanupOrphanedStagingDirectories,
  exportDatabase,
  isBackupDue,
  lineageOf,
  listDatabaseBackups,
  restoreDatabase,
  MIGRATION_BACKUP_KEEP,
  SESSION_DELETION_BACKUP_KEEP,
  SnapshotTargetExistsError,
  writeSnapshot,
  type BackupRetentionOptions,
  type BackupWriteOptions,
} from "../../packages/storage/src/backup.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { LAST_RELEASED_SCHEMA_VERSION, migrationsAfter } from "../helpers/schema-versions.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { setProjectRoot } from "../helpers/project-rows.js";

const fileSystemFailures = vi.hoisted(() => ({
  link: undefined as { code: string; message: string } | undefined,
  rename: undefined as { code: string; message: string; before?: () => void } | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    closeSync: vi.fn((...args: Parameters<typeof actual.closeSync>) => actual.closeSync(...args)),
    linkSync: vi.fn((...args: Parameters<typeof actual.linkSync>) => {
      const failure = fileSystemFailures.link;
      fileSystemFailures.link = undefined;
      if (failure) throw Object.assign(new Error(failure.message), { code: failure.code });
      return actual.linkSync(...args);
    }),
    renameSync: vi.fn((...args: Parameters<typeof actual.renameSync>) => {
      const failure = fileSystemFailures.rename;
      fileSystemFailures.rename = undefined;
      failure?.before?.();
      if (failure) throw Object.assign(new Error(failure.message), { code: failure.code });
      return actual.renameSync(...args);
    }),
  };
});

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  fileSystemFailures.link = undefined;
  fileSystemFailures.rename = undefined;
  vi.mocked(closeSync).mockClear();
  vi.mocked(linkSync).mockClear();
  vi.mocked(renameSync).mockClear();
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function setup(backup?: { keep?: number; automaticKeep?: number }) {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-backup-"));
  tempDirs.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(databasePath, { backup });
  stores.push(store);
  store.addProject("Apiary", join(root, "apiary"));
  return { root, databasePath, store, directory: join(root, "backups") };
}

function initializeRestoredDatabase(database: DatabaseSync): void {
  initializeWorkIntelligenceDatabase(database, ":memory:");
}

describe("database backups", () => {
  it("writes a checked, owner-only snapshot that holds the data", () => {
    const { store, directory } = setup();
    const result = store.createBackup();
    if (result.outcome !== "database_backups") {
      throw new Error("Expected a backup");
    }
    expect(JSON.stringify(result)).not.toContain(directory);
    expect(result.created).toMatchObject({ kind: "manual" });
    expect(result.created.fileName).toMatch(/^work-intelligence-manual-\d{8}T\d{6}Z\.sqlite$/);
    const path = join(directory, result.created.fileName);
    expect(readdirSync(directory)).toEqual([result.created.fileName]);
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    const copy = new DatabaseSync(path, { readOnly: true });
    expect(copy.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Apiary" }]);
    copy.close();
  });

  it("leaves only the requested snapshot files in backup and export directories", () => {
    const { root, databasePath, store, directory } = setup();
    const backup = store.createBackup();
    if (backup.outcome !== "database_backups") throw new Error("Expected a backup");
    expect(readdirSync(directory)).toEqual([backup.created.fileName]);

    const exportDirectory = join(root, "user-selected-export");
    mkdirSync(exportDirectory);
    const exportPath = join(exportDirectory, "work-intelligence.sqlite");
    const database = new DatabaseSync(databasePath);
    try {
      exportDatabase(database, exportPath);
    } finally {
      database.close();
    }

    // A path the user names is a database name: the copy is published under its name lock (#659 M-r2, decision D1).
    expect(readdirSync(exportDirectory).sort()).toEqual([
      "work-intelligence.sqlite",
      "work-intelligence.sqlite.name-lock",
    ]);
  });

  it("uses the rename fallback for backup and export when hard links fail", () => {
    const { root, databasePath, store, directory } = setup();
    fileSystemFailures.link = { code: "EPERM", message: "Injected unsupported hard-link error." };
    const backup = store.createBackup();
    if (backup.outcome !== "database_backups") throw new Error("Expected a backup using rename fallback.");
    expect(readdirSync(directory)).toEqual([backup.created.fileName]);

    const exportDirectory = join(root, "fallback-export");
    mkdirSync(exportDirectory);
    const target = join(exportDirectory, "work-intelligence.sqlite");
    fileSystemFailures.link = { code: "ENOTSUP", message: "Injected unsupported hard-link error." };
    const database = new DatabaseSync(databasePath);
    try {
      expect(exportDatabase(database, target).bytes).toBe(statSync(target).size);
    } finally {
      database.close();
    }

    expect(readdirSync(exportDirectory).sort()).toEqual([
      "work-intelligence.sqlite",
      "work-intelligence.sqlite.name-lock",
    ]);
    expect(readdirSync(root).some((name) => name.startsWith(".wi-publish-"))).toBe(false);
  });

  it("uses the rename fallback for a pre-migration safety snapshot", () => {
    const { databasePath, store, directory } = setup({ keep: 10 });
    store.close();
    stores.splice(stores.indexOf(store), 1);

    const oldDatabase = new DatabaseSync(databasePath);
    undoMigrationsAfter(oldDatabase, LAST_RELEASED_SCHEMA_VERSION);
    oldDatabase.close();

    fileSystemFailures.link = { code: "EPERM", message: "Injected unsupported hard-link error." };
    const upgradedStore = new WorkIntelligenceStore(databasePath, { backup: { directory, keep: 10 } });
    stores.push(upgradedStore);

    const backups = upgradedStore.listBackups();
    expect(backups.outcome).toBe("database_backups");
    if (backups.outcome !== "database_backups") throw new Error("Expected the migration backup to be available.");
    expect(backups.backups).toHaveLength(1);
    expect(backups.backups[0]?.fileName).toContain(
      `pre-migration-v${migrationsAfter(LAST_RELEASED_SCHEMA_VERSION)[0]}-`,
    );
    expect(readdirSync(directory)).toEqual([backups.backups[0]!.fileName]);
  });

  it("preserves a target created during verification when hard-link publication fails", () => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const target = join(root, "already-created-during-publication.sqlite");
    fileSystemFailures.link = { code: "EPERM", message: "Injected unsupported hard-link error." };

    try {
      expect(() =>
        writeSnapshot(database, target, () => {
          writeFileSync(target, "keep this file");
        }),
      ).toThrow("The snapshot target already exists.");
      expect(readFileSync(target, "utf8")).toBe("keep this file");
      expect(readdirSync(root).filter((name) => /^\.wi-\d+-[0-9a-f-]+\.tmp$/i.test(name))).toEqual([]);
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("does not use the fallback when hard-link publication reports EEXIST", () => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const target = join(root, "link-already-exists.sqlite");
    fileSystemFailures.link = { code: "EEXIST", message: "Injected target collision." };

    try {
      expect(() =>
        writeSnapshot(database, target, () => {
          writeFileSync(target, "keep this file");
        }),
      ).toThrow("The snapshot target already exists.");
      expect(readFileSync(target, "utf8")).toBe("keep this file");
      expect(renameSync).not.toHaveBeenCalled();
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("removes the exclusive target reservation when fallback rename fails", () => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const target = join(root, "rename-failure.sqlite");
    fileSystemFailures.link = { code: "EPERM", message: "Injected unsupported hard-link error." };
    fileSystemFailures.rename = { code: "EIO", message: "Injected rename failure." };
    // Count only the snapshot's own descriptors, the reservation and the look at it before it is removed: opening the
    // store already closed the one that created the file private.
    vi.mocked(closeSync).mockClear();

    try {
      expect(() => writeSnapshot(database, target)).toThrow("Injected rename failure.");
      expect(closeSync).toHaveBeenCalledTimes(2);
      expect(existsSync(target)).toBe(false);
      expect(readdirSync(root).filter((name) => /^\.wi-\d+-[0-9a-f-]+\.tmp$/i.test(name))).toEqual([]);
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it.each([
    ["with content", "keep this file"],
    ["that is empty too", ""],
  ])("leaves another file %s that took the reserved name before the fallback rename failed", (_case, content) => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const target = join(root, "taken-over.sqlite");
    const other = join(root, "other.sqlite");
    writeFileSync(other, content);
    fileSystemFailures.link = { code: "EPERM", message: "Injected unsupported hard-link error." };
    fileSystemFailures.rename = {
      code: "EIO",
      message: "Injected rename failure.",
      before: () => renameSync(other, target),
    };

    try {
      expect(() => writeSnapshot(database, target)).toThrow("Injected rename failure.");
      expect(readFileSync(target, "utf8")).toBe(content);
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("does not publish a partial snapshot when quick_check fails", () => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const target = join(root, "failed-snapshot.sqlite");

    try {
      expect(() =>
        writeSnapshot(database, target, () => {
          throw new Error("Injected quick_check failure.");
        }),
      ).toThrow("Injected quick_check failure.");
      expect(existsSync(target)).toBe(false);
      expect(readdirSync(root).filter((name) => /^\.wi-\d+-[0-9a-f-]+\.tmp$/i.test(name))).toEqual([]);
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("publishes a complete snapshot without replacing a target created during verification", () => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const target = join(root, "already-created.sqlite");

    try {
      expect(() =>
        writeSnapshot(database, target, () => {
          writeFileSync(target, "existing target");
        }),
      ).toThrow("The snapshot target already exists.");
      expect(readFileSync(target, "utf8")).toBe("existing target");
      expect(readdirSync(root).filter((name) => /^\.wi-\d+-[0-9a-f-]+\.tmp$/i.test(name))).toEqual([]);
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("lands a backup at the next sequence when another process publishes its name during the copy", () => {
    const { databasePath, directory, store } = setup();
    const database = new DatabaseSync(databasePath);
    const now = new Date("2030-01-01T00:00:00Z");
    const base = "work-intelligence-manual-20300101T000000Z";
    const realPrepare = database.prepare.bind(database);
    let copies = 0;
    vi.spyOn(database, "prepare").mockImplementation((sql: string) => {
      const statement = realPrepare(sql);
      if (!sql.startsWith("VACUUM INTO")) return statement;
      return new Proxy(statement, {
        get(target, property) {
          if (property !== "run") return Reflect.get(target, property, target);
          return (...args: Parameters<typeof target.run>) => {
            copies += 1;
            const result = target.run(...args);
            writeFileSync(join(directory, `${base}.sqlite`), "published by another process");
            return result;
          };
        },
      });
    });

    try {
      const result = backupDatabase(database, databasePath, { now });
      expect(result.created.fileName).toBe(`${base}-2.sqlite`);
      expect(copies).toBe(1);
      expect(readFileSync(join(directory, `${base}.sqlite`), "utf8")).toBe("published by another process");
      const snapshot = new DatabaseSync(join(directory, `${base}-2.sqlite`), { readOnly: true });
      try {
        expect(snapshot.prepare("PRAGMA quick_check").get()).toEqual({ quick_check: "ok" });
      } finally {
        snapshot.close();
      }
      expect(readdirSync(directory).filter((name) => name.startsWith(".wi-"))).toEqual([]);
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("publishes the verified copy at the retargeted name and returns it", () => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const first = join(root, "first.sqlite");
    const second = join(root, "second.sqlite");

    try {
      const published = writeSnapshot(
        database,
        first,
        () => writeFileSync(first, "taken"),
        () => second,
      );
      expect(published).toBe(second);
      expect(readFileSync(first, "utf8")).toBe("taken");
      expect(existsSync(second)).toBe(true);
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("retargets past a name another process reserved after the hard link was refused", () => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const first = join(root, "first.sqlite");
    const second = join(root, "second.sqlite");
    fileSystemFailures.link = { code: "EPERM", message: "Injected unsupported hard-link error." };

    try {
      const published = writeSnapshot(
        database,
        first,
        () => writeFileSync(first, "reserved"),
        () => second,
      );
      expect(published).toBe(second);
      expect(readFileSync(first, "utf8")).toBe("reserved");
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("gives up with SnapshotTargetExistsError when every candidate name is taken", () => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const taken = join(root, "taken.sqlite");
    writeFileSync(taken, "taken");
    const retarget = vi.fn(() => taken);

    try {
      expect(() => writeSnapshot(database, taken, undefined, retarget)).toThrow(SnapshotTargetExistsError);
      expect(retarget).toHaveBeenCalledTimes(4);
      expect(readFileSync(taken, "utf8")).toBe("taken");
      expect(readdirSync(root).filter((name) => name.startsWith(".wi-"))).toEqual([]);
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("still refuses an export to an existing target", () => {
    const { databasePath, root, store } = setup();
    const database = new DatabaseSync(databasePath);
    const target = join(root, "export.sqlite");
    writeFileSync(target, "existing");

    try {
      expect(() => exportDatabase(database, target)).toThrow(SnapshotTargetExistsError);
      expect(readFileSync(target, "utf8")).toBe("existing");
    } finally {
      database.close();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("cleans only staging directories owned by a process that is no longer running", () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-orphaned-backup-staging-"));
    tempDirs.push(root);
    const activeName = `.wi-${process.pid}-11111111-1111-1111-1111-111111111111.tmp`;
    const orphanName = ".wi-2147483647-22222222-2222-2222-2222-222222222222.tmp";
    const unrelatedName = ".wi-2147483647-not-a-uuid.tmp";
    for (const name of [activeName, orphanName, unrelatedName]) mkdirSync(join(root, name));

    cleanupOrphanedStagingDirectories(root, (processId) => processId === process.pid);

    expect(existsSync(join(root, activeName))).toBe(true);
    expect(existsSync(join(root, orphanName))).toBe(false);
    expect(existsSync(join(root, unrelatedName))).toBe(true);
  });

  it("keeps only the newest copies", () => {
    const { store } = setup({ automaticKeep: 2 });
    for (const day of ["01", "02", "03"]) {
      expect(store.backupIfDue(new Date(`2030-01-${day}T00:00:00Z`))).not.toBeNull();
    }
    const list = store.listBackups();
    expect(list).toMatchObject({ outcome: "database_backups", automaticKeep: 2 });
    expect(list.outcome === "database_backups" ? list.backups.map((backup) => backup.createdAt) : []).toEqual([
      "2030-01-03T00:00:00Z",
      "2030-01-02T00:00:00Z",
    ]);
  });

  it("orders two backups taken in the same second newest first and prunes the older one", () => {
    const { databasePath, directory } = setup();
    const db = new DatabaseSync(databasePath);
    const now = new Date("2030-01-01T00:00:00Z");
    const first = backupDatabase(db, databasePath, { now, keep: 1 });
    const second = backupDatabase(db, databasePath, { now, keep: 1 });
    db.close();
    expect(second.created.fileName).toBe("work-intelligence-manual-20300101T000000Z-2.sqlite");
    expect(second.backups.map((backup) => backup.fileName)).toEqual([second.created.fileName]);
    expect(() => statSync(join(directory, first.created.fileName))).toThrow();
  });

  it("keeps the backup just written when another of its group ties with it in the same second", () => {
    // A name with the stamp alone is a manual backup of an early version and sorts equal to one of the same second.
    const { databasePath, directory } = setup();
    const db = new DatabaseSync(databasePath);
    const now = new Date("2030-01-01T00:00:00Z");
    try {
      const early = backupDatabase(db, databasePath, { now, keep: 1 }).created.fileName;
      renameSync(join(directory, early), join(directory, early.replace("-manual-", "-")));
      expect(listDatabaseBackups(databasePath, directory).map((backup) => backup.kind)).toEqual(["manual"]);

      const last = backupDatabase(db, databasePath, { now, keep: 1 });
      expect(last.created.fileName).toBe(early);
      expect(last.backups.map((backup) => backup.fileName)).toEqual([early]);
      expect(statSync(join(directory, early)).isFile()).toBe(true);
    } finally {
      db.close();
    }
  });

  it("creates one automatic backup per local calendar day and ignores unrelated files", () => {
    const { store, directory } = setup();
    expect(store.backupIfDue(new Date("2030-01-01T00:00:00Z"))).not.toBeNull();
    expect(store.backupIfDue(new Date("2030-01-01T23:59:00Z"))).toBeNull();
    expect(store.backupIfDue(new Date("2030-01-02T00:00:00Z"))).not.toBeNull();
    writeFileSync(join(directory, "notes.txt"), "not a backup");
    writeFileSync(join(directory, "work-intelligence-latest.sqlite"), "not a backup either");
    const list = store.listBackups();
    expect(list).toMatchObject({ outcome: "database_backups" });
    expect(list.outcome === "database_backups" ? list.backups.map((backup) => backup.createdAt) : []).toEqual([
      "2030-01-02T00:00:00Z",
      "2030-01-01T00:00:00Z",
    ]);
    expect(list.outcome === "database_backups" ? list.backups.map((backup) => backup.kind) : []).toEqual([
      "automatic",
      "automatic",
    ]);
  });

  it("uses the server time zone when UTC and local dates differ", () => {
    const previousTimeZone = process.env.TZ;
    process.env.TZ = "Asia/Taipei";
    try {
      const { store } = setup();
      expect(store.backupIfDue(new Date("2030-01-01T16:30:00Z"))).not.toBeNull();
      // The first backup was made at 00:30 in Taipei; 08:30 is still the same local day.
      expect(store.backupIfDue(new Date("2030-01-02T00:30:00Z"))).toBeNull();
      expect(store.backupIfDue(new Date("2030-01-02T15:59:00Z"))).toBeNull();
      // Taipei reaches the next calendar day at 16:00 UTC.
      expect(store.backupIfDue(new Date("2030-01-02T16:00:00Z"))).not.toBeNull();
    } finally {
      if (previousTimeZone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = previousTimeZone;
      }
    }
  });

  it("keeps manual and automatic backups separately and manual copies do not delay the daily backup", () => {
    const { databasePath, directory } = setup({ keep: 1, automaticKeep: 2 });
    const db = new DatabaseSync(databasePath);
    const lineage = lineageOf(db);
    const dayOne = new Date("2030-01-01T00:00:00Z");
    const dayTwo = new Date("2030-01-02T00:00:00Z");
    const dayThree = new Date("2030-01-03T00:00:00Z");

    backupDatabase(db, databasePath, { now: dayOne, kind: "manual", keep: 1, automaticKeep: 2 });
    expect(isBackupDue(databasePath, directory, dayOne, lineage)).toBe(true);
    backupDatabase(db, databasePath, { now: dayOne, kind: "automatic", keep: 1, automaticKeep: 2 });
    expect(isBackupDue(databasePath, directory, new Date("2030-01-01T23:59:00Z"), lineage)).toBe(false);
    backupDatabase(db, databasePath, { now: dayTwo, kind: "manual", keep: 1, automaticKeep: 2 });
    expect(isBackupDue(databasePath, directory, dayTwo, lineage)).toBe(true);
    backupDatabase(db, databasePath, { now: dayTwo, kind: "automatic", keep: 1, automaticKeep: 2 });
    backupDatabase(db, databasePath, { now: dayThree, kind: "manual", keep: 1, automaticKeep: 2 });
    db.close();

    const backups = listDatabaseBackups(databasePath, directory);
    expect(backups.filter((backup) => backup.kind === "manual")).toHaveLength(1);
    expect(backups.filter((backup) => backup.kind === "automatic")).toHaveLength(2);
    expect(backups.filter((backup) => backup.kind === "automatic").map((backup) => backup.createdAt)).toEqual([
      "2030-01-02T00:00:00Z",
      "2030-01-01T00:00:00Z",
    ]);
    expect(isBackupDue(databasePath, directory, new Date("2030-01-03T00:00:00Z"), lineage)).toBe(true);
  });

  it("reads legacy untagged backup names as manual copies", () => {
    const { databasePath, directory } = setup();
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "work-intelligence-20300101T000000Z.sqlite"), "legacy backup");

    expect(listDatabaseBackups(databasePath, directory)).toMatchObject([
      { kind: "manual", fileName: "work-intelligence-20300101T000000Z.sqlite" },
    ]);
  });

  it("classifies migration, deletion, and maintenance snapshots by purpose", () => {
    const { databasePath } = setup({ keep: 10 });
    const db = new DatabaseSync(databasePath);
    backupDatabaseBeforeMigration(db, databasePath, LATEST_SCHEMA_VERSION, { keep: 10 }).keep();
    backupBeforeWrite(db, databasePath, "project_deletion", { keep: 10 }).keep();
    backupDatabaseBeforeMaintenance(db, databasePath, { keep: 10 });
    db.close();

    expect(
      listDatabaseBackups(databasePath)
        .map((backup) => backup.kind)
        .sort(),
    ).toEqual(["deletion", "maintenance", "migration"]);
  });

  it("keeps project deletion snapshots in a group of their own, counted as manual backups are", () => {
    const { databasePath, directory } = setup({ keep: 1 });
    const db = new DatabaseSync(databasePath);
    const first = backupBeforeWrite(db, databasePath, "project_deletion", { keep: 1 }).keep();
    const manual = backupDatabase(db, databasePath, {
      now: new Date(Date.now() + 2_000),
      kind: "manual",
      keep: 1,
    });
    // A manual backup does not push the deletion's snapshot out; the next deletion's does.
    expect(
      listDatabaseBackups(databasePath, directory)
        .map((backup) => backup.fileName)
        .sort(),
    ).toEqual([first.created.fileName, manual.created.fileName].sort());
    const second = backupBeforeWrite(db, databasePath, "project_deletion", {
      keep: 1,
      now: new Date(Date.now() + 4_000),
    } as never).keep();
    db.close();

    expect(
      listDatabaseBackups(databasePath, directory)
        .map((backup) => backup.fileName)
        .sort(),
    ).toEqual([manual.created.fileName, second.created.fileName].sort());
    expect(existsSync(join(directory, first.created.fileName))).toBe(false);
  });

  it("keeps Session deletion snapshots in their own small group so they never push out manual backups", () => {
    const { databasePath, directory } = setup({ keep: 2 });
    const db = new DatabaseSync(databasePath);
    const manual = backupDatabase(db, databasePath, { kind: "manual", keep: 2 });
    const sessionDeletions = Array.from({ length: SESSION_DELETION_BACKUP_KEEP + 2 }, () =>
      backupBeforeWrite(db, databasePath, "session_deletion", { keep: 2 }).keep(),
    );
    db.close();

    const backups = listDatabaseBackups(databasePath, directory);
    expect(backups.filter((backup) => backup.kind === "session_deletion")).toHaveLength(SESSION_DELETION_BACKUP_KEEP);
    expect(backups.map((backup) => backup.fileName)).toContain(manual.created.fileName);
    expect(backups.map((backup) => backup.fileName)).toContain(sessionDeletions.at(-1)?.created.fileName);
    expect(existsSync(join(directory, sessionDeletions[0]!.created.fileName))).toBe(false);
  });

  it("keeps pre-migration snapshots in their own group: retried upgrades never push out the user's backups (#667)", () => {
    const { databasePath, directory } = setup({ keep: 1 });
    const db = new DatabaseSync(databasePath);
    const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));
    // The pre-migration writer takes retention options only; the time is passed through to name the files in order.
    const written = (options: BackupWriteOptions): BackupRetentionOptions => options;
    const manual = backupDatabase(db, databasePath, { kind: "manual", keep: 1, now: at(1) });
    const migrations = Array.from({ length: MIGRATION_BACKUP_KEEP + 3 }, (_, index) => {
      // Each of another state: the backup of an unchanged one is used again (#676).
      db.exec("UPDATE change_revisions SET data_revision = data_revision + 1");
      return backupDatabaseBeforeMigration(db, databasePath, 46, written({ keep: 1, now: at(10 + index) })).keep();
    });
    db.close();

    const backups = listDatabaseBackups(databasePath, directory);
    expect(backups.map((backup) => backup.fileName)).toContain(manual.created.fileName);
    expect(backups.filter((backup) => backup.kind === "migration").map((backup) => backup.fileName)).toEqual(
      migrations
        .slice(-MIGRATION_BACKUP_KEEP)
        .map((written) => written.created.fileName)
        .reverse(),
    );
  });

  it("deletes only one recognized backup and rejects traversal names", () => {
    const { root, directory, store } = setup();
    const first = store.createBackup();
    const second = store.createBackup();
    if (first.outcome !== "database_backups" || second.outcome !== "database_backups") {
      throw new Error("Expected disk backups");
    }

    const deleted = store.deleteBackup(first.created.fileName);
    expect(deleted).toMatchObject({ outcome: "backup_deleted", deleted: first.created });
    expect(existsSync(join(directory, first.created.fileName))).toBe(false);
    expect(existsSync(join(directory, second.created.fileName))).toBe(true);
    expect(store.deleteBackup(first.created.fileName)).toEqual({ outcome: "backup_not_found" });

    for (const fileName of [
      `../${second.created.fileName}`,
      `/tmp/${second.created.fileName}`,
      `%2e%2e%2f${second.created.fileName}`,
      second.created.fileName.replace(".sqlite", "..sqlite"),
    ]) {
      expect(store.deleteBackup(fileName)).toEqual({ outcome: "invalid_backup_file_name" });
    }
    expect(existsSync(join(root, "work-intelligence.sqlite"))).toBe(true);
  });

  it("does not list or delete a symlink that points outside the backup directory", () => {
    const { root, databasePath, directory, store } = setup();
    const backup = store.createBackup();
    if (backup.outcome !== "database_backups") {
      throw new Error("Expected a disk backup");
    }
    const outsidePath = join(root, "outside.sqlite");
    const symlinkName = "work-intelligence-manual-20300101T000000Z.sqlite";
    const linkedDirectory = join(root, "linked-backups");
    writeFileSync(outsidePath, "keep this file");
    symlinkSync(outsidePath, join(directory, symlinkName));
    symlinkSync(directory, linkedDirectory, "dir");

    expect(listDatabaseBackups(databasePath, directory).map((entry) => entry.fileName)).not.toContain(symlinkName);
    expect(listDatabaseBackups(databasePath, linkedDirectory)).toEqual([]);
    expect(store.deleteBackup(symlinkName)).toEqual({ outcome: "backup_not_found" });
    expect(readFileSync(outsidePath, "utf8")).toBe("keep this file");
  });

  it("reports that an in-memory database cannot be backed up", () => {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    expect(store.createBackup()).toMatchObject({ outcome: "backup_unavailable" });
    expect(store.listBackups()).toMatchObject({ outcome: "backup_unavailable" });
    expect(store.backupIfDue()).toBeNull();
  });
});

describe("exporting a staging copy without fsync", () => {
  it("writes the same bytes as a durable export and leaves the connection's synchronous level as it was", () => {
    const { root, databasePath } = setup();
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      db.exec("PRAGMA synchronous = EXTRA");
      const durable = join(root, "durable.sqlite");
      const staging = join(root, "staging.sqlite");
      expect(exportDatabase(db, durable).bytes).toBeGreaterThan(0);
      expect(exportDatabase(db, staging, { durable: false }).bytes).toBe(statSync(durable).size);
      expect(readFileSync(staging).equals(readFileSync(durable))).toBe(true);
      expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 3 });
      expect(() => exportDatabase(db, staging, { durable: false })).toThrow(/already exists/);
      expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 3 });
    } finally {
      db.close();
    }
  });
});

describe("moving the database to another computer", () => {
  function exportFrom(store: WorkIntelligenceStore, root: string): string {
    const target = join(root, "export.sqlite");
    expect(store.exportTo(target).bytes).toBeGreaterThan(0);
    expect(() => store.exportTo(target)).toThrow(/already exists/);
    return target;
  }

  it("restores an export with project roots moved to the new machine and backs up what it replaces", () => {
    const { root, store } = setup();
    store.addProject("Apiary Tools", join(root, "apiary-tools"));
    const exported = exportFrom(store, root);

    const newRoot = mkdtempSync(join(tmpdir(), "work-intelligence-restore-"));
    tempDirs.push(newRoot);
    const target = join(newRoot, "work-intelligence.sqlite");
    new WorkIntelligenceStore(target).close();

    // Project roots are stored as real paths (e.g. long names instead of Windows 8.3 short names).
    const storedParent = dirname(store.listProjects()[0]?.rootPath ?? root);
    const result = restoreDatabase({
      source: exported,
      databasePath: target,
      upgradeAllowedAt: databaseName(target),
      remap: [{ from: `${storedParent}/`, to: "/Volumes/New/work" }],
      initializeStaging: initializeRestoredDatabase,
    });
    expect(result).toMatchObject({ schemaVersion: LATEST_SCHEMA_VERSION, projects: 2, sessions: 0 });
    expect(result.remapped.projects).toBe(2);
    expect(result.safetyBackup).toMatch(/^work-intelligence-/);

    const restored = new WorkIntelligenceStore(target);
    stores.push(restored);
    expect(
      restored
        .listProjects()
        .map((project) => project.rootPath)
        .sort(),
    ).toEqual(["/Volumes/New/work/apiary", "/Volumes/New/work/apiary-tools"]);
  });

  it("refuses to restore the current database onto itself, but not a different file", () => {
    const { root, store, databasePath } = setup();
    const exported = exportFrom(store, root);
    store.close();
    stores.splice(stores.indexOf(store), 1);

    expect(() =>
      restoreDatabase({
        source: databasePath,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging: initializeRestoredDatabase,
      }),
    ).toThrow(/is the current database/);
    // A distinct file is never mistaken for the current database (64-bit NTFS ids lose precision as numbers).
    expect(
      restoreDatabase({
        source: exported,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging: initializeRestoredDatabase,
      }),
    ).toMatchObject({ projects: 1 });
  });

  it("includes writes still in the source's WAL file", () => {
    const { root, store, databasePath } = setup();
    // The open store keeps its latest write in the WAL, not yet in the main file.
    store.addProject("Late Project", join(root, "late"));
    const target = join(mkdtempSync(join(tmpdir(), "work-intelligence-restore-")), "work-intelligence.sqlite");
    tempDirs.push(join(target, ".."));
    expect(
      restoreDatabase({
        source: databasePath,
        databasePath: target,
        upgradeAllowedAt: databaseName(target),
        initializeStaging: initializeRestoredDatabase,
      }),
    ).toMatchObject({ projects: 2 });
    const restored = new WorkIntelligenceStore(target);
    stores.push(restored);
    expect(restored.listProjects().map((project) => project.name)).toContain("Late Project");
  });

  it("migrates a schema 30 snapshot and advances revisions beyond the replaced database", () => {
    const { root, store } = setup();
    const exported = exportFrom(store, root);
    const source = new DatabaseSync(exported);
    undoMigrationsAfter(source, 30);
    source.close();

    const target = join(mkdtempSync(join(tmpdir(), "work-intelligence-restore-revision-")), "work-intelligence.sqlite");
    tempDirs.push(join(target, ".."));
    const replacedStore = new WorkIntelligenceStore(target);
    stores.push(replacedStore);
    const before = replacedStore.getChangeToken();
    replacedStore.close();
    stores.splice(stores.indexOf(replacedStore), 1);
    const replaced = new DatabaseSync(target);
    replaced.prepare("UPDATE change_revisions SET data_revision = 100, audit_revision = 200 WHERE singleton = 1").run();
    replaced.close();

    const result = restoreDatabase({
      source: exported,
      databasePath: target,
      upgradeAllowedAt: databaseName(target),
      initializeStaging: initializeRestoredDatabase,
    });
    const restored = new WorkIntelligenceStore(target);
    stores.push(restored);

    expect(result.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(restored.getChangeToken()).toMatchObject({
      databaseId: expect.not.stringMatching(before.databaseId),
      dataRevision: 101,
      auditRevision: 201,
    });
  });

  it("only moves whole path segments", () => {
    const { root, store } = setup();
    store.addProject("Apiary Tools", join(root, "apiary-tools"));
    const exported = exportFrom(store, root);
    const target = join(mkdtempSync(join(tmpdir(), "work-intelligence-restore-")), "work-intelligence.sqlite");
    tempDirs.push(join(target, ".."));
    const result = restoreDatabase({
      source: exported,
      databasePath: target,
      upgradeAllowedAt: databaseName(target),
      initializeStaging: initializeRestoredDatabase,
      remap: [
        {
          from: store.listProjects().find((project) => project.name === "Apiary")?.rootPath ?? "",
          to: "/Volumes/New/apiary",
        },
      ],
    });
    expect(result.remapped.projects).toBe(1);
    expect(result.safetyBackup).toBeUndefined();
  });

  it("refuses a database in use, a newer schema, and files that are not Work Intelligence databases", () => {
    const { root, store, databasePath } = setup();
    const exported = exportFrom(store, root);
    expect(() =>
      restoreDatabase({
        source: exported,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging: initializeRestoredDatabase,
      }),
    ).toThrow(/in use/);

    const newer = join(root, "newer.sqlite");
    store.exportTo(newer);
    const db = new DatabaseSync(newer);
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', '2030-01-01')").run(
      LATEST_SCHEMA_VERSION + 1,
    );
    db.close();
    const elsewhere = join(root, "elsewhere.sqlite");
    expect(() =>
      restoreDatabase({
        source: newer,
        databasePath: elsewhere,
        upgradeAllowedAt: databaseName(elsewhere),
        initializeStaging: initializeRestoredDatabase,
      }),
    ).toThrow(/newer than this version/);

    const other = join(root, "other.sqlite");
    const foreign = new DatabaseSync(other);
    foreign.exec("CREATE TABLE notes (body TEXT)");
    foreign.close();
    expect(() =>
      restoreDatabase({
        source: other,
        databasePath: elsewhere,
        upgradeAllowedAt: databaseName(elsewhere),
        initializeStaging: initializeRestoredDatabase,
      }),
    ).toThrow(/not a Work Intelligence/);
    expect(() =>
      restoreDatabase({
        source: join(root, "missing.sqlite"),
        databasePath: elsewhere,
        upgradeAllowedAt: databaseName(elsewhere),
        initializeStaging: initializeRestoredDatabase,
      }),
    ).toThrow(/does not exist/);
  });

  it("matches Windows paths case-insensitively and switches separators for the new machine", () => {
    const { root, store } = setup();
    const exported = exportFrom(store, root);
    const db = new DatabaseSync(exported);
    setProjectRoot(db, "C:\\Users\\Me\\Code\\apiary", { form: "as-written" });
    db.close();
    const target = join(mkdtempSync(join(tmpdir(), "work-intelligence-restore-")), "work-intelligence.sqlite");
    tempDirs.push(join(target, ".."));
    const result = restoreDatabase({
      source: exported,
      databasePath: target,
      upgradeAllowedAt: databaseName(target),
      initializeStaging: initializeRestoredDatabase,
      remap: [{ from: "c:\\users\\me\\code", to: "/Users/me/code" }],
    });
    expect(result.remapped.projects).toBe(1);
    const restored = new WorkIntelligenceStore(target);
    stores.push(restored);
    expect(restored.listProjects()[0]?.rootPath).toBe("/Users/me/code/apiary");
  });
});
