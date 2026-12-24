import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  BackendRecovery,
  databaseKey,
  STORAGE_NETWORK_CODE,
  ErrorPresenter,
  interpretManagedStart,
  RestartPolicy,
  decideRuntimeRecovery,
  planPortFallback,
  PORT_FAILURE_CODES,
  sameAsLastKnownGood,
  isRuntimeReinstallable,
  type BackendInfo,
  type BundledRuntimeStatus,
  type BackendStartRequest,
  type BackendStopReport,
  type BackendSupervisor,
  type DesktopSettingsV1,
  type LastBackupTracker,
  type LaunchMode,
  type ManagedBackendService,
  type JournalJson,
  type OperationCoordinator,
  type OperationStepContext,
  type RestartOutcome,
  type ShellFailure,
} from "@work-intelligence/desktop-core";
import type { DesktopFacts } from "@work-intelligence/schema";
import type { DesktopPaths } from "./config.js";
import type { Logger } from "./log.js";
import { RuntimeProvisionError } from "./runtime-provision.js";
import type { ShellState } from "./state.js";

export interface StartOverride {
  readonly databasePath: string;
  readonly expectedIdentity: NonNullable<BackendStartRequest["expectedIdentity"]>;
  readonly allowSchemaMigration: boolean;
}

export type StartKind = "takeover" | "restart" | "change-db" | "change-port" | "restore" | "maintenance";

export interface PortStart {
  readonly port: number;
  readonly from: number;
}

export interface BackendController {
  start(kind: StartKind, override?: StartOverride, operationId?: string): Promise<RestartOutcome>;
  readonly recovery: BackendRecovery;
  restoreWhileStopped(
    replace: (context: OperationStepContext) => Promise<JournalJson | void>,
    operationId?: string,
  ): Promise<RestartOutcome>;
  maintainWhileStopped(
    work: (context: OperationStepContext) => Promise<JournalJson | void>,
    operationId?: string,
  ): Promise<RestartOutcome>;
  startOnPort(change: PortStart, operationId?: string): Promise<RestartOutcome>;
  /** `unproven`: a child was not seen to exit, or the port is still held, so the service is not called stopped. */
  stop(): Promise<"busy" | "stopped" | "unproven">;
  presenter(): ErrorPresenter;
  useLaunchMode(mode: LaunchMode): void;
  attach(): void;
}

/**
 * After an operation that did not complete: the service runs, or its failure is reported and may be retried. A service that
 * was never stopped is left alone. False when it does not run.
 */
export async function bringBack(
  backend: Pick<BackendController, "start" | "presenter" | "recovery">,
  supervisor: Pick<BackendSupervisor, "running">,
): Promise<boolean> {
  if (supervisor.running !== undefined) return true;
  const restored: RestartOutcome = await backend
    .start("restart")
    .catch(() => ({ ok: false as const, code: "REPAIR_REQUIRED" }));
  if (restored.ok) backend.presenter().clear();
  else if (!restored.busy) backend.recovery.handleFailure(restored);
  return restored.ok;
}

/** @internal test-only */
export interface BackendControllerOptions {
  readonly state: ShellState;
  readonly paths: DesktopPaths;
  readonly supervisor: BackendSupervisor;
  readonly managed: ManagedBackendService;
  readonly coordinator: OperationCoordinator;
  readonly lastBackup: LastBackupTracker;
  readonly log: Logger;
  readonly openRepairWindow: () => void;
  readonly prepareRuntime: (verifyInstalled: boolean) => Promise<BundledRuntimeStatus | undefined>;
  readonly reinstallOnRefusal: boolean;
  readonly notifyError: (failure: ShellFailure) => void;
  /** The backend starts before Electron is ready, so an early exit waits for it before recovery may show a window or notification. */
  readonly whenReady: () => Promise<void>;
  readonly legacyBlocks?: (databasePath: string) => Promise<boolean>;
  readonly sameDatabaseServerOn?: (port: number, databasePath: string) => Promise<boolean>;
  /** Whether the database's storage, judged at this start, is one the App never serves from. */
  readonly storageRefused?: (databasePath: string) => Promise<boolean>;
  /** Whether the database's storage, judged at this start, is one a database may be updated at (#666). */
  readonly upgradeAllowed?: (databasePath: string) => Promise<boolean>;
  readonly desktopFacts?: (databasePath: string) => DesktopFacts | undefined;
  readonly backendEnvironment?: Readonly<Record<string, string>>;
}

