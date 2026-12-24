/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
// The main-process modules read the built package, so these come from the same build (one class, one type).
import {
  BackendSupervisor,
  FileOperationJournalStore,
  ManagedBackendService,
  OperationCoordinator,
  OperationJournal,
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
    stopForCopy: async () => (await supervisor.stop()).exited,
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
