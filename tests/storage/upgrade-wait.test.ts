import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MIGRATION_LOCK_BUSY_TIMEOUT_MS } from "../../packages/shared/src/index.js";
import { NAME_LOCK_MARK } from "../../packages/shared/src/database-path.js";
import { announceLongWrite } from "../../packages/storage/src/database-open.js";
import {
  initializeWorkIntelligenceDatabase,
  SAVE_WAIT_MS,
  withWaitDeadline,
} from "../../packages/storage/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { BarrierSandbox, inspectDatabase } from "../helpers/old-writer-barrier.js";

vi.mock("../../packages/storage/src/database-open.js", async (original) => {
  const actual = await original<typeof import("../../packages/storage/src/database-open.js")>();
  return { ...actual, announceLongWrite: vi.fn(actual.announceLongWrite) };
});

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
    const next = announceLongWrite(databasePath, 0);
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

  it("gives another's upgrade the time 750,000 records take, and a tool call's upgrade what the call has left", () => {
    const own = oldDatabase();
    vi.mocked(announceLongWrite).mockClear();
    upgrade(own.databasePath, own.backupDirectory);
    expect(vi.mocked(announceLongWrite).mock.calls).toEqual([[own.databasePath, 750_000 * 0.8]]);

    const called = oldDatabase();
    vi.mocked(announceLongWrite).mockClear();
    withWaitDeadline(SAVE_WAIT_MS, () => upgrade(called.databasePath, called.backupDirectory));
    const [[, waitMs]] = vi.mocked(announceLongWrite).mock.calls as [[string, number]];
    expect(waitMs).toBeLessThanOrEqual(45_000);
    expect(waitMs).toBeGreaterThan(40_000);
  });

  it("announces a repair that no schema version is pending for, and nothing on a current database", () => {
    const { sandbox, databasePath, backupDirectory } = oldDatabase();
    upgrade(databasePath, backupDirectory);
    const root = join(sandbox.root, "orchard");
    const rootPath = (): unknown => {
      const db = new DatabaseSync(databasePath);
      const row = db.prepare("SELECT root_path FROM projects").get();
      db.close();
      return row?.root_path;
    };
    const db = new DatabaseSync(databasePath);
    db.prepare("UPDATE projects SET root_path = ?").run(`${root}/`);
    db.close();

    const other = announceLongWrite(databasePath, 0);
    expect(() => upgrade(databasePath, backupDirectory, 100)).toThrow(
      expect.objectContaining({ code: "DATABASE_BUSY", upgrade: { database: "unchanged", backup: "none" } }),
    );
    expect(rootPath()).toBe(`${root}/`);
    other?.close();

    vi.mocked(announceLongWrite).mockClear();
    upgrade(databasePath, backupDirectory);
    expect(rootPath()).toBe(root);
    upgrade(databasePath, backupDirectory);
    expect(announceLongWrite).toHaveBeenCalledTimes(1);
  });

  it("gives the announcement back after an upgrade, and leaves a lock file that cannot be opened to the upgrade", () => {
    const { databasePath, backupDirectory } = oldDatabase();
    upgrade(databasePath, backupDirectory);
    const taken = announceLongWrite(databasePath, 0);
    expect(taken).toBeDefined();
    taken?.close();

    const lockFile = `${databasePath}${NAME_LOCK_MARK}`;
    rmSync(lockFile);
    mkdirSync(lockFile);
    expect(announceLongWrite(databasePath, 0)).toBeUndefined();
  });
});
