/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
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

const place = vi.hoisted(() => ({ data: "", handlers: new Map<string, unknown>() }));
vi.mock("electron", () => ({
  app: {},
  shell: {},
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
  ipcMain: { handle: (channel: string, handler: unknown) => place.handlers.set(channel, handler) },
}));
vi.mock("../../apps/desktop/src/main/settings.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  defaultSettings: (launchAtLogin = false, port = 1) => ({
    configVersion: 1,
    installId: "synthetic-install",
    desired: { databasePath: join(place.data, "work-intelligence.sqlite"), port, launchAtLogin, backupDirectory: join(place.data, "backups") },
  }),
}));
const { createBackendController } = await import("../../apps/desktop/src/main/backend.js");
const { createCopyAndSwitch, createCopyRunner } = await import("../../apps/desktop/src/main/local-copy.js");
const { createStorageRiskService } = await import("../../apps/desktop/src/main/storage-risk.js");
const { registerRepairIpc } = await import("../../apps/desktop/src/main/ipc.js");
const { ShellState } = await import("../../apps/desktop/src/main/state.js");

const CHILD = pathToFileURL(join(import.meta.dirname, "../../apps/server/dist/desktop-child.js")).href;
const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  place.handlers.clear();
});

/** The real supervisor and child, coordinator, journal file, settings file and controller; only Electron is stood in for. */
async function world() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-rt666-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const oldPath = join(root, "old.sqlite");
  const old = new WorkIntelligenceStore(oldPath);
  old.close();
  place.data = join(root, "local");
  mkdirSync(place.data);
  mkdirSync(join(root, "app"));
  mkdirSync(join(root, "project"));
  const settingsFile = join(root, "app", "settings.json");
  const journalFile = join(root, "app", "operations.json");
  const port = await freePort();
  const lines: string[] = [];
  const base = createNodeBackendDependencies({ runtimeRoot: root });
  const supervisor = new BackendSupervisor({
    dependencies: {
      ...base,
      planLaunch: async (_argv: unknown, env: Record<string, string>) => ({
        command: process.execPath,
        args: ["--input-type=module", "-e", `import{runDesktopChild}from${JSON.stringify(CHILD)};process.exitCode=await runDesktopChild();`],
        env: { ...env, WORK_INTELLIGENCE_CONFIG_DIR: join(root, "app") },
      }),
    } as never,
    log: (line: string) => lines.push(line),
  });
  cleanups.push(() => supervisor.stop());
  const real = new FileOperationJournalStore(journalFile);
  /** Runs right before the first journal write that records the verified start of `change-db`. */
  const hook: { afterStart?: (() => Promise<void>) | undefined } = {};
  const journal = new OperationJournal({
    load: () => real.load(),
    save: async (file: { records: Array<{ kind: string; stepResults: Record<string, unknown> }> }) => {
      const run = hook.afterStart;
      if (run && file.records.some((r) => r.kind === "change-db" && r.stepResults["start-backend"] !== undefined)) {
        hook.afterStart = undefined;
        await run();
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
  const presented: unknown[] = [];
  const backend = createBackendController({
    state,
    paths: { settingsFile, journalFile },
    supervisor,
    managed: new ManagedBackendService(coordinator, supervisor),
    coordinator,
    lastBackup: { bindDatabase: () => undefined, recordFromBackend: () => undefined, invalidate: () => undefined },
    log: (line: string) => lines.push(line),
    openRepairWindow: () => undefined,
    prepareRuntime: async () => undefined,
    reinstallOnRefusal: false,
    notifyError: (failure: unknown) => presented.push(failure),
    whenReady: async () => undefined,
  } as never);
  const shared = { state, backend, supervisor, log: (line: string) => lines.push(line) };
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
    paths: { settingsFile, journalFile },
    info: { snapshot: async () => ({}) },
    success: { opens: () => 0, finish: () => undefined },
    stopForCopy: async () => (await supervisor.stop()).exited,
  } as never);
  const addProject = async (name: string) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, rootPath: join(root, "project") }),
    });
    expect(response.status).toBe(201);
  };
  return {
    ...{ root, oldPath, settingsFile, port, lines, supervisor, hook, state, backend, journal, addProject, presented },
    runner, journalFile,
    copy: () => copyAndSwitch({ source: oldPath, runner, stopFirst: true, keptText: "{copy}" } as never),
    local: join(place.data, "work-intelligence-local.sqlite"),
    onDisk: () => (JSON.parse(readFileSync(settingsFile, "utf8")) as { desired: { databasePath: string } }).desired.databasePath,
    pid: () => (supervisor as unknown as { active?: { child: { pid: number; kill(s: string): void; once(e: string, f: () => void): void } } }).active!.child,
  };
}
const names = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("SELECT name FROM projects").all() as Array<{ name: string }>).map((row) => row.name);
  } finally {
    db.close();
  }
};

