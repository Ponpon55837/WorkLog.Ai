import { realpathSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { normalizePathForCompare } from "@work-intelligence/shared/file-identity";
import {
  awaitsUpgradeEnding,
  canonicalDatabasePath,
  runStartupRecovery,
  type BackendSupervisor,
  type CopyState,
  type DatabaseIdentityRecord,
  type LegacyServiceDetection,
  type OperationJournal,
  type OperationRecord,
  type ProbeReport,
  type StartupRecoveryResult,
} from "@work-intelligence/desktop-core";
import type { Logger } from "./log.js";
import type { SettingsLoad } from "./settings.js";
import type { ShellState } from "./state.js";
import type { StorageRiskService } from "./storage-risk.js";
import { settledPreview, verdictFor } from "./unfinished-change.js";

export interface StartupRecoveryOptions {
  readonly journal: OperationJournal;
  readonly state: ShellState;
  readonly supervisor: Pick<BackendSupervisor, "running" | "preview">;
  readonly storage: Pick<StorageRiskService, "classify">;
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
  let detection: Promise<LegacyServiceDetection> | undefined;

  async function copyState(copyPath: string): Promise<CopyState> {
    const key = canonicalDatabasePath(copyPath, platform);
    // Every database this App knows it uses: the settings' two paths and the one the state serves right now.
    const inUse = [
      state.settings?.desired.databasePath,
      state.settings?.active?.databaseIdentity.realPath,
      state.databasePath(),
    ].some((path) => typeof path === "string" && path.length > 0 && canonicalDatabasePath(path, platform) === key);
    if (inUse) return "in-use";
    try {
      await lstat(copyPath);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") return "absent";
      throw error;
    }
    return "left";
  }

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
      const take = (preview: Awaited<ReturnType<typeof supervisor.preview>>) => {
        if (preview.outcome === "failed") throw new Error(`the database check could not run (${preview.code})`);
        dbIdentity = preview.preflight.status === "ok" ? (preview.preflight.identity ?? null) : null;
        dbSchemaVersion = preview.preflight.status === "ok" ? (preview.preflight.schemaVersion ?? null) : null;
        return preview.preflight.status;
      };
      const fence = awaitsUpgradeEnding(record);
      // The upgrade fence (M-1): the run is revoked in the journal first, then the version is read under the file's
      // write lock. A child that took the lock earlier has committed or rolled back once the read gets it; one that
      // takes it later reads the revocation and changes nothing. A writer that keeps the lock (the interrupted update or
      // another program) makes the read wait.
      if (fence && run && !run.revoked) await journal.revokeUpgradeRun(record.operationId);
      // `quickCheck` only for the old service's disable, which may have ended a writer mid-transaction.
      const quickCheck = record.kind === "legacy-disable";
      const status = take(await supervisor.preview(path, quickCheck ? { quickCheck } : {}));
      // Outside the fence, a lock kept past the plain read's bounded wait means another writer is still at work: not
      // known yet, never a file problem (graph red team M1), so the read waits for that writer as the fence's does.
      // A hot journal is a write the App's own operation left halfway (the update, or the old service it stopped). The
      // read under the lock makes SQLite undo it, which is the App's to decide here only because its journal records it
      // was at work on this very file (#677), and only where `settleVerdict` allows it.
      const settle =
        status === "needs-recovery"
          ? (await verdictFor(options.storage, path)) === "allowed"
          : fence || status === "busy";
      if (settle) take(await settledPreview(options, path, quickCheck));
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
    copyState,
    log,
  });
}
