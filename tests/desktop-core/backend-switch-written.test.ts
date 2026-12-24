/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
// The main-process modules read the built package, so these come from the same build (one class, one type).
import {
  InMemoryOperationJournalStore,
  OperationJournal,
  runSetupStart,
  type BackendInfo,
  type DesktopSettingsV1,
} from "../../packages/desktop-core/dist/index.js";
import { copyDatabaseConsistently, removeMadeDatabase } from "../../apps/server/src/database-copy.js";

// A switch of database counts once the settings on disk name it (#666): the real controller and settings writes, with
// the service itself stood in for.

const place = vi.hoisted(() => ({ data: "" }));
vi.mock("electron", () => ({ app: {}, dialog: { showMessageBox: vi.fn() } }));
vi.mock("../../apps/desktop/src/main/settings.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  defaultSettings: () => ({ desired: { databasePath: join(place.data, "work-intelligence.sqlite") } }),
}));

const { createBackendController } = await import("../../apps/desktop/src/main/backend.js");
const { createCopyAndSwitch, createCopyRunner } = await import("../../apps/desktop/src/main/local-copy.js");
const { recoverAtStartup } = await import("../../apps/desktop/src/main/recovery-startup.js");
const { commitSettings } = await import("../../apps/desktop/src/main/settings.js");
const { ShellState } = await import("../../apps/desktop/src/main/state.js");

const PORT = 43_100;
const FIXTURE = join(import.meta.dirname, "..", "fixtures", "upgrade", "schema-46.sqlite");
const directories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Setup {
  /** First-run setup: the settings are staged in memory and no file exists yet. */
  readonly firstRun?: boolean;
  /** The settings file cannot be written. */
  readonly unwritable?: boolean;
  /** The port the settings name is taken, so only the last working one starts. */
  readonly portTaken?: boolean;
  /** What a stop reports. */
  readonly stopReport?: { exited: boolean; portReleased: boolean };
  /** The judgement a start makes of the database's place. */
  readonly upgradeAllowed?: boolean;
  /** Stands for what is written to the database between the start and the settings write. */
  readonly onStart?: (databasePath: string) => void;
}

function setup(options: Setup = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-switch-written-")));
  directories.push(root);
  const oldPath = join(root, "old.sqlite");
  const newPath = join(root, "new.sqlite");
  const settingsFile = options.unwritable ? join(root, "blocked", "settings.json") : join(root, "app", "settings.json");
  mkdirSync(join(root, "app"));
  if (options.unwritable) writeFileSync(join(root, "blocked"), "a file, not a directory");
  const identity = (path: string) => ({
    realPath: path,
    fileId: { device: "1", inode: "2" },
    lineageId: "c".repeat(64),
  });
  const lastGoodPort = PORT - 1;
  const staged: DesktopSettingsV1 = {
    configVersion: 1,
    installId: "synthetic-install",
    desired: { databasePath: oldPath, port: PORT, launchAtLogin: false, backupDirectory: join(root, "backups") },
    ...(options.portTaken
      ? { lastKnownGood: { databaseIdentity: identity(oldPath), port: lastGoodPort, runtimeVersion: "9.9.9" } }
      : {}),
  };
  if (!options.firstRun && !options.unwritable) writeFileSync(settingsFile, JSON.stringify(staged));
  const state = new ShellState();
  state.settings = staged;
  state.needsSetup = options.firstRun === true;
  const writes: string[] = [];
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to) === settingsFile) writes.push(String(to));
    await rename(from, to);
  });
  let running: BackendInfo | undefined;
  const started: Array<{ databasePath: string; port: number }> = [];
  const migrations: unknown[] = [];
  const stopped: string[] = [];
  const supervisor = {
    get running() {
      return running;
    },
    stop: async () => {
      stopped.push("stop");
      const report = options.stopReport ?? { exited: true, portReleased: true };
      if (report.exited) running = undefined;
      return report;
    },
  };
  const managed = {
    start: async ({ backend }: { backend: { databasePath: string; port: number; allowSchemaMigration?: boolean } }) => {
      migrations.push(backend.allowSchemaMigration);
      if (options.portTaken && backend.port === PORT) {
        return {
          operation: { status: "failed", error: "PORT_OCCUPIED_BY_OTHER" },
          errorCode: "PORT_OCCUPIED_BY_OTHER",
        };
      }
      started.push({ databasePath: backend.databasePath, port: backend.port });
      options.onStart?.(backend.databasePath);
      running = {
        runId: "synthetic-run-id",
        pid: 1234,
        port: backend.port,
        appVersion: "9.9.9",
        schemaVersion: 33,
        databaseIdentity: identity(backend.databasePath),
        execPath: "/synthetic/node",
      };
      return { operation: { status: "completed", result: null }, backend: running };
    },
  };
  const controller = createBackendController({
    state,
    paths: { settingsFile },
    supervisor,
    managed,
    coordinator: { current: () => null },
    lastBackup: { bindDatabase: () => undefined },
    log: () => undefined,
    openRepairWindow: () => undefined,
    prepareRuntime: async () => undefined,
    reinstallOnRefusal: false,
    notifyError: () => undefined,
    whenReady: async () => undefined,
    upgradeAllowed: async () => options.upgradeAllowed ?? true,
  } as never);
  const to = (databasePath: string) =>
    ({ databasePath, expectedIdentity: identity(databasePath), allowSchemaMigration: false }) as never;
  const onDisk = (): DesktopSettingsV1 => JSON.parse(readFileSync(settingsFile, "utf8")) as DesktopSettingsV1;
  return {
    ...{ root, oldPath, newPath, settingsFile, state, controller, supervisor },
    ...{ started, stopped, writes, migrations, to, onDisk },
  };
}

