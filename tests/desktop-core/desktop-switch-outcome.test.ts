/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
// The main-process modules read the built package, so these come from the same build (one class, one type).
import {
  BackendSupervisor,
  CandidateRegistry,
  FileOperationJournalStore,
  ManagedBackendService,
  OperationCoordinator,
  OperationJournal,
  REPAIR_CHANNELS,
  REPAIR_PAGE_URL,
  createNodeBackendDependencies,
} from "../../packages/desktop-core/dist/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { freePort } from "../helpers/old-writer-barrier.js";

// What a switch of database answers, and what it leaves running (#666): the real supervisor and child, coordinator,
// journal file, settings file and controller; only Electron is stood in for.

const place = vi.hoisted(() => ({ data: "", handlers: new Map<string, unknown>() }));
vi.mock("electron", () => ({
  app: {},
  shell: {},
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
  ipcMain: { handle: (channel: string, handler: unknown) => place.handlers.set(channel, handler) },
}));
vi.mock("../../apps/desktop/src/main/settings.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  defaultSettings: () => ({ desired: { databasePath: join(place.data, "work-intelligence.sqlite") } }),
}));
const { createBackendController } = await import("../../apps/desktop/src/main/backend.js");
const { createCopyAndSwitch, createCopyRunner } = await import("../../apps/desktop/src/main/local-copy.js");
const { offerCandidate } = await import("../../apps/desktop/src/main/candidate-offer.js");
const { registerRepairIpc } = await import("../../apps/desktop/src/main/ipc.js");
const { createStorageRiskService } = await import("../../apps/desktop/src/main/storage-risk.js");
const { ShellState } = await import("../../apps/desktop/src/main/state.js");

const CHILD = pathToFileURL(join(import.meta.dirname, "../../apps/server/dist/desktop-child.js")).href;
const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  place.handlers.clear();
});

interface JournalFile {
  readonly records: ReadonlyArray<{ readonly kind: string; readonly stepResults: Record<string, unknown> }>;
}

