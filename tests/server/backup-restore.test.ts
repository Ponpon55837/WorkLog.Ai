import { copyFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RestoreDatabaseError, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { classifyRestoreFailure, inspectBackups, restoreFromBackup } from "../../apps/server/src/backup-restore.js";
import { copyOf17Database, hashOutcomes, TIME_HASH_FACTS } from "../helpers/time-hash-fixture.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function root(): string {
  const directory = makeTemporaryDirectory("wi-server-restore-");
  roots.push(directory);
  return directory;
}

function snapshotOf(directory: string, name: string): string {
  const store = new WorkIntelligenceStore(join(directory, `${name}-source.sqlite`));
  store.addProject("Apiary", join(directory, "apiary"));
  const snapshot = join(directory, `${name}.sqlite`);
  store.exportTo(snapshot);
  store.close();
  return snapshot;
}

describe("classifyRestoreFailure", () => {
  it.each(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY", "NAME_LOCK_NOT_WRITABLE"])(
    "maps the file error %s to locked",
    (code) => {
      expect(classifyRestoreFailure(Object.assign(new Error("synthetic"), { code }))).toBe("locked");
    },
  );

  it("maps a change since the comparison to its own status", () => {
    const changed = new RestoreDatabaseError("RESTORE_PREVIEW_CHANGED", "synthetic");
    expect(classifyRestoreFailure(changed)).toBe("preview-changed");
  });

  it("maps a full disk to no-space, and anything else to failed", () => {
    expect(classifyRestoreFailure(Object.assign(new Error("synthetic"), { code: "ENOSPC" }))).toBe("no-space");
    expect(classifyRestoreFailure(new Error("database or disk is full"))).toBe("no-space");
    expect(classifyRestoreFailure(new Error("something else"))).toBe("failed");
    expect(classifyRestoreFailure("not an error")).toBe("failed");
  });
});

describe("inspectBackups and restoreFromBackup on synthetic files", () => {
  it("looks at exactly the files it is given, read-only, and refuses a foreign one", () => {
    const directory = root();
    const good = snapshotOf(directory, "good");
    const foreign = join(directory, "foreign.txt");
    writeFileSync(foreign, "just synthetic text, not a database ".repeat(30));
    const { items } = inspectBackups({
      databasePath: join(directory, "db.sqlite"),
      files: [good, foreign, join(directory, "gone")],
    });
    expect(items.map((item) => item.status)).toEqual(["ok", "not-database", "missing"]);
    expect(items[0]).toMatchObject({ projects: 1, sessions: 0 });
  });

  it("restores a good snapshot over a missing database", () => {
    const directory = root();
    const good = snapshotOf(directory, "good");
    const databasePath = join(directory, "restored.sqlite");
    expect(
      restoreFromBackup({ source: good, databasePath, upgradeAllowedAt: databaseName(databasePath) }),
    ).toMatchObject({ status: "ok", projects: 1 });
    const database = new DatabaseSync(databasePath, { readOnly: true });
    expect(database.prepare("SELECT count(*) AS n FROM projects").get()).toEqual({ n: 1 });
    database.close();
  });

  it("names the leftover journal it kept, by a name that ends in its suffix", () => {
    const directory = root();
    const good = snapshotOf(directory, "good");
    const databasePath = join(directory, "restored.sqlite");
    writeFileSync(`${databasePath}-journal`, Buffer.alloc(4096, 9));
    const result = restoreFromBackup({ source: good, databasePath, upgradeAllowedAt: databaseName(databasePath) });
    expect(result).toMatchObject({ status: "ok" });
    expect(result.previousKeptAs).toMatch(/^restored\.sqlite\.replaced-.+-journal$/);
    expect(existsSync(join(directory, result.previousKeptAs as string))).toBe(true);
  });

  it("classifies a database in use, a source that is the database itself, and a newer schema from real failures", () => {
    const directory = root();
    const databasePath = join(directory, "current.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const good = snapshotOf(directory, "good");
    expect(restoreFromBackup({ source: good, databasePath, upgradeAllowedAt: databaseName(databasePath) }).status).toBe(
      "in-use",
    );
    expect(
      restoreFromBackup({ source: databasePath, databasePath, upgradeAllowedAt: databaseName(databasePath) }).status,
    ).toMatch(/same-file|in-use/);
    store.close();
    const newer = join(directory, "newer.sqlite");
    copyFileSync(good, newer);
    const database = new DatabaseSync(newer);
    database.exec("INSERT INTO schema_migrations (version, name, applied_at) VALUES (9999, 'future', '2030-01-01')");
    database.close();
    expect(
      restoreFromBackup({ source: newer, databasePath, upgradeAllowedAt: databaseName(databasePath) }).status,
    ).toBe("newer-schema");
  });

  it("never throws, and a refused file leaves the existing database as it was", () => {
    const directory = root();
    const databasePath = join(directory, "current.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    store.addProject("Current", join(directory, "current"));
    store.close();
    const foreign = join(directory, "foreign.txt");
    writeFileSync(foreign, "just synthetic text, not a database ".repeat(30));
    expect(
      restoreFromBackup({ source: foreign, databasePath, upgradeAllowedAt: databaseName(databasePath) }).status,
    ).toBe("not-database");
    expect(
      restoreFromBackup({ source: join(directory, "gone"), databasePath, upgradeAllowedAt: databaseName(databasePath) })
        .status,
    ).toBe("missing");
    const database = new DatabaseSync(databasePath, { readOnly: true });
    expect(database.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Current" }]);
    database.close();
  });
});

describe("restoring a backup 1.7.28 wrote (B32 MF-B)", () => {
  it("keeps the hashes 1.7 stored over offset times current: nothing turns stale, and 1.7 choices show again", () => {
    const { directory, databasePath: source } = copyOf17Database();
    const databasePath = join(directory, "restored.sqlite");
    const backupDirectory = join(directory, "backups");
    new WorkIntelligenceStore(databasePath, { backup: { directory: backupDirectory } }).close();
    expect(
      restoreFromBackup({ source, databasePath, upgradeAllowedAt: databaseName(databasePath), backupDirectory }),
    ).toMatchObject({ status: "ok" });
    const store = new WorkIntelligenceStore(databasePath, { backup: { directory: backupDirectory } });
    try {
      expect(hashOutcomes(store)).toEqual({
        visibleKinds: TIME_HASH_FACTS.hiddenKinds,
        cleanupStale: [false],
        reviewStates: ["decision: open", "knowledge: open"],
      });
    } finally {
      store.close();
    }
  });
});
