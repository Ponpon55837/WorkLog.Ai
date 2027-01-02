import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { restoreDatabase, RestoreDatabaseError } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fingerprintDatabase } from "../helpers/database-fingerprint.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Fictional fixtures only. The post-migration check of restoreDatabase is driven through its existing injectable
// `initializeStaging` callback (the production CLI passes the real initializer): the test callback runs the real
// initializer and then damages the staging copy, so no test-only code exists in production.
const tempDirs: string[] = [];

function initializeThen(damage?: (database: DatabaseSync) => void): (database: DatabaseSync) => void {
  return (database) => {
    initializeWorkIntelligenceDatabase(database, ":memory:");
    damage?.(database);
  };
}

function scenario() {
  const root = makeTemporaryDirectory("work-intelligence-restore-verify-");
  tempDirs.push(root);
  const snapshot = join(root, "snapshot.sqlite");
  const databasePath = join(root, "live.sqlite");
  const projectRoot = join(root, "pond");
  mkdirSync(projectRoot);
  const source = new WorkIntelligenceStore(join(root, "source.sqlite"));
  try {
    const project = source.addProject("Pond", projectRoot);
    source.updateProject(project.id, { status: "tracked" });
    source.finalizeSession({
      projectRoot,
      idempotencyKey: "restore-verify",
      title: "Pump the pond",
      summary: "Synthetic Session.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
    });
    source.exportTo(snapshot);
  } finally {
    source.close();
  }
  const live = new WorkIntelligenceStore(databasePath);
  try {
    live.addProject("Live Meadow", join(root, "meadow"));
  } finally {
    live.close();
  }
  return { root, snapshot, databasePath, backupDirectory: join(root, "backups") };
}

/** A restore's own staging directory (`.wi-<pid>-….tmp`), or the shared staging name older versions used. */
function stagingLeft(databasePath: string): string[] {
  return readdirSync(dirname(databasePath)).filter((name) => name.startsWith(".wi-") || name.includes(".restoring"));
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("restoreDatabase verification of the migrated staging copy", () => {
  it("still restores a healthy snapshot and leaves no staging files", () => {
    const { snapshot, databasePath, backupDirectory } = scenario();
    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging: initializeThen(),
      backup: { directory: backupDirectory },
    });
    expect(result).toMatchObject({ schemaVersion: LATEST_SCHEMA_VERSION, projects: 1, sessions: 1 });
    expect(stagingLeft(databasePath)).toEqual([]);
    const db = new WorkIntelligenceStore(databasePath);
    try {
      expect(db.listProjects().map((project) => project.name)).toEqual(["Pond"]);
    } finally {
      db.close();
    }
  });

  // Windows needs a privilege to create a symbolic link, so the link case runs where any user can make one.
  it.skipIf(process.platform === "win32")(
    "restores into the file a linked database path points to and keeps the link",
    () => {
      const { root, snapshot, databasePath } = scenario();
      const linkDirectory = join(root, "linked");
      mkdirSync(linkDirectory);
      const link = join(linkDirectory, "work-intelligence.sqlite");
      symlinkSync(databasePath, link);
      const result = restoreDatabase({
        source: snapshot,
        databasePath: link,
        upgradeAllowedAt: databaseName(link),
        initializeStaging: initializeThen(),
      });
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      const restored = new WorkIntelligenceStore(databasePath);
      try {
        expect(restored.listProjects().map((project) => project.name)).toEqual(["Pond"]);
      } finally {
        restored.close();
      }
      expect(stagingLeft(databasePath)).toEqual([]);
      // The safety backup is named and placed for the path as given, where the store opening the link lists backups.
      expect(readdirSync(join(linkDirectory, "backups"))).toEqual([result.safetyBackup]);
      expect(result.safetyBackup).toMatch(/^work-intelligence-pre-restore-/);
    },
  );

  it.each([
    [
      "a foreign key left dangling by the migration",
      (database: DatabaseSync) => {
        database.exec("PRAGMA foreign_keys = OFF");
        database.exec("UPDATE sessions SET project_id = 'ghost-project'");
        database.exec("PRAGMA foreign_keys = ON");
      },
    ],
    [
      "a row that breaks a CHECK constraint",
      (database: DatabaseSync) => {
        database.exec("PRAGMA ignore_check_constraints = ON");
        database.exec("UPDATE sessions SET execution_status = 'bogus'");
        database.exec("PRAGMA ignore_check_constraints = OFF");
      },
    ],
  ])("refuses %s and leaves the live database and no staging files behind", (_name, damage) => {
    const { snapshot, databasePath, backupDirectory } = scenario();
    const before = fingerprintDatabase(databasePath);

    let caught: unknown;
    try {
      restoreDatabase({
        source: snapshot,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging: initializeThen(damage),
        backup: { directory: backupDirectory },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RestoreDatabaseError);
    expect(caught).toMatchObject({ code: "RESTORE_VERIFY_FAILED" });
    expect(fingerprintDatabase(databasePath)).toEqual(before);
    expect(stagingLeft(databasePath)).toEqual([]);
    // The copy is checked before anything of the database moves (#659 M-r2): no safety backup is written for a restore
    // that never took the current files aside.
    expect(existsSync(backupDirectory)).toBe(false);
  });
});