async function world() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-switch-outcome-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const oldPath = join(root, "old.sqlite");
  new WorkIntelligenceStore(oldPath).close();
  place.data = join(root, "local");
  for (const folder of [place.data, join(root, "app"), join(root, "project")]) mkdirSync(folder);
  const settingsFile = join(root, "app", "settings.json");
  const journalFile = join(root, "app", "operations.json");
  const port = await freePort();
  const base = createNodeBackendDependencies({ runtimeRoot: root });
  /** Stands between the child answering its health check and the App reading the answer. */
  const health: { refuse?: (() => Promise<void>) | undefined } = {};
  const supervisor = new BackendSupervisor({
    dependencies: {
      ...base,
      planLaunch: async (_argv: unknown, env: Record<string, string>) => ({
        command: process.execPath,
        args: [
          "--input-type=module",
          "-e",
          `import{runDesktopChild}from${JSON.stringify(CHILD)};process.exitCode=await runDesktopChild();`,
        ],
        env: { ...env, WORK_INTELLIGENCE_CONFIG_DIR: join(root, "app") },
      }),
      fetchHealth: async (...request: Parameters<typeof base.fetchHealth>) => {
        const answer = await base.fetchHealth(...request);
        const refuse = health.refuse;
        if (!refuse || answer.status !== 200) return answer;
        health.refuse = undefined;
        await refuse();
        return { status: 500, header: () => undefined };
      },
    } as never,
    log: () => undefined,
  });
  cleanups.push(() => supervisor.stop());
  const real = new FileOperationJournalStore(journalFile);
  const journalHook: {
    /** Every write fails from now on. */
    broken?: boolean;
    /** Runs once, right before the first write that records a verified start of an operation of this kind. */
    afterStart?: { kind: string; run: () => Promise<void> } | undefined;
  } = {};
  const journal = new OperationJournal({
    load: () => real.load(),
    save: async (file: JournalFile) => {
      if (journalHook.broken) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      const hook = journalHook.afterStart;
      if (hook && file.records.some((r) => r.kind === hook.kind && r.stepResults["start-backend"] !== undefined)) {
        journalHook.afterStart = undefined;
        await hook.run();
      }
      await real.save(file as never);
    },
  } as never);
  const coordinator = new OperationCoordinator(journal);
  const state = new ShellState();
  state.settings = {
    configVersion: 1,
    installId: "synthetic-install",
    desired: { databasePath: oldPath, port, launchAtLogin: false, backupDirectory: join(root, "backups") },
  };
  writeFileSync(settingsFile, JSON.stringify(state.settings));
  const presented: string[] = [];
  const backend = createBackendController({
    state,
    paths: { settingsFile, journalFile },
    supervisor,
    managed: new ManagedBackendService(coordinator, supervisor),
    coordinator,
    lastBackup: { bindDatabase: () => undefined, recordFromBackend: () => undefined, invalidate: () => undefined },
    log: () => undefined,
    openRepairWindow: () => undefined,
    prepareRuntime: async () => undefined,
    reinstallOnRefusal: false,
    notifyError: (failure: { code: string }) => presented.push(failure.code),
    whenReady: async () => undefined,
  } as never);
  cleanups.push(() => backend.recovery.cancel());
  const shared = { state, backend, supervisor, log: () => undefined };
  /** The verdict on the App's folder at each judgement of the copy, counted from 1. */
  const verdict: { at: (asked: number) => string } = { at: () => "none" };
  let asked = 0;
  const runner = createCopyRunner({
    ...shared,
    journal,
    window: { window: () => null },
    storage: { classify: async () => ({ risk: verdict.at((asked += 1)), evidence: [], symlinked: false }) },
    prepareRuntime: async () => undefined,
    autoConfirm: true,
  } as never);
  const copyAndSwitch = createCopyAndSwitch({
    ...shared,
    paths: { settingsFile, journalFile },
    info: { snapshot: async () => ({}) },
    success: { opens: () => 0, finish: () => undefined },
    stopForCopy: async () => (await backend.stop()) === "stopped",
  } as never);
  return {
    ...{ root, oldPath, settingsFile, port, supervisor, state, backend, presented, health, journalHook, verdict },
    local: join(place.data, "work-intelligence-local.sqlite"),
    copy: () => copyAndSwitch({ source: oldPath, runner, stopFirst: true, keptText: "{copy}" } as never),
    /** Writes through the service, as a client of it would. */
    async addProject(name: string, at = port) {
      const response = await fetch(`http://127.0.0.1:${at}/api/projects`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, rootPath: join(root, "project") }),
      });
      expect(response.status).toBe(201);
    },
    onDisk: () =>
      (JSON.parse(readFileSync(settingsFile, "utf8")) as { desired: { databasePath: string } }).desired.databasePath,
    serving: () => supervisor.running?.databaseIdentity.realPath,
    pid: () => supervisor.running?.pid,
    /** Ends the service as a crash would. */
    async killService() {
      const { child } = (
        supervisor as unknown as {
          active: { child: { kill(signal: string): void; once(event: "exit", done: () => void): void } };
        }
      ).active;
      const gone = new Promise<void>((done) => child.once("exit", done));
      child.kill("SIGKILL");
      await gone;
    },
    /** Another program takes `taken`. */
    async occupy(taken: number) {
      const other = createServer();
      await new Promise<void>((done) => other.listen(taken, "127.0.0.1", done));
      cleanups.push(() => new Promise<void>((done) => other.close(() => done())));
    },
  };
}

const projectNames = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("SELECT name FROM projects").all() as Array<{ name: string }>).map((row) => row.name);
  } finally {
    db.close();
  }
};

const diskFull = async (): Promise<never> => {
  throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
};

