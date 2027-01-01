import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { backupDatabase, backupBeforeWrite, listDatabaseBackups } from "../../packages/storage/src/backup.js";
import {
  DatabaseInitializationError,
  initializeWorkIntelligenceDatabase,
  maintainDatabase,
  redactDatabase,
  repairStoredTimes,
  openDatabaseConnection,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { INTERRUPTED_UPGRADE_FROM, migrationsAfter } from "../helpers/schema-versions.js";
import { BarrierSandbox, inspectDatabase } from "../helpers/old-writer-barrier.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const tempDirs: string[] = [];
const sandboxes: BarrierSandbox[] = [];
const WORKER = join(import.meta.dirname, "../helpers/migration-interruption-worker.ts");
// A migration that only adds indexes no later migration touches: removing it leaves a database one migration behind.
const PENDING_MIGRATION_VERSION = 51;
const PENDING_MIGRATION_INDEXES = ["idx_sessions_agent_client_project", "idx_agent_read_audit_client_project"];

afterEach(async () => {
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function createDatabasePaths(): { root: string; databasePath: string; backupDirectory: string } {
  const root = makeTemporaryDirectory("work-intelligence-migration-test-");
  tempDirs.push(root);
  return {
    root,
    databasePath: join(root, "work-intelligence.sqlite"),
    backupDirectory: join(root, "backups"),
  };
}

function maxSchemaVersion(db: DatabaseSync): number {
  return (db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }).version;
}

function hasSchemaVersion(db: DatabaseSync, version: number): boolean {
  return Boolean(db.prepare("SELECT 1 AS found FROM schema_migrations WHERE version = ?").get(version));
}

function hasPendingIndexes(db: DatabaseSync): boolean {
  return PENDING_MIGRATION_INDEXES.every((name) =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name)),
  );
}

function removePendingMigration(databasePath: string): void {
  const oldDatabase = new DatabaseSync(databasePath);
  try {
    for (const name of PENDING_MIGRATION_INDEXES) oldDatabase.exec(`DROP INDEX ${name}`);
    oldDatabase.prepare("DELETE FROM schema_migrations WHERE version = ?").run(PENDING_MIGRATION_VERSION);
  } finally {
    oldDatabase.close();
  }
}

function backupFiles(backupDirectory: string): string[] {
  return existsSync(backupDirectory) ? readdirSync(backupDirectory).filter((name) => name.endsWith(".sqlite")) : [];
}

function openFailure(open: () => void): unknown {
  try {
    open();
  } catch (error) {
    return error;
  }
  return undefined;
}

function migrationBackups(backupDirectory: string): string[] {
  return backupFiles(backupDirectory).filter((name) => name.includes("pre-migration-v"));
}

function createOldSchemaSandbox(): { sandbox: BarrierSandbox; databasePath: string; backupDirectory: string } {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  const databasePath = join(sandbox.root, "work", "work-intelligence.sqlite");
  createOldSchemaDatabase(databasePath, join(sandbox.root, "orchard"));
  return { sandbox, databasePath, backupDirectory: join(sandbox.root, "work", "backups") };
}

function holdWriteLock(databasePath: string): { release: () => void } {
  const holder = new DatabaseSync(databasePath);
  holder.exec("BEGIN IMMEDIATE");
  return {
    release: () => {
      holder.exec("ROLLBACK");
      holder.close();
    },
  };
}

/** A rollback-journal database one migration behind, as a file from before the switch to WAL is. */
function rollbackJournalDatabaseBehind(): ReturnType<typeof createDatabasePaths> {
  const paths = createDatabasePaths();
  new WorkIntelligenceStore(paths.databasePath).close();
  removePendingMigration(paths.databasePath);
  const legacy = new DatabaseSync(paths.databasePath);
  try {
    legacy.exec("PRAGMA journal_mode = DELETE");
  } finally {
    legacy.close();
  }
  return paths;
}

/**
 * Lets nothing in a folder be removed, as a scanner holding a file open does on Windows: a folder without write
 * permission, or `chattr +i` where permissions do not bind (root). Undefined where neither works (Windows, a file
 * system without the flag).
 */
function lockFolder(directory: string): (() => void) | undefined {
  if (process.platform === "win32") return undefined;
  chmodSync(directory, 0o555);
  const probe = join(directory, "lock-probe");
  try {
    writeFileSync(probe, "");
  } catch {
    return () => chmodSync(directory, 0o755);
  }
  rmSync(probe);
  chmodSync(directory, 0o755);
  try {
    execFileSync("chattr", ["+i", directory], { stdio: "ignore" });
  } catch {
    return undefined;
  }
  return () => execFileSync("chattr", ["-i", directory], { stdio: "ignore" });
}

/**
 * Fails the upgrade's transaction at its first statement after the backup (`failure`), or lets it run to `COMMIT`;
 * `atStatement` runs just before `COMMIT` or `ROLLBACK` reaches SQLite.
 */
function interceptUpgrade(
  db: DatabaseSync,
  options: { failure?: Error; atStatement?: (sql: "COMMIT" | "ROLLBACK") => void },
): void {
  const exec = db.exec.bind(db);
  let inTransaction = false;
  let failed = false;
  db.exec = (sql: string) => {
    if (sql === "BEGIN IMMEDIATE") inTransaction = true;
    else if (inTransaction && (sql === "COMMIT" || sql === "ROLLBACK")) {
      inTransaction = false;
      options.atStatement?.(sql);
    } else if (inTransaction && options.failure && !failed && !sql.trimStart().startsWith("PRAGMA")) {
      failed = true;
      throw options.failure;
    }
    return exec(sql);
  };
}

function readVersionsAfterReopen(databasePath: string): { pending: boolean; integrity: unknown; journal: boolean } {
  const reopened = new DatabaseSync(databasePath);
  try {
    return {
      pending: !hasSchemaVersion(reopened, PENDING_MIGRATION_VERSION),
      integrity: reopened.prepare("PRAGMA quick_check").get(),
      journal: existsSync(`${databasePath}-journal`),
    };
  } finally {
    reopened.close();
  }
}