describe("a switch counts once the settings on disk name it", () => {
  it("writes the new path with the verified service, in one write", async () => {
    const at = setup();
    expect(await at.controller.start("change-db", at.to(at.newPath))).toEqual({ ok: true });
    expect(at.onDisk().desired.databasePath).toBe(at.newPath);
    expect(at.state.databasePath()).toBe(at.newPath);
    expect(at.writes).toHaveLength(1);
  });

  it("stops the new service and fails when the new path cannot be written (T2)", async () => {
    const at = setup({ unwritable: true });
    expect(await at.controller.start("change-db", at.to(at.newPath))).toEqual({
      ok: false,
      code: "SETTINGS_NOT_WRITTEN",
    });
    expect(at.stopped).toHaveLength(1);
    expect(at.supervisor.running).toBeUndefined();
    expect(at.state.backend).toBe("stopped");
    expect(at.state.owner).toBe("NEEDS_REPAIR");
    expect(at.state.databasePath()).toBe(at.oldPath);
    expect(at.controller.served(at.newPath)).toBe(true);
  });

  it("keeps serving when the same database is started again and the write fails (T3)", async () => {
    const at = setup({ unwritable: true });
    expect(await at.controller.start("change-db", at.to(at.oldPath))).toEqual({ ok: true });
    expect(await at.controller.start("restart")).toEqual({ ok: true });
    expect(at.stopped).toEqual([]);
  });

  it("keeps serving on the fallback port, written or not: that port is never in the settings (T4)", async () => {
    for (const unwritable of [false, true]) {
      const at = setup({ portTaken: true, unwritable });
      expect(await at.controller.start("restart")).toEqual({ ok: true });
      expect(at.started).toEqual([{ databasePath: at.oldPath, port: PORT - 1 }]);
      expect(at.stopped).toEqual([]);
      vi.restoreAllMocks();
    }
  });

  it("fails a switch on the fallback port whose path cannot be written, with the start's own failure (T4)", async () => {
    const at = setup({ portTaken: true, unwritable: true });
    expect(await at.controller.start("change-db", at.to(at.newPath))).toEqual({
      ok: false,
      code: "PORT_OCCUPIED_BY_OTHER",
    });
    expect(at.stopped).toHaveLength(1);
    expect(at.controller.served(at.newPath)).toBe(true);
  });

  it.each([
    { exited: false, portReleased: false },
    { exited: true, portReleased: false },
  ])("does not call a service stopped that was not seen to stop: %o (T5)", async (stopReport) => {
    const at = setup({ unwritable: true, stopReport });
    for (const outcome of [
      await at.controller.start("change-db", at.to(at.newPath)),
      await at.controller.startOnPort({ port: PORT + 1, from: PORT }),
    ]) {
      expect(outcome).toEqual({ ok: false, code: "REPAIR_REQUIRED" });
      expect(at.state.backend).not.toBe("stopped");
      expect(at.state.owner).toBe("NEEDS_REPAIR");
    }
  });
});

describe("a start's own judgement of where an update may happen", () => {
  it.each([
    [true, true],
    [false, undefined],
  ])("passes the user's yes on only where the place takes an update now: %s", async (upgradeAllowed, sent) => {
    const at = setup({ upgradeAllowed });
    const yes = { ...(at.to(at.newPath) as object), allowSchemaMigration: true } as never;
    expect(await at.controller.start("change-db", yes)).toEqual({ ok: true });
    expect(at.migrations).toEqual([sent]);
  });
});