describe("a database copy that a start was asked on", () => {
  it("is kept, with what was written to it, when its service dies before the operation is recorded (A)", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    at.journalHook.afterStart = {
      kind: "change-db",
      run: async () => {
        expect(at.serving()).toBe(at.local);
        await at.addProject("written after the start");
        await at.killService();
      },
    };
    expect(await at.copy()).toMatchObject({ ok: false, message: expect.stringContaining(at.local) });
    expect(projectNames(at.local)).toContain("written after the start");
    expect(at.serving()).toBe(at.oldPath);
  }, 60_000);

  it("is kept when it served and was written to but the App could not verify it (F)", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    at.health.refuse = () => at.addProject("written before the verification failed");
    expect(await at.copy()).toMatchObject({ ok: false, message: expect.stringContaining(at.local) });
    expect(projectNames(at.local)).toContain("written before the verification failed");
    expect(at.serving()).toBe(at.oldPath);
  }, 60_000);

  it("is kept and named when its place stops taking an update after it was written (K)", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    // Judged before the confirmation (1), before the write (2) and before the start (3).
    at.verdict.at = (asked) => (asked >= 3 ? "cloud-sync" : "none");
    expect(await at.copy()).toMatchObject({ ok: false, message: expect.stringContaining(at.local) });
    expect(existsSync(at.local)).toBe(true);
    expect(at.serving()).toBe(at.oldPath);
  }, 60_000);
});

describe("an operation that did not complete although it had the service", () => {
  it("leaves no service on the database a failed switch moved to (B)", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    at.journalHook.afterStart = { kind: "change-db", run: diskFull };
    expect(await at.copy()).toMatchObject({ ok: false, errorCode: "REPAIR_REQUIRED" });
    expect(at.onDisk()).toBe(at.oldPath);
    expect(at.serving()).toBe(at.oldPath);
    expect(at.state.backend).toBe("running");
  }, 60_000);

  it("stops the restarted service when it cannot be recorded, and the next restart succeeds (H)", async () => {
    const at = await world();
    at.journalHook.afterStart = { kind: "restart", run: diskFull };
    expect(await at.backend.start("restart")).toEqual({ ok: false, code: "REPAIR_REQUIRED" });
    expect(at.serving()).toBeUndefined();
    expect(at.state.backend).toBe("stopped");
    expect(at.state.owner).toBe("NEEDS_REPAIR");
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    expect(at.state.backend).toBe("running");
  }, 60_000);

  it("does not call the service stopped when the stop is not proven (I)", async () => {
    const at = await world();
    const stop = at.supervisor.stop.bind(at.supervisor);
    at.journalHook.afterStart = {
      kind: "restart",
      run: async () => {
        at.supervisor.stop = async () => ({ ...(await stop()), portReleased: false });
        await diskFull();
      },
    };
    expect(await at.backend.start("restart")).toEqual({ ok: false, code: "REPAIR_REQUIRED" });
    expect(at.state.backend).not.toBe("stopped");
    expect(at.state.owner).toBe("NEEDS_REPAIR");
  }, 60_000);

  it("reports a service it stopped for a copy and cannot bring back (R2)", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    const copy = at.supervisor.copyDatabase.bind(at.supervisor);
    at.supervisor.copyDatabase = async (...request) => {
      renameSync(at.oldPath, `${at.oldPath}.offline`);
      return copy(...request);
    };
    expect(await at.copy()).toMatchObject({ ok: false });
    expect(at.serving()).toBeUndefined();
    expect(at.state.recentErrors.list()).toHaveLength(1);
  }, 60_000);

  it("copies nothing, and does not call the service stopped, when the stop before a copy is not proven (L)", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    const stop = at.supervisor.stop.bind(at.supervisor);
    const said: string[] = [];
    at.supervisor.stop = async () => {
      at.supervisor.stop = stop;
      return { ...(await stop()), portReleased: false };
    };
    const { touch } = at.state;
    at.state.touch = function (this: typeof at.state) {
      said.push(this.backend);
      touch.call(this);
    };
    expect(await at.copy()).toMatchObject({ ok: false, reason: "failed" });
    expect(said).not.toContain("stopped");
    expect(existsSync(at.local)).toBe(false);
    expect(at.serving()).toBe(at.oldPath);
  }, 60_000);
});