describe("database initialization", () => {
  it("configures the cache size on a newly opened store connection", () => {
    const store = new WorkIntelligenceStore(":memory:");
    try {
      const db = (store as unknown as { db: DatabaseSync }).db;
      expect(db.prepare("PRAGMA cache_size").get()).toEqual({ cache_size: -16000 });
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    } finally {
      store.close();
    }
  });

  it("configures the shared cache and busy timeout on a read-only store connection", () => {
    const paths = createDatabasePaths();
    const initialized = new WorkIntelligenceStore(paths.databasePath);
    initialized.close();

    const store = new WorkIntelligenceStore(paths.databasePath, {
      mode: "read-only",
      expectedSchemaVersion: LATEST_SCHEMA_VERSION,
    });
    try {
      const db = (store as unknown as { db: DatabaseSync }).db;
      expect(db.prepare("PRAGMA cache_size").get()).toEqual({ cache_size: -16000 });
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    } finally {
      store.close();
    }
  });

  it("backs up a file database with the pending version tag before applying its migration", () => {
    const paths = createDatabasePaths();
    const initialStore = new WorkIntelligenceStore(paths.databasePath, {
      backup: { directory: paths.backupDirectory },
    });
    expect(initialStore.listBackups()).toMatchObject({ outcome: "database_backups", backups: [] });
    initialStore.close();

    const oldDatabase = new DatabaseSync(paths.databasePath);
    for (const name of PENDING_MIGRATION_INDEXES) oldDatabase.exec(`DROP INDEX ${name}`);
    oldDatabase.prepare("DELETE FROM schema_migrations WHERE version = ?").run(PENDING_MIGRATION_VERSION);
    expect(hasSchemaVersion(oldDatabase, PENDING_MIGRATION_VERSION)).toBe(false);
    expect(maxSchemaVersion(oldDatabase)).toBe(LATEST_SCHEMA_VERSION);
    oldDatabase.close();

    const upgradedStore = new WorkIntelligenceStore(paths.databasePath, {
      backup: { directory: paths.backupDirectory, keep: 2 },
    });
    try {
      const backups = upgradedStore.listBackups();
      expect(backups.outcome).toBe("database_backups");
      if (backups.outcome !== "database_backups") {
        throw new Error("Expected the migration backup to be available");
      }
      expect(backups.backups).toHaveLength(1);
      expect(backups.backups[0]).toMatchObject({ kind: "migration" });
      expect(backups.backups[0]?.fileName).toContain(`pre-migration-v${PENDING_MIGRATION_VERSION}-`);

      const snapshotPath = join(paths.backupDirectory, backups.backups[0]?.fileName ?? "");
      const snapshot = new DatabaseSync(snapshotPath, { readOnly: true });
      try {
        expect(hasSchemaVersion(snapshot, PENDING_MIGRATION_VERSION)).toBe(false);
        expect(maxSchemaVersion(snapshot)).toBe(LATEST_SCHEMA_VERSION);
        expect(hasPendingIndexes(snapshot)).toBe(false);
      } finally {
        snapshot.close();
      }

      const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
      try {
        expect(maxSchemaVersion(upgraded)).toBe(LATEST_SCHEMA_VERSION);
        expect(hasSchemaVersion(upgraded, PENDING_MIGRATION_VERSION)).toBe(true);
        expect(hasPendingIndexes(upgraded)).toBe(true);
      } finally {
        upgraded.close();
      }
    } finally {
      upgradedStore.close();
    }
  });

  it("rejects a database from a newer schema before it changes the database or creates a backup", () => {
    const paths = createDatabasePaths();
    const initialStore = new WorkIntelligenceStore(paths.databasePath, {
      backup: { directory: paths.backupDirectory },
    });
    initialStore.close();

    const futureVersion = LATEST_SCHEMA_VERSION + 1;
    const seed = new DatabaseSync(paths.databasePath);
    seed
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
      .run(futureVersion, "future-test-migration", "2026-09-25T00:00:00.000Z");
    const originalTables = (
      seed.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>
    ).map((row) => row.name);
    const originalVersions = seed
      .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version")
      .all();
    seed.close();

    let caught: unknown;
    try {
      const store = new WorkIntelligenceStore(paths.databasePath, { backup: { directory: paths.backupDirectory } });
      store.close();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DatabaseInitializationError);
    expect(caught).toMatchObject({
      code: "DATABASE_SCHEMA_VERSION_TOO_NEW",
      upgrade: { database: "unchanged", backup: "none" },
    });
    expect(caught).toHaveProperty("message", expect.stringContaining("請更新 Work Intelligence"));
    expect(existsSync(paths.backupDirectory)).toBe(false);

    const reopened = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      const tables = (
        reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      const versions = reopened
        .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version")
        .all();
      expect(tables).toEqual(originalTables);
      expect(versions).toEqual(originalVersions);
    } finally {
      reopened.close();
    }
  });

  it("stops before migrating when the pre-migration backup cannot be written", () => {
    const paths = createDatabasePaths();
    const initialStore = new WorkIntelligenceStore(paths.databasePath);
    initialStore.close();

    const oldDatabase = new DatabaseSync(paths.databasePath);
    for (const name of PENDING_MIGRATION_INDEXES) oldDatabase.exec(`DROP INDEX ${name}`);
    oldDatabase.prepare("DELETE FROM schema_migrations WHERE version = ?").run(PENDING_MIGRATION_VERSION);
    oldDatabase.close();
    writeFileSync(paths.backupDirectory, "the backup directory is unavailable", "utf8");

    let caught: unknown;
    try {
      const store = new WorkIntelligenceStore(paths.databasePath, { backup: { directory: paths.backupDirectory } });
      store.close();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DatabaseInitializationError);
    expect(caught).toMatchObject({
      code: "DATABASE_MIGRATION_BACKUP_FAILED",
      upgrade: { database: "unchanged", backup: "none" },
    });
    expect((caught as Error).message).not.toContain("ENOTDIR");

    const unchanged = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(maxSchemaVersion(unchanged)).toBe(LATEST_SCHEMA_VERSION);
      expect(hasSchemaVersion(unchanged, PENDING_MIGRATION_VERSION)).toBe(false);
      expect(hasPendingIndexes(unchanged)).toBe(false);
    } finally {
      unchanged.close();
    }

    const writer = new DatabaseSync(paths.databasePath);
    try {
      writer.exec("PRAGMA busy_timeout = 0");
      writer.exec("BEGIN IMMEDIATE");
      writer.exec("ROLLBACK");
    } finally {
      writer.close();
    }
  });

  it("writes no second backup when another process migrates between the unlocked check and the lock", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    removePendingMigration(paths.databasePath);
    // The factory's 5 s wait is what the upgrade must give back after its own lock wait.
    const db = openDatabaseConnection(paths.databasePath);
    const racing = new Proxy(db, {
      get(target, property) {
        const value = Reflect.get(target, property, target) as unknown;
        if (property !== "exec") return typeof value === "function" ? value.bind(target) : value;
        return (sql: string) => {
          if (sql === "PRAGMA journal_mode = WAL;") {
            const other = new DatabaseSync(paths.databasePath);
            try {
              initializeWorkIntelligenceDatabase(other, paths.databasePath, { directory: paths.backupDirectory });
            } finally {
              other.close();
            }
          }
          return target.exec(sql);
        };
      },
    });

    try {
      expect(() =>
        initializeWorkIntelligenceDatabase(racing, paths.databasePath, { directory: paths.backupDirectory }),
      ).not.toThrow();
      expect(hasSchemaVersion(db, PENDING_MIGRATION_VERSION)).toBe(true);
      expect(hasPendingIndexes(db)).toBe(true);
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    } finally {
      db.close();
    }
    expect(migrationBackups(paths.backupDirectory)).toHaveLength(1);
    expect(backupFiles(paths.backupDirectory)).toHaveLength(1);
  });

  it("keeps a backup for each upgrade of a pending-migration database, and a current database is a no-op", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    removePendingMigration(paths.databasePath);

    const open = (): void => {
      const db = new DatabaseSync(paths.databasePath);
      try {
        initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory });
      } finally {
        db.close();
      }
    };
    open();
    expect(backupFiles(paths.backupDirectory)).toHaveLength(1);
    open();
    expect(backupFiles(paths.backupDirectory)).toHaveLength(1);

    removePendingMigration(paths.databasePath);
    open();
    expect(backupFiles(paths.backupDirectory)).toHaveLength(2);
    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(hasSchemaVersion(upgraded, PENDING_MIGRATION_VERSION)).toBe(true);
    } finally {
      upgraded.close();
    }
  });

  it("opens a current database for reads while another connection holds the write lock", () => {
    const paths = createDatabasePaths();
    const initialStore = new WorkIntelligenceStore(paths.databasePath, {
      backup: { directory: paths.backupDirectory },
    });
    initialStore.addProject("Locked reader", join(paths.root, "locked-reader"));
    initialStore.close();

    const lock = holdWriteLock(paths.databasePath);
    try {
      const store = new WorkIntelligenceStore(paths.databasePath, { backup: { directory: paths.backupDirectory } });
      try {
        expect(store.listProjects().map((project) => project.name)).toEqual(["Locked reader"]);
      } finally {
        store.close();
      }
    } finally {
      lock.release();
    }
    expect(backupFiles(paths.backupDirectory)).toEqual([]);
  });

  it("answers DATABASE_BUSY without a backup while a pending migration waits for the lock, then migrates once released", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    removePendingMigration(paths.databasePath);

    const lock = holdWriteLock(paths.databasePath);
    let busy: unknown;
    const waiting = openDatabaseConnection(paths.databasePath);
    try {
      busy = openFailure(() =>
        initializeWorkIntelligenceDatabase(
          waiting,
          paths.databasePath,
          { directory: paths.backupDirectory },
          { lockTimeoutMs: 100 },
        ),
      );
      expect(waiting.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    } finally {
      waiting.close();
      lock.release();
    }
    expect(busy).toBeInstanceOf(DatabaseInitializationError);
    expect(busy).toMatchObject({ code: "DATABASE_BUSY", message: "資料庫暫時忙碌，請稍後再試" });
    expect(backupFiles(paths.backupDirectory)).toEqual([]);

    const store = new WorkIntelligenceStore(paths.databasePath, { backup: { directory: paths.backupDirectory } });
    store.close();
    expect(backupFiles(paths.backupDirectory)).toHaveLength(1);
    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(hasSchemaVersion(upgraded, PENDING_MIGRATION_VERSION)).toBe(true);
      expect(hasPendingIndexes(upgraded)).toBe(true);
    } finally {
      upgraded.close();
    }
  });

  it("waits longer than the usual busy timeout for the lock only while a migration is pending", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    const lock = holdWriteLock(paths.databasePath);
    const current = new DatabaseSync(paths.databasePath);
    try {
      const startedAt = Date.now();
      expect(() =>
        initializeWorkIntelligenceDatabase(
          current,
          paths.databasePath,
          { directory: paths.backupDirectory },
          { lockTimeoutMs: 60_000 },
        ),
      ).not.toThrow();
      expect(Date.now() - startedAt).toBeLessThan(2000);
    } finally {
      current.close();
      lock.release();
    }
  });

  it("backs up a rollback-journal database under the migration lock", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    removePendingMigration(paths.databasePath);
    const legacy = new DatabaseSync(paths.databasePath);
    try {
      legacy.exec("PRAGMA journal_mode = DELETE");
      expect(legacy.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "delete" });
    } finally {
      legacy.close();
    }

    const db = new DatabaseSync(paths.databasePath);
    try {
      initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory });
      expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
      expect(hasPendingIndexes(db)).toBe(true);
    } finally {
      db.close();
    }
    const backups = migrationBackups(paths.backupDirectory);
    expect(backups).toHaveLength(1);
    const snapshot = new DatabaseSync(join(paths.backupDirectory, backups[0]!), { readOnly: true });
    try {
      expect(hasPendingIndexes(snapshot)).toBe(false);
      expect(snapshot.prepare("PRAGMA quick_check").get()).toEqual({ quick_check: "ok" });
    } finally {
      snapshot.close();
    }
  });

  it.each([2, 3])(
    "writes one pre-migration backup when %i processes open an old database at the same moment",
    async (processCount) => {
      const { sandbox, databasePath, backupDirectory } = createOldSchemaSandbox();
      const seed = new DatabaseSync(databasePath);
      try {
        backupDatabase(seed, databasePath, { directory: backupDirectory });
        backupBeforeWrite(seed, databasePath, "project_deletion", { directory: backupDirectory }).keep();
      } finally {
        seed.close();
      }
      const existing = backupFiles(backupDirectory);
      expect(existing).toHaveLength(2);

      const children = Array.from({ length: processCount }, () =>
        sandbox.spawnIpc(WORKER, ["open-store", databasePath, backupDirectory]),
      );
      await Promise.all(children.map((child) => child.waitFor("ready")));
      for (const child of children) child.send({ type: "go" });
      await Promise.all(children.map((child) => child.waitFor("done")));

      const after = backupFiles(backupDirectory);
      const migration = after.filter((name) => name.includes("pre-migration-v"));
      expect(migration).toHaveLength(1);
      expect(migration[0]).toContain(`pre-migration-v${migrationsAfter(INTERRUPTED_UPGRADE_FROM)[0]}-`);
      expect(after.filter((name) => /-\d+\.sqlite$/.test(name))).toEqual([]);
      expect([...after].sort()).toEqual([...existing, ...migration].sort());
      expect(listDatabaseBackups(databasePath, backupDirectory)).toHaveLength(3);
      expect(inspectDatabase(join(backupDirectory, migration[0]!)).highestMigration).toBe(INTERRUPTED_UPGRADE_FROM);
      expect(inspectDatabase(databasePath)).toMatchObject({ integrity: "ok", highestMigration: LATEST_SCHEMA_VERSION });
    },
    60_000,
  );

  it("answers DATABASE_BUSY, not a backup failure, while another process holds the migration lock, and succeeds on retry", async () => {
    const { sandbox, databasePath, backupDirectory } = createOldSchemaSandbox();
    const winner = sandbox.spawnIpc(WORKER, ["hold-backup", databasePath, backupDirectory]);
    await winner.waitFor("mid");

    const loser = new DatabaseSync(databasePath);
    let caught: unknown;
    try {
      caught = openFailure(() =>
        initializeWorkIntelligenceDatabase(loser, databasePath, { directory: backupDirectory }, { lockTimeoutMs: 200 }),
      );
    } finally {
      loser.close();
    }
    expect(caught).toBeInstanceOf(DatabaseInitializationError);
    expect(caught).toMatchObject({ code: "DATABASE_BUSY" });
    expect(migrationBackups(backupDirectory)).toEqual([]);

    winner.child.kill("SIGKILL");
    await winner.exited;

    const retry = new DatabaseSync(databasePath);
    try {
      initializeWorkIntelligenceDatabase(retry, databasePath, { directory: backupDirectory });
    } finally {
      retry.close();
    }
    expect(migrationBackups(backupDirectory)).toHaveLength(1);
    expect(inspectDatabase(databasePath)).toMatchObject({ integrity: "ok", highestMigration: LATEST_SCHEMA_VERSION });
  }, 60_000);

  it("initializes a current database through a read-only connection without writing", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    const db = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(() => initializeWorkIntelligenceDatabase(db, paths.databasePath)).not.toThrow();
      expect(maxSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    } finally {
      db.close();
    }
  });

  it("reports a pending migration on a read-only database as DATABASE_READ_ONLY before writing a backup", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    removePendingMigration(paths.databasePath);
    const db = new DatabaseSync(paths.databasePath, { readOnly: true });
    let caught: unknown;
    try {
      caught = openFailure(() =>
        initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory }),
      );
      expect(hasSchemaVersion(db, PENDING_MIGRATION_VERSION)).toBe(false);
    } finally {
      db.close();
    }
    expect(caught).toBeInstanceOf(DatabaseInitializationError);
    expect(caught).toMatchObject({ code: "DATABASE_READ_ONLY" });
    expect((caught as Error).message).not.toMatch(/sqlite|readonly database/i);
    expect(backupFiles(paths.backupDirectory)).toEqual([]);
  });

  it("repairs a current-version database whose base schema lost an index through the write path", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    const damaged = new DatabaseSync(paths.databasePath);
    damaged.exec("DROP INDEX idx_projects_status");
    damaged.close();

    new WorkIntelligenceStore(paths.databasePath).close();
    const repaired = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(repaired.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_projects_status'").get()).toEqual({
        name: "idx_projects_status",
      });
    } finally {
      repaired.close();
    }
  });

  // M-1 (B32 round 9): a failed upgrade removes its backup only when the file is shown to be as the backup copied it.
  // Here the rollback cannot delete the journal (a scanner holding the folder), so SQLite is left in its error state with
  // a hot journal beside the file; until it is played back the file may hold half an upgrade, so the backup stays.
  it("keeps the backup when a failed upgrade's rollback leaves a hot journal", (context) => {
    const paths = rollbackJournalDatabaseBehind();
    const db = new DatabaseSync(paths.databasePath);
    let unlock: (() => void) | undefined;
    let locked = true;
    interceptUpgrade(db, {
      failure: new Error("injected migration failure"),
      atStatement: (sql) => {
        if (sql !== "ROLLBACK") return;
        unlock = lockFolder(paths.root);
        locked = unlock !== undefined;
      },
    });
    let failure: unknown;
    try {
      failure = openFailure(() =>
        initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory }),
      );
    } finally {
      unlock?.();
    }
    if (!locked) context.skip();
    db.close();
    expect(failure).toBeInstanceOf(DatabaseInitializationError);
    expect(failure).toMatchObject({ code: "DATABASE_MIGRATION_FAILED" });
    expect((failure as Error).message).toContain("無法確認資料庫仍是更新前的版本");
    expect((failure as Error).message).not.toContain("已刪除");
    expect(migrationBackups(paths.backupDirectory)).toHaveLength(1);
    // Opened again, SQLite plays the journal back: the file is the one before the upgrade.
    expect(readVersionsAfterReopen(paths.databasePath)).toEqual({
      pending: true,
      integrity: { quick_check: "ok" },
      journal: false,
    });
  });

  // M-1 (B32 round 9): COMMIT decides which side of the upgrade the file is on, so an error there keeps the backup. A
  // journal COMMIT cannot delete answers a classified error that points at the disk, not SQLite's bare I/O error.
  it("keeps the backup and points at the disk when COMMIT fails on an I/O error", (context) => {
    const paths = rollbackJournalDatabaseBehind();
    const db = new DatabaseSync(paths.databasePath);
    let unlock: (() => void) | undefined;
    let locked = true;
    interceptUpgrade(db, {
      atStatement: (sql) => {
        if (sql !== "COMMIT") return;
        unlock = lockFolder(paths.root);
        locked = unlock !== undefined;
      },
    });
    let failure: unknown;
    try {
      failure = openFailure(() =>
        initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory }),
      );
    } finally {
      unlock?.();
    }
    if (!locked) context.skip();
    db.close();
    expect(failure).toBeInstanceOf(DatabaseInitializationError);
    expect(failure).toMatchObject({ code: "DATABASE_MIGRATION_FAILED" });
    expect((failure as Error).message).toContain("磁碟");
    expect((failure as Error).message).not.toContain("請更新 Work Intelligence");
    expect(migrationBackups(paths.backupDirectory)).toHaveLength(1);
    expect(readVersionsAfterReopen(paths.databasePath)).toEqual({
      pending: true,
      integrity: { quick_check: "ok" },
      journal: false,
    });
  });

  // M-1 (B32 round 9): in WAL an error from COMMIT does not say whether the commit frame reached the disk (its sync
  // failed), where a later recovery would replay it, and the connection cannot see it. Here COMMIT is answered with an
  // I/O error after the transaction was rolled back, so nothing shows a change: the backup still stays.
  it("keeps the backup when COMMIT fails on a WAL file, whose commit may reach the disk unseen", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    removePendingMigration(paths.databasePath);
    const db = new DatabaseSync(paths.databasePath);
    const exec = db.exec.bind(db);
    db.exec = (sql: string) => {
      if (sql !== "COMMIT") return exec(sql);
      exec("ROLLBACK");
      throw Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 1034 });
    };
    const failure = openFailure(() =>
      initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory }),
    );
    db.close();
    expect(failure).toMatchObject({
      code: "DATABASE_MIGRATION_FAILED",
      upgrade: { database: "unconfirmed", backup: "kept" },
    });
    expect((failure as Error).message).toContain("無法確認資料庫仍是更新前的版本");
    expect(migrationBackups(paths.backupDirectory)).toHaveLength(1);
  });

  // L-1 (red team on B32 round 9): an upgrade whose outcome cannot be confirmed keeps its backup and prunes nothing, so
  // older, different pre-upgrade backups are not pushed out by a copy that only duplicates the file. The next attempt
  // finds that copy and uses it again, so the folder does not grow either (#676).
  it("keeps older pre-upgrade backups when upgrades fail without a confirmed rollback", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    removePendingMigration(paths.databasePath);
    mkdirSync(paths.backupDirectory, { recursive: true });
    const older = ["v40-20250101T000000Z", "v44-20250601T000000Z"].map(
      (stamp) => `work-intelligence-pre-migration-${stamp}.sqlite`,
    );
    const source = new DatabaseSync(paths.databasePath);
    for (const name of older) source.prepare("VACUUM INTO ?").run(join(paths.backupDirectory, name));
    // Of an earlier state: a copy of the one the upgrade starts from would be used again (#676).
    source.exec("UPDATE change_revisions SET data_revision = data_revision + 1");
    source.close();
    const left: string[][] = [];
    for (const attempt of [1, 2]) {
      const db = new DatabaseSync(paths.databasePath);
      const exec = db.exec.bind(db);
      db.exec = (sql: string) => {
        if (sql !== "COMMIT") return exec(sql);
        exec("ROLLBACK");
        throw Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 1034 });
      };
      const failure = openFailure(() =>
        initializeWorkIntelligenceDatabase(db, paths.databasePath, {
          directory: paths.backupDirectory,
        }),
      );
      db.close();
      expect(failure, `attempt ${attempt}`).toMatchObject({ code: "DATABASE_MIGRATION_FAILED" });
      left.push(migrationBackups(paths.backupDirectory).sort());
    }
    // The first failure removes nothing: both older backups and its own are there.
    expect(left[0]).toEqual(expect.arrayContaining(older));
    expect(left[0]).toHaveLength(3);
    // The second attempt starts from the same state: it writes nothing and removes nothing.
    expect(left[1]).toEqual(left[0]);
  });

  // L-2 (red team on B32 round 9): a transaction left open (here ROLLBACK fails and the error is swallowed) reads its own
  // writes, so a read finding the migrations from before proves nothing: the backup stays.
  it("keeps the backup when the failed upgrade's transaction is still open", () => {
    const paths = rollbackJournalDatabaseBehind();
    const db = new DatabaseSync(paths.databasePath);
    interceptUpgrade(db, {
      failure: new Error("injected migration failure"),
      atStatement: (sql) => {
        if (sql === "ROLLBACK") throw new Error("injected rollback failure");
      },
    });
    const failure = openFailure(() =>
      initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory }),
    );
    const open = db.isTransaction;
    db.close();
    expect(open).toBe(true);
    expect(failure).toMatchObject({
      code: "DATABASE_MIGRATION_FAILED",
      upgrade: { database: "unconfirmed", backup: "kept" },
    });
    expect((failure as Error).message).toContain("無法確認資料庫仍是更新前的版本");
    expect(migrationBackups(paths.backupDirectory)).toHaveLength(1);
    expect(readVersionsAfterReopen(paths.databasePath).pending).toBe(true);
  });

  // #677 round 3, M2: upgrade facts describe an upgrade. A current rollback-journal file (a restored backup: VACUUM INTO
  // writes that header) only needs the switch to WAL; when another program holds the write lock, the open fails busy
  // without facts, so the App shows its plain busy text and retries instead of "still at the earlier version" and an
  // update button. The same lock on a file with an upgrade pending still carries them.
  it("gives a lock met by a current file no upgrade facts, and one met by a pending upgrade its facts", () => {
    const facts = (pending: boolean) => {
      const paths = createDatabasePaths();
      new WorkIntelligenceStore(paths.databasePath).close();
      if (pending) removePendingMigration(paths.databasePath);
      const rollbackJournal = new DatabaseSync(paths.databasePath);
      rollbackJournal.exec("PRAGMA journal_mode = DELETE");
      rollbackJournal.close();
      const holder = new DatabaseSync(paths.databasePath);
      holder.exec("BEGIN IMMEDIATE");
      const db = new DatabaseSync(paths.databasePath);
      const failure = openFailure(() =>
        initializeWorkIntelligenceDatabase(
          db,
          paths.databasePath,
          { directory: paths.backupDirectory },
          { lockTimeoutMs: 50 },
        ),
      );
      db.close();
      holder.exec("ROLLBACK");
      holder.close();
      expect(failure).toMatchObject({ code: "DATABASE_BUSY" });
      expect(readVersionsAfterReopen(paths.databasePath).pending).toBe(pending);
      return (failure as DatabaseInitializationError).upgrade;
    };
    expect(facts(false)).toBeUndefined();
    expect(facts(true)).toEqual({ database: "unchanged", backup: "none" });
  }, 60_000);

  // #677: a stop decided under the write lock (here the App's fence) carries what was seen of the file, like any other.
  it("carries the facts of a stop under the lock: a revoked upgrade left the file and wrote no backup", () => {
    const paths = createDatabasePaths();
    new WorkIntelligenceStore(paths.databasePath).close();
    removePendingMigration(paths.databasePath);
    const db = new DatabaseSync(paths.databasePath);
    const failure = openFailure(() =>
      initializeWorkIntelligenceDatabase(
        db,
        paths.databasePath,
        { directory: paths.backupDirectory },
        { upgradeFence: () => "revoked" },
      ),
    );
    db.close();
    expect(failure).toMatchObject({
      code: "DATABASE_UPGRADE_REVOKED",
      upgrade: { database: "unchanged", backup: "none" },
    });
    expect(migrationBackups(paths.backupDirectory)).toEqual([]);
  });

  // External red team on B32 round 9: a full disk went straight to removing the backup. It follows the same decision
  // now; the error only names the cause. A disk that fills at COMMIT, where the rollback cannot be shown (a WAL commit
  // frame may be on disk; a rollback-journal file keeps a hot journal SQLite cannot delete), keeps the backup, and the
  // message does not say the file is unchanged.
  const diskFull = (): Error =>
    Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 });
  for (const mode of ["wal", "rollback journal"] as const) {
    it(`keeps the backup when the disk fills at COMMIT and the rollback cannot be shown (${mode})`, (context) => {
      const paths = mode === "wal" ? createDatabasePaths() : rollbackJournalDatabaseBehind();
      if (mode === "wal") {
        new WorkIntelligenceStore(paths.databasePath).close();
        removePendingMigration(paths.databasePath);
      }
      const db = new DatabaseSync(paths.databasePath);
      const exec = db.exec.bind(db);
      let unlock: (() => void) | undefined;
      let locked = true;
      db.exec = (sql: string) => {
        if (sql !== "COMMIT") return exec(sql);
        if (mode === "wal") exec("ROLLBACK");
        else {
          unlock = lockFolder(paths.root);
          locked = unlock !== undefined;
          try {
            exec("COMMIT");
          } catch {
            // The journal cannot be deleted; the error reported is the full disk's.
          }
        }
        throw diskFull();
      };
      let failure: unknown;
      try {
        failure = openFailure(() =>
          initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory }),
        );
      } finally {
        unlock?.();
      }
      if (!locked) context.skip();
      db.close();
      expect(failure).toMatchObject({ code: "DATABASE_DISK_FULL" });
      expect((failure as Error).message).toContain("無法確認資料庫仍是更新前的版本");
      expect((failure as Error).message).toContain("已保留");
      expect((failure as Error).message).not.toContain("沒有任何變更");
      expect((failure as Error).message).not.toContain("刪除了這次寫出的更新前備份");
      expect(migrationBackups(paths.backupDirectory)).toHaveLength(1);
      expect(readVersionsAfterReopen(paths.databasePath)).toMatchObject({
        pending: true,
        integrity: { quick_check: "ok" },
      });
    });
  }

  // The backup of the state the file still has is the next attempt's (#676), after a full disk too.
  it("keeps the backup when the disk fills inside the upgrade and the rollback is shown", () => {
    const paths = rollbackJournalDatabaseBehind();
    const db = new DatabaseSync(paths.databasePath);
    interceptUpgrade(db, { failure: diskFull() });
    const failure = openFailure(() =>
      initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory }),
    );
    db.close();
    expect(failure).toMatchObject({ code: "DATABASE_DISK_FULL", upgrade: { database: "unchanged", backup: "kept" } });
    expect((failure as Error).message).toContain("沒有任何變更");
    expect((failure as Error).message).toContain("下次更新會沿用這一份，不會多留一份");
    expect(migrationBackups(paths.backupDirectory)).toHaveLength(1);
  });

  // L-2 (B32 round 9): a backup that cannot be removed (a scanner reading the file it just wrote) is kept, and the
  // upgrade still answers DATABASE_MIGRATION_FAILED, not the file system's error.
  it("keeps the backup, and its own error, when the rolled-back upgrade's backup cannot be removed", (context) => {
    const paths = rollbackJournalDatabaseBehind();
    const db = new DatabaseSync(paths.databasePath);
    let unlock: (() => void) | undefined;
    let locked = true;
    interceptUpgrade(db, {
      failure: new Error("injected migration failure"),
      atStatement: (sql) => {
        if (sql !== "ROLLBACK") return;
        unlock = lockFolder(paths.backupDirectory);
        locked = unlock !== undefined;
      },
    });
    let failure: unknown;
    try {
      failure = openFailure(() =>
        initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory }),
      );
    } finally {
      unlock?.();
    }
    if (!locked) context.skip();
    db.close();
    expect(failure).toBeInstanceOf(DatabaseInitializationError);
    expect(failure).toMatchObject({ code: "DATABASE_MIGRATION_FAILED" });
    expect((failure as Error).message).toContain("資料庫仍是更新前的版本");
    expect((failure as Error).message).not.toContain("已刪除");
    expect(migrationBackups(paths.backupDirectory)).toHaveLength(1);
    expect(readVersionsAfterReopen(paths.databasePath).pending).toBe(true);
  });

  // M-1 and N-1 (B32 round 9): a rollback that took is shown by reading the file's versions on the connection and by no
  // hot journal beside it; the backup, a copy of the file as it still is, is the next attempt's. An I/O error points at the
  // disk: updating Work Intelligence would not help it.
  it.each([
    ["an error in the migration", new Error("injected migration failure"), "請更新 Work Intelligence"],
    [
      "an I/O error",
      Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 778 }),
      "請確認資料庫所在的磁碟",
    ],
  ])("keeps the backup of an upgrade that rolled back on %s for the next attempt", (_name, injected, advice) => {
    const paths = rollbackJournalDatabaseBehind();
    const db = new DatabaseSync(paths.databasePath);
    interceptUpgrade(db, { failure: injected });
    const failure = openFailure(() =>
      initializeWorkIntelligenceDatabase(db, paths.databasePath, { directory: paths.backupDirectory }),
    );
    db.close();
    expect(failure).toMatchObject({
      code: "DATABASE_MIGRATION_FAILED",
      upgrade: { database: "unchanged", backup: "kept" },
    });
    expect((failure as Error).message).toContain("更新前的備份已保留");
    expect((failure as Error).message).toContain(advice);
    expect(migrationBackups(paths.backupDirectory)).toHaveLength(1);
    expect(readVersionsAfterReopen(paths.databasePath)).toEqual({
      pending: true,
      integrity: { quick_check: "ok" },
      journal: false,
    });
  });

  it("refuses to create a missing database when requireExistingDatabase is set, and still opens an existing one", () => {
    const paths = createDatabasePaths();
    const options = { requireExistingDatabase: true };
    expect(() => new WorkIntelligenceStore(paths.databasePath, options)).toThrow(
      expect.objectContaining({ code: "DATABASE_FILE_MISSING" }),
    );
    expect(existsSync(paths.databasePath)).toBe(false);

    new WorkIntelligenceStore(paths.databasePath).close();
    new WorkIntelligenceStore(paths.databasePath, options).close();
  });
});