describe("first-run setup writes its settings once (T13)", () => {
  async function firstRun(at: ReturnType<typeof setup>) {
    return runSetupStart(
      { databasePath: at.oldPath, override: at.to(at.oldPath), createNew: false, startAnyway: false },
      {
        allowLegacy: () => undefined,
        stageSettings: () => undefined,
        start: (override: unknown) => at.controller.start("takeover", override as never),
        commit: () => commitSettings(at.state),
        log: () => undefined,
      } as never,
    );
  }

  it("in the start itself", async () => {
    const at = setup({ firstRun: true });
    expect(await firstRun(at)).toEqual({ kind: "started" });
    expect(at.writes).toHaveLength(1);
    expect(at.onDisk().desired.databasePath).toBe(at.oldPath);
  });

  it("and fails, with the service stopped and no settings file, when that write fails", async () => {
    const at = setup({ firstRun: true, unwritable: true });
    expect(await firstRun(at)).toEqual({ kind: "failed", errorCode: "SETTINGS_NOT_WRITTEN" });
    expect(at.stopped).toHaveLength(1);
    expect(existsSync(at.settingsFile)).toBe(false);
    expect(at.state.needsSetup).toBe(true);
  });
});

describe("a copy that was in use before its switch could not be written (T6)", () => {
  it.each([
    ["from the repair page", false],
    ["during first-run setup (T13)", true],
  ])("keeps the file and what was written to it, closes the record and names the file, %s", async (_from, firstRun) => {
    const at = setup({
      firstRun,
      unwritable: true,
      onStart: (databasePath) => {
        if (!databasePath.includes("local")) return;
        const db = new DatabaseSync(databasePath);
        db.exec("CREATE TABLE agent_notes(note TEXT); INSERT INTO agent_notes VALUES ('after the switch')");
        db.close();
      },
    });
    place.data = join(at.root, "local");
    mkdirSync(place.data);
    mkdirSync(dirname(at.oldPath), { recursive: true });
    copyFileSync(FIXTURE, at.oldPath);
    const journal = new OperationJournal(new InMemoryOperationJournalStore());
    const removals: string[] = [];
    const supervisor = {
      get running() {
        return at.supervisor.running;
      },
      copyDatabase: async (source: string, target: string) => ({
        outcome: "checked",
        result: { type: "copy-result", ...(await copyDatabaseConsistently(source, target)) },
      }),
      removeDatabase: async (path: string, identity: never) => {
        removals.push(path);
        return removeMadeDatabase(path, identity);
      },
    };
    const shared = { state: at.state, backend: at.controller, supervisor, log: () => undefined };
    const runner = createCopyRunner({
      ...shared,
      journal,
      window: { window: () => null },
      storage: { classify: async () => ({ risk: "none", evidence: [], symlinked: false }) },
      prepareRuntime: async () => undefined,
      autoConfirm: true,
    } as never);
    const copyAndSwitch = createCopyAndSwitch({
      ...shared,
      paths: { settingsFile: at.settingsFile },
      info: { snapshot: async () => ({}) },
      success: { opens: () => 0, finish: () => undefined },
      stopForCopy: async () => true,
    } as never);
    // First-run setup drives the runner itself, with a takeover start; the repair page goes through `createCopyAndSwitch`.
    const result = firstRun
      ? await runner(at.oldPath, (databasePath, expectedIdentity, allowSchemaMigration) =>
          at.controller.start("takeover", { databasePath, expectedIdentity, allowSchemaMigration }),
        )
      : await copyAndSwitch({ source: at.oldPath, runner, stopFirst: false, keptText: "{copy}" } as never);

    const copy = at.started[0]!.databasePath;
    expect(result).toMatchObject(
      firstRun ? { ok: false, leftCopy: copy } : { ok: false, message: expect.stringContaining(copy) },
    );
    expect(removals).toEqual([]);
    const db = new DatabaseSync(copy, { readOnly: true });
    expect(db.prepare("SELECT note FROM agent_notes").get()).toEqual({ note: "after the switch" });
    db.close();
    expect(await journal.findInProgress()).toBeNull();
    // The next start, over the same journal, leaves the file where it is.
    await recoverAtStartup({
      journal,
      state: at.state,
      supervisor: { running: undefined },
      storage: {},
      detectLegacy: async () => ({ kind: "none" }),
      prepareRuntime: async () => undefined,
      platform: process.platform,
      settingsLoad: "ok",
      log: () => undefined,
    } as never);
    expect(existsSync(copy)).toBe(true);
    expect(at.state.databasePath()).toBe(at.oldPath);
  });
});
