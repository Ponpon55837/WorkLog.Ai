import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { DatabaseInitializationError } from "../../packages/storage/src/database-connection.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { maintainDatabase, repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { LATEST_SCHEMA_VERSION, SCHEMA_MIGRATION_VERSIONS } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const FUTURE_VERSION = LATEST_SCHEMA_VERSION + 1;
const TOKEN = `ghp_${"M".repeat(36)}`;
const tempDirs: string[] = [];

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function databaseWithSecret(): { root: string; databasePath: string; backupDirectory: string } {
  const root = makeTemporaryDirectory("work-intelligence-maintenance-lock-");
  tempDirs.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const projectRoot = join(root, "apiary");
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(databasePath);
  try {
    const project = store.addProject("Apiary", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const result = store.finalizeSession({ projectRoot, idempotencyKey: "secret", title: "Secret", summary: "Safe." });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  } finally {
    store.close();
  }
  const db = new DatabaseSync(databasePath);
  try {
    db.prepare("UPDATE sessions SET summary = ?").run(`deploy with ${TOKEN}`);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
  return { root, databasePath, backupDirectory: join(root, "backups") };
}

function upgradeToFuture(databasePath: string): void {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("ALTER TABLE projects ADD COLUMN synthetic_future_flag INTEGER NOT NULL DEFAULT 0");
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
      FUTURE_VERSION,
      "synthetic_future_release",
      "2030-01-01T00:00:00.000Z",
    );
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
}

function highestVersion(databasePath: string): number {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return (db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }).version;
  } finally {
    db.close();
  }
}

/**
 * The bytes of every file under the folder: equal before and after means nothing was written there. The shared-memory
 * index and an empty WAL are SQLite's own bookkeeping for any connection, a read-only one included.
 */
function folderBytes(root: string): Record<string, string> {
  return Object.fromEntries(
    (readdirSync(root, { recursive: true }) as string[])
      .filter((name) => {
        const stats = statSync(join(root, name));
        return stats.isFile() && !name.endsWith("-shm") && !(name.endsWith("-wal") && stats.size === 0);
      })
      .sort()
      .map((name) => [
        name,
        createHash("sha256")
          .update(readFileSync(join(root, name)))
          .digest("hex"),
      ]),
  );
}

function failure(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

const maintenanceWriters: Record<string, (databasePath: string, backupDirectory: string) => unknown> = {
  "redactDatabase --apply": (databasePath, backupDirectory) =>
    redactDatabase({ databasePath, apply: true, backup: { directory: backupDirectory } }),
  repairStoredTimes: (databasePath, backupDirectory) =>
    repairStoredTimes({ databasePath, backup: { directory: backupDirectory } }),
  maintainDatabase: (databasePath, backupDirectory) =>
    maintainDatabase({ databasePath, backup: { directory: backupDirectory } }),
};

describe("maintenance lock and the supported schema", () => {
  it.each(Object.keys(maintenanceWriters))(
    "%s refuses a newer schema under its lock, before any backup or write",
    (writer) => {
      const { root, databasePath, backupDirectory } = databaseWithSecret();
      upgradeToFuture(databasePath);
      const before = folderBytes(root);

      const refused = failure(() => maintenanceWriters[writer]!(databasePath, backupDirectory));

      expect(refused).toBeInstanceOf(DatabaseInitializationError);
      expect(refused).toMatchObject({ code: "DATABASE_SCHEMA_VERSION_TOO_NEW" });
      expect(folderBytes(root)).toEqual(before);
      expect(existsSync(backupDirectory)).toBe(false);
    },
  );

  it("db:redact --apply still works on an older schema", () => {
    const { databasePath, backupDirectory } = databaseWithSecret();
    // Numbers are assigned per work stream, so the version before the latest is the previous entry, not latest - 1.
    const previous = SCHEMA_MIGRATION_VERSIONS.at(-2)!;
    const db = new DatabaseSync(databasePath);
    try {
      undoMigrationsAfter(db, previous);
    } finally {
      db.close();
    }

    const result = redactDatabase({ databasePath, apply: true, backup: { directory: backupDirectory } });

    expect(result).toMatchObject({ mode: "applied", affectedSessions: 1 });
    expect(highestVersion(databasePath)).toBe(previous);
    expect(readdirSync(backupDirectory)).toHaveLength(1);
  });

  it("the read-only redaction preview on a newer schema counts and writes nothing", () => {
    const { root, databasePath, backupDirectory } = databaseWithSecret();
    upgradeToFuture(databasePath);
    const before = folderBytes(root);

    const preview = redactDatabase({ databasePath, backup: { directory: backupDirectory } });

    expect(preview).toMatchObject({ mode: "dry_run", affectedSessions: 1, redactions: { total: 1 } });
    expect(folderBytes(root)).toEqual(before);
  });

  it("a restore the user ordered replaces a newer schema whole and keeps it in the safety backup", () => {
    const { root, databasePath, backupDirectory } = databaseWithSecret();
    const supported = join(root, "supported.sqlite");
    copyFileSync(databasePath, supported);
    upgradeToFuture(databasePath);

    const result = restoreDatabase({
      source: supported,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      backup: { directory: backupDirectory },
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
    });

    expect(result.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(highestVersion(databasePath)).toBe(LATEST_SCHEMA_VERSION);
    expect(result.safetyBackup).toBeDefined();
    expect(highestVersion(join(backupDirectory, result.safetyBackup!))).toBe(FUTURE_VERSION);
  });
});