// A writable connection makes SQLite apply a hot rollback journal, and nothing shows whether that journal belongs to the
// file. Every writer outside the App's own undo looks read-only first and stops where SQLite itself calls the journal
// hot. A journal SQLite does not call hot (beside an empty file) is no stop; files left where there is no database file
// at all are.
describe("writers stop at an unfinished change they cannot attribute", () => {
  function filesOf(root: string): Record<string, string> {
    return Object.fromEntries(
      readdirSync(root)
        .filter((name) => name.startsWith("work-intelligence.sqlite"))
        .sort()
        .map((name) => [name, readFileSync(join(root, name)).toString("base64")]),
    );
  }

  /** A write cut off in a rollback-journal copy of the database leaves its hot journal beside it. */
  function hotJournal(databasePath: string): void {
    new WorkIntelligenceStore(databasePath).close();
    const writer = new DatabaseSync(databasePath);
    writer.exec("PRAGMA journal_mode = DELETE");
    writer.close();
    spawnSync(process.execPath, [
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const db = new DatabaseSync(${JSON.stringify(databasePath)});
       db.exec("PRAGMA cache_size = 2; BEGIN IMMEDIATE; CREATE TABLE half_done (v BLOB)");
       db.exec("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000) INSERT INTO half_done SELECT randomblob(600) FROM c");
       process.kill(process.pid, "SIGKILL");`,
    ]);
  }

  const writers: Record<string, (databasePath: string) => unknown> = {
    store: (databasePath) => new WorkIntelligenceStore(databasePath).close(),
    "existing-database store": (databasePath) =>
      new WorkIntelligenceStore(databasePath, {
        mode: "existing",
        expectedSchemaVersion: LATEST_SCHEMA_VERSION,
      }).close(),
    maintainDatabase: (databasePath) => maintainDatabase({ databasePath }),
    repairStoredTimes: (databasePath) => repairStoredTimes({ databasePath }),
    redactDatabase: (databasePath) => redactDatabase({ databasePath, apply: true }),
  };

  it.each(Object.keys(writers))("%s: a hot journal stops it before anything is written", (writer) => {
    const { root, databasePath } = createDatabasePaths();
    hotJournal(databasePath);
    expect(existsSync(`${databasePath}-journal`)).toBe(true);
    const before = filesOf(root);
    expect(openFailure(() => writers[writer]!(databasePath))).toMatchObject({ code: "DATABASE_NEEDS_RECOVERY" });
    expect(filesOf(root)).toEqual(before);
  });

  it("gives the stopped database and the newest pre-upgrade backup each on a line of its own", () => {
    const { root, databasePath, backupDirectory } = createDatabasePaths();
    hotJournal(databasePath);
    mkdirSync(backupDirectory, { recursive: true });
    const older = "work-intelligence-pre-migration-v40-20260101T000000Z.sqlite";
    const newest = "work-intelligence-pre-migration-v41-20260201T000000Z.sqlite";
    for (const name of [older, newest, "work-intelligence-manual-20260301T000000Z.sqlite"]) {
      writeFileSync(join(backupDirectory, name), "");
    }
    const before = filesOf(root);
    const failure = openFailure(() => new WorkIntelligenceStore(databasePath).close()) as Error;
    expect(failure).toMatchObject({ code: "DATABASE_NEEDS_RECOVERY" });
    const lines = failure.message.split("\n");
    expect(lines[lines.indexOf("停下的資料庫：") + 1]).toBe(databasePath);
    expect(lines[lines.indexOf("最新的更新前備份：") + 1]).toBe(join(backupDirectory, newest));
    expect(failure.message).not.toContain(older);
    // Data, not a command: no command line is composed around a path a shell could rewrite.
    expect(failure.message).not.toMatch(/db:restore "/);
    // db:restore restores what WORK_INTELLIGENCE_DB names, so the message says to set it to this database.
    expect(failure.message).toContain("WORK_INTELLIGENCE_DB");
    expect(filesOf(root)).toEqual(before);
  });

  it("names no backup when there is no pre-upgrade backup", () => {
    const { databasePath } = createDatabasePaths();
    hotJournal(databasePath);
    const failure = openFailure(() => new WorkIntelligenceStore(databasePath).close()) as Error;
    expect(failure).toMatchObject({ code: "DATABASE_NEEDS_RECOVERY" });
    expect(failure.message).not.toContain("更新前備份");
    const lines = failure.message.split("\n");
    expect(lines[lines.indexOf("停下的資料庫：") + 1]).toBe(databasePath);
  });

  it.each([
    ["a journal", "work-intelligence.sqlite-journal"],
    ["a set a restore kept aside", "work-intelligence.sqlite.replaced-20260101T000000Z-0a1b2c3d"],
    ["a restore's staging copy", "work-intelligence.sqlite.restoring"],
  ])("does not create a database where %s is left without its file", (_label, name) => {
    const { root, databasePath } = createDatabasePaths();
    writeFileSync(join(root, name), Buffer.alloc(4096, 7));
    const before = filesOf(root);
    const failure = openFailure(() => new WorkIntelligenceStore(databasePath).close());
    expect(failure).toMatchObject({ code: "DATABASE_NEEDS_RECOVERY" });
    expect((failure as Error).message).toContain("沒有建立");
    expect(filesOf(root)).toEqual(before);
  });

  // SQLite does not count a journal beside an empty file as hot: a new database cut off in its first write left that.
  it("opens where a journal is left beside an empty file", () => {
    const { root, databasePath } = createDatabasePaths();
    writeFileSync(databasePath, "");
    writeFileSync(`${databasePath}-journal`, Buffer.alloc(512));
    new WorkIntelligenceStore(databasePath).close();
    expect(readdirSync(root).filter((name) => name.endsWith("-journal"))).toEqual([]);
  });

  // A new database is built aside and takes its name whole: no process sees it half made, and none is left there.
  it("publishes a new database whole, already in WAL, with nothing beside it", () => {
    const { root, databasePath } = createDatabasePaths();
    let atNameDuringMigration: string[] | undefined;
    new WorkIntelligenceStore(databasePath, {
      upgradeFence: () => {
        atNameDuringMigration = readdirSync(root).filter((name) => !name.startsWith(".wi-"));
        return "allowed";
      },
    }).close();
    expect(atNameDuringMigration).toEqual([]);
    const header = readFileSync(databasePath);
    expect([header[18], header[19]]).toEqual([2, 2]);
    // The name lock it published under (#659 M-r2 X8): an empty file, nothing else beside the database.
    expect(readdirSync(root).sort()).toEqual(["work-intelligence.sqlite", "work-intelligence.sqlite.name-lock"]);
    expect(statSync(join(root, "work-intelligence.sqlite.name-lock")).size).toBe(0);
  });

  // The loser of a creation race discards its own copy and opens the file another process published; that file is
  // never replaced or removed.
  it("leaves a database another process published first in place and opens it", () => {
    const { root, databasePath } = createDatabasePaths();
    let winner: DatabaseSync | undefined;
    let winnerInode: number | undefined;
    try {
      new WorkIntelligenceStore(databasePath, {
        upgradeFence: () => {
          if (!winner) {
            new WorkIntelligenceStore(databasePath).close();
            winner = new DatabaseSync(databasePath);
            winner.exec("CREATE TABLE synthetic_winner (v); INSERT INTO synthetic_winner VALUES ('kept')");
            winnerInode = statSync(databasePath).ino;
          }
          return "allowed";
        },
      }).close();
      expect(statSync(databasePath).ino).toBe(winnerInode);
      expect(winner?.prepare("SELECT v FROM synthetic_winner").get()).toEqual({ v: "kept" });
    } finally {
      winner?.close();
    }
    expect(readdirSync(root).filter((name) => name.startsWith(".wi-"))).toEqual([]);
  });

  // A creation killed before it published leaves only its staging directory; the next creation there removes it.
  it("removes a killed creation's staging directory when it creates the database", () => {
    const { root, databasePath } = createDatabasePaths();
    const orphan = join(root, ".wi-4194305-00000000-0000-4000-8000-000000000000.tmp");
    mkdirSync(orphan);
    writeFileSync(join(orphan, "work-intelligence.sqlite-journal"), Buffer.alloc(512, 7));
    new WorkIntelligenceStore(databasePath).close();
    expect(readdirSync(root).sort()).toEqual(["work-intelligence.sqlite", "work-intelligence.sqlite.name-lock"]);
  });

  // A second writer that opens while another is creating the database waits for its lock instead of stopping.
  it("waits for a live writer creating the database", async () => {
    const { root, databasePath } = createDatabasePaths();
    writeFileSync(databasePath, "");
    const creator = spawn(process.execPath, [
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const db = new DatabaseSync(${JSON.stringify(databasePath)});
       db.exec("PRAGMA journal_mode = DELETE; BEGIN IMMEDIATE; CREATE TABLE being_created (v)");
       process.stdout.write("writing");
       Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
       db.exec("ROLLBACK");`,
    ]);
    const exited = new Promise((resolve) => creator.once("exit", resolve));
    await new Promise((resolve, reject) => {
      creator.stdout.once("data", resolve);
      creator.once("exit", reject);
    });
    expect(readdirSync(root).sort()).toEqual(["work-intelligence.sqlite", "work-intelligence.sqlite-journal"]);
    expect(readFileSync(databasePath)).toHaveLength(0);
    new WorkIntelligenceStore(databasePath).close();
    await exited;
  });

  it("opens the App's WAL database after a writer was killed in its transaction", () => {
    const { root, databasePath } = createDatabasePaths();
    new WorkIntelligenceStore(databasePath).close();
    spawnSync(process.execPath, [
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
         const db = new DatabaseSync(${JSON.stringify(databasePath)});
         db.exec("PRAGMA wal_autocheckpoint = 0; CREATE TABLE kept (v TEXT); INSERT INTO kept VALUES ('committed')");
         db.exec("PRAGMA cache_size = 2; BEGIN IMMEDIATE; WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000) INSERT INTO kept SELECT hex(randomblob(300)) FROM c");
         process.kill(process.pid, "SIGKILL");`,
    ]);
    expect(readdirSync(root).filter((name) => name.endsWith("-journal"))).toEqual([]);
    const store = new WorkIntelligenceStore(databasePath);
    store.close();
    const reader = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(reader.prepare("SELECT v FROM kept").all()).toEqual([{ v: "committed" }]);
    } finally {
      reader.close();
    }
  });
});