describe("rt666 r2", () => {
  it("control: the copy is switched to", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    let verified = 0;
    at.hook.afterStart = async () => void (verified = performance.now());
    const switched = at.copy();
    expect(await switched).toMatchObject({ ok: true });
    console.log("control: ms from the verified start to the end of the switch", Math.round(performance.now() - verified));
    expect(at.onDisk()).toBe(at.local);
  }, 60_000);

  it("A: a verified, written-to database is kept when its service dies before the operation is recorded", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    at.hook.afterStart = async () => {
      expect(at.supervisor.running?.databaseIdentity.realPath).toBe(at.local); // the start WAS verified
      await at.addProject("written after the start");
      const child = at.pid();
      const gone = new Promise<void>((done) => child.once("exit", done));
      child.kill("SIGKILL");
      await gone;
    };
    const result = await at.copy();
    console.log("A", JSON.stringify(result), "served", (at.backend as { served?: (p: string) => boolean }).served?.(at.local), readdirSync(place.data));
    expect(existsSync(at.local)).toBe(true);
    expect(names(at.local)).toContain("written after the start");
  }, 60_000);

  it("B: a switch that answers failed is not left serving the new database", async () => {
    const at = await world();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    at.hook.afterStart = async () => {
      throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    };
    const result = await at.copy();
    const serving = at.supervisor.running?.databaseIdentity.realPath;
    console.log("B", JSON.stringify(result), { serving, disk: at.onDisk(), memory: at.state.databasePath(), backend: at.state.backend, owner: at.state.owner });
    if (serving) await at.addProject("written after 'failed'");
    if (serving) console.log("B old:", names(at.oldPath), "new:", names(at.local));
    expect(result).toMatchObject({ ok: false });
    expect(serving).toBe(at.onDisk());
  }, 60_000);

  it("D: 「改用這個資料庫」 whose settings cannot be written brings the previous service back", async () => {
    const at = await world();
    const chosen = join(at.root, "chosen.sqlite");
    new WorkIntelligenceStore(chosen).close();
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    const contents = { id: 1 };
    const storage = createStorageRiskService({ classifier: async () => ({ risk: "none", evidence: [], symlinked: false }) as never });
    const candidates = new CandidateRegistry(() => "00000000-0000-4000-8000-000000000001");
    (at.state as unknown as { candidates: unknown }).candidates = candidates;
    registerRepairIpc({
      state: at.state, supervisor: at.supervisor, storage, backend: at.backend,
      window: { contents: () => contents },
      success: { opens: () => 0, finish: () => undefined },
      info: { snapshot: async () => ({}) },
      paths: { settingsFile: at.settingsFile },
      currentOperation: () => null, log: () => undefined,
    } as never);
    const { offerCandidate } = await import("../../apps/desktop/src/main/candidate-offer.js");
    const id = await offerCandidate({ state: at.state, supervisor: at.supervisor, storage } as never, chosen);
    // The settings file can no longer be replaced: a folder is at its name.
    rmSync(at.settingsFile);
    mkdirSync(at.settingsFile);
    const press = place.handlers.get(REPAIR_CHANNELS.confirmDatabase) as (e: unknown, raw: unknown) => Promise<unknown>;
    const result = await press({ sender: contents, senderFrame: { url: REPAIR_PAGE_URL, parent: null } }, { candidateId: id });
    console.log("D", JSON.stringify(result), "running", at.supervisor.running?.databaseIdentity.realPath, at.state.backend);
    expect(result).toMatchObject({ ok: false, errorCode: "SETTINGS_NOT_WRITTEN" });
    expect(at.supervisor.running?.databaseIdentity.realPath).toBe(at.oldPath);
  }, 60_000);

  it("C: on the fallback port, a switch whose settings cannot be written brings the previous service back", async () => {
    const at = await world();
    const { createServer } = await import("node:net");
    const good = await freePort();
    // The App once ran on `good`; the port the settings name is now another program's.
    at.state.settings = { ...at.state.settings!, desired: { ...at.state.settings!.desired, port: good } };
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    at.state.settings = { ...at.state.settings!, desired: { ...at.state.settings!.desired, port: at.port } };
    writeFileSync(at.settingsFile, JSON.stringify(at.state.settings));
    const other = createServer();
    await new Promise<void>((done) => other.listen(at.port, "127.0.0.1", done));
    cleanups.push(() => new Promise<void>((done) => other.close(() => done())));
    expect(await at.backend.start("restart")).toEqual({ ok: true });
    expect(at.supervisor.running?.port).toBe(good);
    rmSync(at.settingsFile);
    mkdirSync(at.settingsFile);
    const result = await at.copy();
    console.log("C", JSON.stringify(result), "running", at.supervisor.running?.port, JSON.stringify(at.state.startupFallback));
    rmSync(at.settingsFile, { recursive: true });
    const retry = await at.backend.recovery.retryNow();
    console.log("C retry, the disk is fine again:", JSON.stringify(retry));
    expect(retry).toEqual({ ok: true });
  }, 60_000);

  it("first-run: settings that cannot be written stop at the page, and the retry uses the same database", async () => {
    const at = await world();
    const home = process.env.HOME;
    process.env.HOME = at.root;
    cleanups.push(() => void (process.env.HOME = home));
    const { createFirstRun } = await import("../../apps/desktop/src/main/first-run.js");
    at.state.settings = null;
    at.state.needsSetup = true;
    rmSync(at.settingsFile);
    mkdirSync(at.settingsFile);
    const setup = createFirstRun({
      state: at.state, supervisor: at.supervisor, backend: at.backend, copyRunner: at.runner,
      paths: { settingsFile: at.settingsFile },
      legacy: { refresh: async () => ({ kind: "none" }), latest: () => ({ kind: "none" }), blocks: async () => false, allow: () => undefined },
      window: { window: () => null }, log: (line: string) => at.lines.push(line), prepareRuntime: async () => undefined,
      onStarted: () => undefined, environment: {}, defaultPort: at.port,
      storage: { classify: async () => ({ risk: "none", evidence: [], symlinked: false }) },
    } as never);
    await setup.begin();
    const seen = () => readdirSync(place.data).filter((name) => name.endsWith(".sqlite"));
    for (let turn = 1; turn <= 2; turn += 1) {
      const refused = await setup.useDefaults(false, true);
      console.log("first-run refused", turn, (refused as { errorCode?: string }).errorCode, seen(), at.supervisor.running?.port, at.state.needsSetup, at.state.owner);
      expect(refused).toMatchObject({ ok: false, errorCode: "SETTINGS_NOT_WRITTEN" });
      expect(at.supervisor.running).toBeUndefined();
      expect(at.state.needsSetup).toBe(true);
    }
    rmSync(at.settingsFile, { recursive: true });
    expect(await setup.useDefaults(false, true)).toMatchObject({ ok: true });
    expect(seen()).toEqual(["work-intelligence.sqlite"]);
    expect(at.onDisk()).toBe(join(place.data, "work-intelligence.sqlite"));
  }, 60_000);

  it("E: a verdict asked for after the place changed is not one judged before", async () => {
    let risk = "none";
    let open!: () => void;
    const gate = new Promise<void>((done) => (open = done));
    let asks = 0;
    const storage = createStorageRiskService({
      classifier: async () => {
        const seen = risk;
        asks += 1;
        if (asks === 1) await gate;
        return { risk: seen, evidence: [], symlinked: false } as never;
      },
    });
    const early = storage.classify("/synthetic/db.sqlite");
    risk = "cloud-sync";
    const decided = storage.classify("/synthetic/db.sqlite");
    open();
    await early;
    expect((await decided).risk).toBe("cloud-sync");
  });
});