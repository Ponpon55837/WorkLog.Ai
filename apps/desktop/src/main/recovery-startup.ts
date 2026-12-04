import { dirname } from "node:path";
import {
  awaitsUpgradeEnding,
  runStartupRecovery,
  settledSchemaVersion,
  settleOrphanCopy,
  type BackendSupervisor,
  type DatabaseIdentityRecord,
  type LegacyServiceDetection,
  type OperationJournal,
  type OperationRecord,
  type ProbeReport,
  type StartupRecoveryResult,
} from "@work-intelligence/desktop-core";
import type { Logger } from "./log.js";
import { defaultSettings, type SettingsLoad } from "./settings.js";
import type { ShellState } from "./state.js";

export interface StartupRecoveryOptions {
  readonly journal: OperationJournal;
  readonly state: ShellState;
  readonly supervisor: Pick<BackendSupervisor, "running" | "preview">;
  readonly detectLegacy: () => Promise<LegacyServiceDetection>;
  readonly prepareRuntime: () => Promise<unknown>;
  readonly platform: NodeJS.Platform;
  readonly settingsLoad: SettingsLoad;
  readonly log: Logger;
  /** Tests replace the process check; by default a signal-0 probe (`EPERM` means the process exists). */
  readonly processAlive?: (pid: number) => boolean;
  readonly sleep?: (ms: number) => Promise<void>;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === "EPERM";
  }
}

function needsDatabase(record: OperationRecord): boolean {
  return (
    record.kind === "change-db" ||
    record.kind === "legacy-disable" ||
    record.selectedDb !== null ||
    record.schemaVersionAtStart !== null
  );
}

export function recoverAtStartup(options: StartupRecoveryOptions): Promise<StartupRecoveryResult> {
  const { journal, state, supervisor, platform, log } = options;
  const copyDirectory = dirname(defaultSettings().desired.databasePath);
  let detection: Promise<LegacyServiceDetection> | undefined;

  async function probe(record: OperationRecord): Promise<ProbeReport> {
    detection ??= options.detectLegacy();
    const legacy = await detection;
    const settings = state.settings;
    let dbIdentity: DatabaseIdentityRecord | null = null;
    let dbSchemaVersion: number | null = null;
    if (settings !== null && needsDatabase(record)) {
      await options.prepareRuntime();
      const path = settings.desired.databasePath;
      // The read-only child opens the file without writing; `quickCheck` only for the old service's disable, which may have ended a writer mid-transaction.
      const read = async (previewOptions: { quickCheck?: boolean; settled?: boolean }) => {
        const preview = await supervisor.preview(path, previewOptions);
        if (preview.outcome === "failed") throw new Error(`the database check could not run (${preview.code})`);
        dbIdentity = preview.preflight.status === "ok" ? (preview.preflight.identity ?? null) : null;
        dbSchemaVersion = preview.preflight.status === "ok" ? (preview.preflight.schemaVersion ?? null) : null;
        return dbSchemaVersion;
      };
      if (awaitsUpgradeEnding(record)) {
        // An upgrade's ending is read under the write lock once its child is gone (M-1): a busy lock is a writer still
        // in its transaction, so the App waits, says so in the tray, and quitting is the way out.
        state.upgradeSettling = true;
        state.touch();
        try {
          await settledSchemaVersion(record, {
            read: () => read({ settled: true }),
            processAlive: options.processAlive ?? processAlive,
            now: () => Date.now(),
            sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
          });
        } finally {
          state.upgradeSettling = false;
          state.touch();
        }
      } else {
        await read(record.kind === "legacy-disable" ? { quickCheck: true } : {});
      }
    }
    return {
      oldServiceRegistered: legacy.kind === "found",
      oldServiceEnabled: legacy.kind === "found" && legacy.enabled === "enabled",
      oldServiceRunning: legacy.kind === "found" && legacy.running === "running",
      desktopChild: { running: supervisor.running !== undefined, identityVerified: false },
      dbSchemaVersion,
      dbIdentity,
      migrationEvidence: false,
      settingsPort: settings?.desired.port ?? null,
      settingsState: settings === null ? "absent" : settings.active ? "active" : "no-active",
    };
  }

  return runStartupRecovery({
    journal,
    settingsUnreadable: options.settingsLoad === "repair",
    probe,
    settleCopy: (copyPath, record) =>
      settleOrphanCopy({
        copyPath,
        copyDirectory,
        // Every database this App knows it uses: the settings' two paths and the one the state serves right now.
        settingsDatabasePaths: [
          state.settings?.desired.databasePath,
          state.settings?.active?.databaseIdentity.realPath,
          state.databasePath(),
        ],
        recordUpdatedAt: record.updatedAt,
        platform,
      }),
    log,
  });
}
