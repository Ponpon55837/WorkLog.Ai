import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { normalizePathForCompare } from "@work-intelligence/shared/file-identity";
import {
  awaitsUpgradeEnding,
  runStartupRecovery,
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
}

function samePath(left: string, right: string): boolean {
  const resolved = (path: string) => {
    try {
      return realpathSync.native(path);
    } catch {
      return path;
    }
  };
  return normalizePathForCompare(resolved(left)) === normalizePathForCompare(resolved(right));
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
    let upgradeTargetInSettings: boolean | undefined;
    // The file an upgrade ran on is the one its run recorded (S-2): for a database switch, not the settings' database;
    // for a first run cut off before its settings were written, the database it staged (B32 round 4, S-a). The run is
    // revoked and that file read whether or not settings exist.
    const run = awaitsUpgradeEnding(record) ? record.upgradeRun : null;
    const path =
      run?.databasePath ?? (settings !== null && needsDatabase(record) ? settings.desired.databasePath : undefined);
    if (path !== undefined) {
      await options.prepareRuntime();
      if (run && settings !== null) upgradeTargetInSettings = samePath(run.databasePath, settings.desired.databasePath);
      // The configured database is the one the App opens next, so a hot journal beside it is applied once it is kept in
      // the backups folder (#677 round 3); any other file is only read, and a hot journal leaves its version unknown.
      // `quickCheck` only for the old service's disable, which may have ended a writer mid-transaction.
      const recover =
        settings !== null && samePath(path, settings.desired.databasePath)
          ? { backupDirectory: settings.desired.backupDirectory }
          : undefined;
      const read = async (previewOptions: { quickCheck?: boolean; settled?: boolean }) => {
        const preview = await supervisor.preview(path, { ...previewOptions, ...(recover ? { recover } : {}) });
        if (preview.outcome === "failed") throw new Error(`the database check could not run (${preview.code})`);
        dbIdentity = preview.preflight.status === "ok" ? (preview.preflight.identity ?? null) : null;
        dbSchemaVersion = preview.preflight.status === "ok" ? (preview.preflight.schemaVersion ?? null) : null;
        return preview.preflight.status;
      };
      // A read under the file's write lock, waiting for it without a limit, which the tray says; quitting is the way out.
      const settledRead = async (previewOptions: { quickCheck?: boolean }) => {
        state.waitingForDatabaseWriter = true;
        state.touch();
        try {
          await read({ ...previewOptions, settled: true });
        } finally {
          state.waitingForDatabaseWriter = false;
          state.touch();
        }
      };
      if (awaitsUpgradeEnding(record)) {
        // The upgrade fence (M-1): the run is revoked in the journal first, then the version is read under the file's
        // write lock. A child that took the lock earlier has committed or rolled back once the read gets it; one that
        // takes it later reads the revocation and changes nothing. A writer that keeps the lock (the interrupted update
        // or another program) makes the read wait.
        if (run && !run.revoked) await journal.revokeUpgradeRun(record.operationId);
        await settledRead({});
      } else {
        const previewOptions = record.kind === "legacy-disable" ? { quickCheck: true } : {};
        // A lock kept past the plain read's bounded wait means another writer is still at work: not known yet, never a
        // file problem (graph red team M1), so the read waits for that writer as the fence's read does.
        if ((await read(previewOptions)) === "busy") await settledRead(previewOptions);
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
      ...(upgradeTargetInSettings === undefined ? {} : { upgradeTargetInSettings }),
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
