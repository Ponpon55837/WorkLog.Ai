import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { MIGRATION_LOCK_BUSY_TIMEOUT_MS } from "../../packages/shared/src/index.js";
import { NAME_LOCK_MARK } from "../../packages/shared/src/database-path.js";
import { announceUpgrade } from "../../packages/storage/src/database-open.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { BarrierSandbox, inspectDatabase } from "../helpers/old-writer-barrier.js";

const WORKER = join(import.meta.dirname, "../helpers/migration-interruption-worker.ts");
const UPGRADED = { integrity: "ok", highestMigration: LATEST_SCHEMA_VERSION };
const sandboxes: BarrierSandbox[] = [];

function oldDatabase(): { sandbox: BarrierSandbox; databasePath: string; backupDirectory: string } {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  const databasePath = join(sandbox.root, "work", "work-intelligence.sqlite");
  createOldSchemaDatabase(databasePath, join(sandbox.root, "orchard"));
  return { sandbox, databasePath, backupDirectory: join(sandbox.root, "work", "backups") };
}

function upgrade(databasePath: string, backupDirectory: string, lockTimeoutMs?: number, prepare = ""): void {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(prepare);
    initializeWorkIntelligenceDatabase(
      db,
      databasePath,
      { directory: backupDirectory },
      lockTimeoutMs === undefined ? {} : { lockTimeoutMs },
    );
  } finally {
    db.close();
  }
}

describe("waiting for another process's upgrade", () => {
  afterEach(async () => {
    for (const sandbox of sandboxes.splice(0)) {
      await sandbox.stopAll();
      rmSync(sandbox.root, { recursive: true, force: true });
    }
  });

  it("waits past the write lock's limit while an upgrade runs, and goes on at once when the upgrader dies", async () => {
    const { sandbox, databasePath, backupDirectory } = oldDatabase();
    const upgrader = sandbox.spawnIpc(WORKER, ["hold-backup", databasePath, backupDirectory]);
    await upgrader.waitFor("mid");
    const waiter = sandbox.spawnIpc(WORKER, ["open-store", databasePath, backupDirectory]);
    await waiter.waitFor("ready");
    waiter.send({ type: "go" });
    let ended = false;
    const exited = waiter.exited.then(() => (ended = true));
    await Promise.race([exited, new Promise((wake) => setTimeout(wake, MIGRATION_LOCK_BUSY_TIMEOUT_MS + 3000))]);
    expect(ended).toBe(false);

    upgrader.child.kill("SIGKILL");
    await upgrader.exited;
    await waiter.waitFor("done");
    expect(inspectDatabase(databasePath)).toMatchObject(UPGRADED);
  }, 90_000);

  it("says an upgrade is running, and that nothing changed, once its own limit passes", async () => {
    const { sandbox, databasePath, backupDirectory } = oldDatabase();
    const upgrader = sandbox.spawnIpc(WORKER, ["hold-backup", databasePath, backupDirectory]);
    await upgrader.waitFor("mid");
    expect(() => upgrade(databasePath, backupDirectory, 100)).toThrow(
      expect.objectContaining({
        code: "DATABASE_BUSY",
        message: expect.stringContaining("正在升級"),
        upgrade: { database: "unchanged", backup: "none" },
      }),
    );
  }, 60_000);

  it("does not wait for the next in line on a connection that has the exclusive lock that one waits for", () => {
    const { databasePath, backupDirectory } = oldDatabase();
    const next = announceUpgrade(databasePath, 0);
    try {
      expect(next).toBeDefined();
      const started = performance.now();
      upgrade(databasePath, backupDirectory, 20_000, "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      expect(performance.now() - started).toBeLessThan(15_000);
    } finally {
      next?.close();
    }
    expect(inspectDatabase(databasePath)).toMatchObject(UPGRADED);
  });

  it("gives the announcement back after an upgrade, and leaves a lock file that cannot be opened to the upgrade", () => {
    const { databasePath, backupDirectory } = oldDatabase();
    upgrade(databasePath, backupDirectory);
    const taken = announceUpgrade(databasePath, 0);
    expect(taken).toBeDefined();
    taken?.close();

    const lockFile = `${databasePath}${NAME_LOCK_MARK}`;
    rmSync(lockFile);
    mkdirSync(lockFile);
    expect(announceUpgrade(databasePath, 0)).toBeUndefined();
  });
});
