import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { MIGRATION_LOCK_BUSY_TIMEOUT_MS } from "../../packages/shared/src/index.js";
import { NAME_LOCK_MARK } from "../../packages/shared/src/database-path.js";
import { announceLongWrite } from "../../packages/storage/src/database-open.js";
import {
  initializeWorkIntelligenceDatabase,
  LongWriteInProgressError,
  restoreDatabase,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { BarrierSandbox, inspectDatabase } from "../helpers/old-writer-barrier.js";
import { setProjectRoot } from "../helpers/project-rows.js";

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

  it("gives another's upgrade the time 750,000 records take, and an open that says how long only that", () => {
    const own = oldDatabase();
    vi.mocked(announceLongWrite).mockClear();
    upgrade(own.databasePath, own.backupDirectory);
    expect(vi.mocked(announceLongWrite).mock.calls).toEqual([[own.databasePath, 750_000 * 0.8]]);

    const called = oldDatabase();
    vi.mocked(announceLongWrite).mockClear();
    const backup = { directory: called.backupDirectory };
    const store = new WorkIntelligenceStore(called.databasePath, { backup, lockTimeoutMs: 5_000 });
    expect(vi.mocked(announceLongWrite).mock.calls).toEqual([[called.databasePath, 5_000]]);
    store.close();
  });

  it.each([0, 1_000])(
    "opens a locked file for %i ms per lock, and the opened store waits 5 s again",
    (lockTimeoutMs) => {
      const { databasePath, backupDirectory } = oldDatabase();
      const open = () =>
        new WorkIntelligenceStore(databasePath, { backup: { directory: backupDirectory }, lockTimeoutMs });
      const holder = new DatabaseSync(databasePath);
      holder.exec("BEGIN IMMEDIATE");
      const started = performance.now();
      expect(open).toThrow(expect.objectContaining({ code: "DATABASE_BUSY" }));
      expect(performance.now() - started).toBeGreaterThanOrEqual(lockTimeoutMs * 0.9);
      expect(performance.now() - started).toBeLessThan(lockTimeoutMs + 2_000);
      holder.exec("ROLLBACK");
      holder.close();
      const store = open();
      expect(store.databaseHandle.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5_000 });
      store.close();
    },
  );

  it("reads the file again after the wait: another's finished upgrade leaves nothing to refuse", () => {
    const { databasePath, backupDirectory } = oldDatabase();
    const real = vi.mocked(announceLongWrite).getMockImplementation()!;
    vi.mocked(announceLongWrite).mockImplementationOnce((path, waitMs) => {
      upgrade(databasePath, backupDirectory);
      return real(path, waitMs);
    });
    const db = new DatabaseSync(databasePath);
    // A disk without room refuses an upgrade, and a file that needs none is not asked about.
    const disk = { free: () => 0, volume: () => "one", temporaryDirectory: () => databasePath };
    try {
      initializeWorkIntelligenceDatabase(db, databasePath, { directory: backupDirectory }, { disk });
    } finally {
      db.close();
    }
    expect(inspectDatabase(databasePath)).toMatchObject(UPGRADED);
  });

  it("does not begin an upgrade unannounced when the file was busy at the first look", () => {
    const { databasePath, backupDirectory } = oldDatabase();
    const { highestMigration } = inspectDatabase(databasePath);
    const db = new DatabaseSync(databasePath);
    const prepare = vi.spyOn(db, "prepare").mockImplementationOnce(() => {
      throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 });
    });
    try {
      expect(() => initializeWorkIntelligenceDatabase(db, databasePath, { directory: backupDirectory })).toThrow(
        expect.objectContaining({ code: "DATABASE_BUSY" }),
      );
    } finally {
      prepare.mockRestore();
      db.close();
    }
    expect(inspectDatabase(databasePath)).toMatchObject({ highestMigration });
  });

  it("announces a repair that no schema version is pending for, and nothing on a current database", () => {
    const { sandbox, databasePath, backupDirectory } = oldDatabase();
    upgrade(databasePath, backupDirectory);
    const root = canonicalizeProjectRoot(join(sandbox.root, "orchard"));
    const rootPath = (): unknown => {
      const db = new DatabaseSync(databasePath);
      const row = db.prepare("SELECT root_path FROM projects").get();
      db.close();
      return row?.root_path;
    };
    const db = new DatabaseSync(databasePath);
    setProjectRoot(db, `${root}/`, { form: "as-written" });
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

  describe("the switch to WAL of a file that is current and was copied", () => {
    const SWITCH = "PRAGMA journal_mode = WAL";

    function copiedDatabase() {
      const { sandbox, databasePath: source, backupDirectory } = oldDatabase();
      upgrade(source, backupDirectory);
      const databasePath = join(sandbox.root, "copied.sqlite");
      const db = new DatabaseSync(source);
      db.prepare("VACUUM INTO ?").run(databasePath);
      db.close();
      vi.mocked(announceLongWrite).mockClear();
      return { databasePath, backupDirectory };
    }

    /** What opening `databasePath` asks of the journal mode, and the error it ends with. */
    function opened(databasePath: string, backupDirectory: string, options = {}) {
      const db = new DatabaseSync(databasePath);
      const prepare = vi.spyOn(db, "prepare");
      try {
        initializeWorkIntelligenceDatabase(db, databasePath, { directory: backupDirectory }, options);
      } catch (error) {
        return { error };
      } finally {
        db.close();
      }
      return { asked: prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("journal_mode")) };
    }

    it("is announced once, and a file in WAL is asked for its mode once and announces nothing", () => {
      const { databasePath, backupDirectory } = copiedDatabase();
      expect(opened(databasePath, backupDirectory).asked).toContain(SWITCH);
      expect(vi.mocked(announceLongWrite).mock.calls).toEqual([[databasePath, 5_000]]);
      expect(opened(databasePath, backupDirectory)).toEqual({ asked: ["PRAGMA journal_mode"] });
      expect(announceLongWrite).toHaveBeenCalledTimes(1);
    });

    it("is a restore's own, before the file is put in place: its first open announces nothing", () => {
      const { databasePath: source, backupDirectory } = copiedDatabase();
      const databasePath = `${source}-restored`;
      restoreDatabase({
        source,
        databasePath,
        upgradeAllowedAt: null,
        backup: { directory: backupDirectory },
        initializeStaging: (staging) => initializeWorkIntelligenceDatabase(staging, ":memory:"),
      });
      expect(opened(databasePath, backupDirectory)).toEqual({ asked: ["PRAGMA journal_mode"] });
      expect(announceLongWrite).not.toHaveBeenCalled();
    });

    it("is not made again by an open that waited for another's", () => {
      const { databasePath, backupDirectory } = copiedDatabase();
      const real = vi.mocked(announceLongWrite).getMockImplementation()!;
      vi.mocked(announceLongWrite).mockImplementationOnce((path, waitMs) => {
        upgrade(databasePath, backupDirectory);
        return real(path, waitMs);
      });
      expect(opened(databasePath, backupDirectory)).toEqual({ asked: ["PRAGMA journal_mode", "PRAGMA journal_mode"] });
    });

    it("says what is running when another long write goes on, and nothing of an upgrade", () => {
      const { databasePath, backupDirectory } = copiedDatabase();
      const other = announceLongWrite(databasePath, 0);
      const { error } = opened(databasePath, backupDirectory, { lockTimeoutMs: 0 });
      other?.close();
      expect(error).toMatchObject({ code: "DATABASE_BUSY", message: new LongWriteInProgressError().message });
      expect(error).toHaveProperty("upgrade", undefined);
    });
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