export function createBackendController(options: BackendControllerOptions): BackendController {
  const { state, paths, supervisor, managed, coordinator, lastBackup, log } = options;
  let presenter = new ErrorPresenter("interactive", presenterActions());
  let runtimeSuspect = false;
  let reinstallAttempted = false;
  let portFallbackFailed: number | null = null;

  function presenterActions() {
    return {
      openRepairWindow: options.openRepairWindow,
      setTrayAttention: () => state.touch(),
      notify: options.notifyError,
    };
  }

  /** Records the verified service; `switched` is what this start moves the settings to, written in the same file. */
  async function persistActive(info: BackendInfo, switched: Partial<DesktopSettingsV1["desired"]>): Promise<boolean> {
    if (!state.settings) return true;
    const active: NonNullable<DesktopSettingsV1["active"]> = {
      databaseIdentity: info.databaseIdentity,
      port: info.port,
      runtimeVersion: info.appVersion,
      serviceOwner: "desktop",
    };
    const lastKnownGood: NonNullable<DesktopSettingsV1["lastKnownGood"]> = {
      databaseIdentity: info.databaseIdentity,
      port: info.port,
      runtimeVersion: info.appVersion,
    };
    try {
      await state.updateSettings(paths.settingsFile, (current) => {
        const desired = { ...current.desired, ...switched };
        // A steady-state start finds the same record: the fsync'd rewrite is skipped.
        if (
          isDeepStrictEqual(current.active, active) &&
          isDeepStrictEqual(current.lastKnownGood, lastKnownGood) &&
          isDeepStrictEqual(current.desired, desired)
        ) {
          return null;
        }
        return { ...current, desired, active, lastKnownGood };
      });
      return true;
    } catch (error) {
      log(`[shell] could not record the active service: ${error instanceof Error ? error.message : "unknown error"}`);
      return false;
    }
  }

  /**
   * A start that failed because its port is unusable gets one more try on the port the last verified start used (a start
   * the user asked to move to another port never does). The settings' own port stays as the user chose it. A fallback
   * port that is unusable too returns the original failure; a fallback that fails for another reason returns that one,
   * since the port problem was got past. See startup-fallback.ts.
   */
  async function start(
    kind: StartKind,
    override?: StartOverride,
    operationId: string = randomUUID(),
  ): Promise<RestartOutcome> {
    const outcome = await startWithRuntimeRecovery(kind, override, operationId);
    if (outcome.ok || outcome.busy || kind === "change-port" || !state.settings) return outcome;
    const wantedPort = state.settings.desired.port;
    // Read before the fallback start: a verified start overwrites it with its own record.
    const lastGood = state.settings.lastKnownGood;
    const plan = planPortFallback({
      failureCode: outcome.code,
      attemptedPort: wantedPort,
      lastKnownGood: lastGood,
      alreadyTried: portFallbackFailed === wantedPort,
    });
    if (!plan) return outcome;
    const databasePath = override?.databasePath ?? state.settings.desired.databasePath;
    if (
      outcome.code === "PORT_OCCUPIED_BY_OTHER" &&
      (await options.sameDatabaseServerOn?.(wantedPort, databasePath).catch(() => false))
    ) {
      // Another Work Intelligence server (CLI or standalone) already serves this database on that port: a fallback would
      // start a second server on one database. The original failure goes to repair, which names the busy port.
      log(`[shell] port ${wantedPort} is held by another Work Intelligence server on this database; no fallback`);
      return outcome;
    }
    log(`[shell] port ${wantedPort} unusable (${outcome.code}); trying the last working port ${plan.port}`);
    const fallback = await startOnce(kind, override, randomUUID(), undefined, undefined, plan.port);
    if (fallback.ok) {
      const started = supervisor.running;
      state.startupFallback = {
        kind: "port-restored",
        wantedPort,
        usedPort: plan.port,
        code: outcome.code,
        runtimeVersion: plan.runtimeVersion,
        sameDatabase: started ? sameAsLastKnownGood(lastGood, started.databaseIdentity) : false,
      };
      state.touch();
      return fallback;
    }
    if (fallback.busy || !PORT_FAILURE_CODES.has(fallback.code)) return fallback;
    // Remembered, so the automatic restarts do not try the same port again this App run.
    portFallbackFailed = wantedPort;
    state.startupFallback = { kind: "port-failed", wantedPort, triedPort: plan.port, code: outcome.code };
    state.touch();
    return outcome;
  }

  async function startWithRuntimeRecovery(
    kind: StartKind,
    override: StartOverride | undefined,
    operationId: string,
  ): Promise<RestartOutcome> {
    const outcome = await startOnce(kind, override, operationId);
    if (
      outcome.ok ||
      outcome.busy ||
      decideRuntimeRecovery({
        canReinstall: options.reinstallOnRefusal,
        failureCode: outcome.code,
        alreadyAttempted: reinstallAttempted,
      }) === "none"
    ) {
      return outcome;
    }
    reinstallAttempted = true;
    let status: BundledRuntimeStatus | undefined;
    try {
      status = await options.prepareRuntime(true);
    } catch (error) {
      runtimeSuspect = true;
      return { ok: false, code: error instanceof RuntimeProvisionError ? error.code : "RUNTIME_INSTALL_FAILED" };
    }
    // Verified fine and nothing replaced: the runtime was not the cause, so another start would fail the same way.
    if (status !== "reinstalled" && status !== "installed") return outcome;
    log("[shell] runtime reinstalled after the backend refused it");
    return startOnce(kind, override, randomUUID());
  }

  /** A failure that did not stop the service: it is called stopped, and in need of repair, only where there is none. */
  function settleUntouched(previousState: ShellState["backend"]): void {
    if (supervisor.running === undefined) {
      state.backend = "stopped";
      state.setOwner("NEEDS_REPAIR");
    } else {
      state.backend = previousState;
    }
  }

  /**
   * After a stop: false when it was not proven, since a child not seen to exit, or a port still held, may still be
   * serving and is not called stopped.
   */
  function settleStopped(report: BackendStopReport): boolean {
    const proven = report.exited && report.portReleased;
    state.backend = proven ? "stopped" : "running";
    return proven;
  }

  async function stop(): Promise<"busy" | "stopped" | "unproven"> {
    const stopped = await managed.stop();
    if (stopped.status !== "stopped") return "busy";
    return settleStopped(stopped.report) ? "stopped" : "unproven";
  }

  async function startOnce(
    kind: StartKind,
    override: StartOverride | undefined,
    operationId: string,
    portChange?: PortStart,
    whileStopped?: (context: OperationStepContext) => Promise<JournalJson | void>,
    /** The port of the last verified start, tried because the settings' port is unusable; the settings are not changed. */
    fallbackPort?: number,
  ): Promise<RestartOutcome> {
    const { settings } = state;
    if (!settings) return { ok: false, code: "REPAIR_REQUIRED" };
    const databasePath = override?.databasePath ?? settings.desired.databasePath;
    if (options.legacyBlocks && (await options.legacyBlocks(databasePath))) {
      log("[shell] start held back: the old login service may use this database");
      settleUntouched(state.backend);
      return { ok: false, code: "LEGACY_SERVICE_ACTIVE" };
    }
    // DB_ is a deterministic code: the restart policy schedules no automatic retry for it, so this cannot loop.
    if (await options.storageRefused?.(databasePath)) {
      log("[shell] start refused: the database is on a network share");
      settleUntouched(state.backend);
      return { ok: false, code: STORAGE_NETWORK_CODE };
    }
    const port = portChange?.port ?? fallbackPort ?? settings.desired.port;
    // The status page shows the port the App committed for this backend.
    const desktop: DesktopFacts = { ...options.desktopFacts?.(databasePath), activePort: port };
    const previousState = state.backend;
    state.backend = "starting";
    try {
      await options.prepareRuntime(runtimeSuspect);
    } catch (error) {
      runtimeSuspect = true;
      // Nothing was stopped yet: a service that is still running keeps serving, and the window must not say it needs repair.
      settleUntouched(previousState);
      return { ok: false, code: error instanceof RuntimeProvisionError ? error.code : "RUNTIME_INSTALL_FAILED" };
    }
    // The caller's yes is what the user consented to; whether the place takes an update is judged here, after the dialogs
    // and the runtime preparation, so it is the place as this start finds it.
    const allowSchemaMigration =
      override?.allowSchemaMigration === true && (await (options.upgradeAllowed?.(databasePath) ?? true));
    const result = await managed.start({
      operationId,
      kind,
      previousOwner: state.owner,
      backend: {
        port,
        databasePath,
        backupDirectory: settings.desired.backupDirectory,
        ...(override ? { expectedIdentity: override.expectedIdentity } : {}),
        ...(allowSchemaMigration ? { allowSchemaMigration: true } : {}),
        // An upgrade's child migrates only while this journal records its run unrevoked (the upgrade fence, M-1).
        upgradeJournalPath: paths.journalFile,
        desktop,
        ...(options.backendEnvironment ? { environment: options.backendEnvironment } : {}),
      },
      // The identity the user confirmed: what startup recovery compares the settings' database with after a crash.
      ...(override ? { selectedDb: override.expectedIdentity } : {}),
      ...(portChange ? { details: { from: portChange.from, to: portChange.port } } : {}),
      stopRunning: supervisor.running !== undefined,
      ...(whileStopped ? { whileStopped } : {}),
    });
    const outcome = interpretManagedStart(result);
    if (outcome.kind === "busy") {
      // Another operation holds the lock: nothing changed here, and nothing failed.
      state.backend = previousState;
      return { ok: false, busy: true };
    }
    runtimeSuspect = outcome.kind === "failed" && isRuntimeReinstallable(outcome.code);
    if (outcome.kind === "started" && result.backend) {
      state.backend = "running";
      // A start on the port the settings name ends any earlier fallback note.
      if (fallbackPort === undefined) {
        state.startupFallback = null;
        portFallbackFailed = null;
      }
      log(`[shell] backend started pid=${result.backend.pid} port=${result.backend.port}`);
      lastBackup.bindDatabase(databaseKey(result.backend.databaseIdentity));
      const recorded = await persistActive(result.backend, {
        ...(override ? { databasePath } : {}),
        ...(portChange ? { port: portChange.port } : {}),
      });
      // A switch counts once the settings on disk name it. A write that failed changed neither file nor memory, so the
      // disk holds what memory does, except before first-run setup has any file. A fallback port is never written.
      const onDisk =
        recorded ||
        (!state.needsSetup &&
          state.settings?.desired.databasePath === databasePath &&
          state.settings.desired.port === (portChange?.port ?? settings.desired.port));
      if (!onDisk) {
        const proven = settleStopped(await supervisor.stop());
        state.setOwner("NEEDS_REPAIR");
        if (!proven) return { ok: false, code: "REPAIR_REQUIRED" };
        return { ok: false, code: portChange ? "REPAIR_REQUIRED" : "SETTINGS_NOT_WRITTEN" };
      }
      state.setOwner("MANAGED");
      return { ok: true };
    }
    if (!result.stopped) {
      // The operation failed before it had the service, as when its journal record could not be written.
      settleUntouched(previousState);
    } else {
      const proven = settleStopped(result.stopped);
      state.setOwner("NEEDS_REPAIR");
      if (!proven) return { ok: false, code: "REPAIR_REQUIRED" };
    }
    if (outcome.kind !== "failed") return { ok: false, code: "REPAIR_REQUIRED" };
    return { ok: false, code: outcome.code, ...(outcome.upgrade ? { upgrade: outcome.upgrade } : {}) };
  }

  const recovery = new BackendRecovery({
    policy: new RestartPolicy({ clock: () => Date.now() }),
    get presenter() {
      return presenter;
    },
    errors: state.recentErrors,
    restart: (operationId) => start("restart", undefined, operationId),
    isServing: () => supervisor.running !== undefined,
    // A timer must not touch a backend that is healthy, or one an operation is already (re)starting.
    shouldAutoRetry: () => coordinator.current() === null && supervisor.running === undefined,
    now: () => new Date(),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
    onOwnerChange: (owner) => state.setOwner(owner),
    log,
  });

  return {
    start,
    restoreWhileStopped: (replace, operationId = randomUUID()) =>
      startOnce("restore", undefined, operationId, undefined, replace),
    maintainWhileStopped: (work, operationId = randomUUID()) =>
      startOnce("maintenance", undefined, operationId, undefined, work),
    startOnPort: (change, operationId = randomUUID()) => startOnce("change-port", undefined, operationId, change),
    stop,
    recovery,
    presenter: () => presenter,
    useLaunchMode: (mode) => {
      presenter = new ErrorPresenter(mode, presenterActions());
    },
    attach: () => {
      supervisor.onBackupCompleted((at, identity) => lastBackup.recordFromBackend(at, databaseKey(identity)));
      // Some API call may have written or removed a backup file: the folder is read again at the next look.
      supervisor.onBackupsChanged(() => lastBackup.invalidate());
      supervisor.onUnexpectedExit((event) => {
        log(`[shell] backend exited unexpectedly: ${event.code}`);
        state.backend = "crashed";
        void options
          .whenReady()
          .then(() => recovery.handleFailure({ code: event.code }))
          .catch((error: unknown) => {
            log(`[shell] recovery failed: ${error instanceof Error ? error.message : "unknown error"}`);
          });
      });
    },
  };
}