describe("a switch while the port in the settings is another program's", () => {
  /** The App last ran on another port; the one the settings name is taken. */
  async function onTheFallbackPort() {
    const at = await world();
    const wanted = at.state.settings!.desired.port;
    const lastGood = await freePort();
    const port = (value: number) => {
      at.state.settings = { ...at.state.settings!, desired: { ...at.state.settings!.desired, port: value } };
      writeFileSync(at.settingsFile, JSON.stringify(at.state.settings));
    };
    port(lastGood);
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    port(wanted);
    await at.occupy(wanted);
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    expect(at.supervisor.running?.port).toBe(lastGood);
    return { ...at, lastGood };
  }

  it("brings the previous service back when the settings cannot be written, and does not blame that port (C)", async () => {
    const at = await onTheFallbackPort();
    // A folder is at the name of the settings file, so it cannot be replaced.
    rmSync(at.settingsFile);
    mkdirSync(at.settingsFile);
    expect(await at.copy()).toMatchObject({ ok: false, errorCode: "SETTINGS_NOT_WRITTEN" });
    expect(at.serving()).toBe(at.oldPath);
    expect(at.supervisor.running?.port).toBe(at.lastGood);
    expect(at.state.startupFallback).toMatchObject({ kind: "port-restored" });
  }, 60_000);

  it("still notes a fallback port that is unusable too, and answers with the first failure (J)", async () => {
    const at = await onTheFallbackPort();
    await at.supervisor.stop();
    await at.occupy(at.lastGood);
    expect(await at.backend.start("restart")).toEqual({ ok: false, code: "PORT_OCCUPIED_BY_OTHER" });
    expect(at.state.startupFallback).toMatchObject({ kind: "port-failed", triedPort: at.lastGood });
  }, 60_000);
});

/** Offers `chosen` in the repair window; the answer presses 「改用這個資料庫」 on it. */
async function offered(at: Awaited<ReturnType<typeof world>>, chosen: string) {
  const contents = { id: 1 };
  const storage = createStorageRiskService({
    classifier: async () => ({ risk: "none", evidence: [], symlinked: false }),
  });
  (at.state as unknown as { candidates: unknown }).candidates = new CandidateRegistry(
    () => "00000000-0000-4000-8000-000000000001",
  );
  const shared = { state: at.state, supervisor: at.supervisor, storage };
  registerRepairIpc({
    ...shared,
    backend: at.backend,
    window: { contents: () => contents },
    success: { opens: () => 0, finish: () => undefined },
    info: { snapshot: async () => ({}) },
    paths: { settingsFile: at.settingsFile },
    currentOperation: () => null,
    log: () => undefined,
  } as never);
  const candidateId = await offerCandidate(shared as never, chosen);
  // In the background a prompt is a notification, which `presented` records.
  at.backend.useLaunchMode("background");
  const press = place.handlers.get(REPAIR_CHANNELS.confirmDatabase) as (e: unknown, raw: unknown) => unknown;
  const event = { sender: contents, senderFrame: { url: REPAIR_PAGE_URL, parent: null } };
  return () => press(event, { candidateId });
}

describe("「改用這個資料庫」 that fails", () => {
  it("brings the previous service back and opens no repair prompt when the settings cannot be written (D)", async () => {
    const at = await world();
    const chosen = join(at.root, "chosen.sqlite");
    new WorkIntelligenceStore(chosen).close();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    const press = await offered(at, chosen);
    rmSync(at.settingsFile);
    mkdirSync(at.settingsFile);
    expect(await press()).toMatchObject({ ok: false, errorCode: "SETTINGS_NOT_WRITTEN" });
    expect(at.serving()).toBe(at.oldPath);
    expect(at.presented).toEqual([]);
  }, 60_000);

  it("opens no repair prompt when it failed before the service was stopped (R3)", async () => {
    const at = await world();
    const chosen = join(at.root, "chosen.sqlite");
    new WorkIntelligenceStore(chosen).close();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    const pid = at.pid();
    const press = await offered(at, chosen);
    at.journalHook.broken = true;
    expect(await press()).toMatchObject({ ok: false });
    expect(at.pid()).toBe(pid);
    expect(at.presented).toEqual([]);
  }, 60_000);
});

describe("an operation that failed before it reached the service", () => {
  it("does not stop it, or call it stopped, when its journal record cannot be written (G)", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    const pid = at.pid();
    at.journalHook.broken = true;
    expect(await at.backend.start("restart")).toEqual({ ok: false, code: "REPAIR_REQUIRED" });
    expect(at.pid()).toBe(pid);
    expect(at.state.backend).toBe("running");
    expect(at.state.owner).toBe("MANAGED");
  }, 60_000);
});
