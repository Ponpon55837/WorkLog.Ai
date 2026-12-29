import {
  backupOptionsFromEnvironment,
  DatabaseInitializationError,
  DatabaseMaintenanceError,
  maintainDatabase,
  type DatabaseMaintenanceErrorCode,
} from "@work-intelligence/storage";
import type {
  DatabaseInitializationErrorCode,
  DesktopMaintainResultMessage,
  DesktopMaintenanceHintMessage,
} from "@work-intelligence/schema";
import { statSync } from "node:fs";
import { inspectDatabaseReadOnlyMetadata, shouldSuggestReclaim } from "./database-inspection.js";
import { preflightDatabase } from "./database-preflight.js";

type MaintainAnswer = DesktopMaintainResultMessage extends infer T
  ? T extends unknown
    ? Omit<T, "type">
    : never
  : never;

// Storage stops maintenance already has a status for; every other code goes up as it is.
const STOPS_WITH_A_STATUS: Partial<
  Record<DatabaseInitializationErrorCode, "read-only" | "missing" | "needs-recovery">
> = {
  DATABASE_READ_ONLY: "read-only",
  DATABASE_FILE_MISSING: "missing",
  DATABASE_NEEDS_RECOVERY: "needs-recovery",
};

// Every code has a row, so a new one fails the build. The time-reading codes belong to the repair command alone.
const MAINTENANCE_ERROR_STATUS = {
  DATABASE_MISSING: "missing",
  DATABASE_IN_USE: "in-use",
  DATABASE_INVALID: "invalid",
  DATABASE_NEEDS_MIGRATION: "needs-migration",
  DATABASE_INTEGRITY_FAILED: "integrity-failed",
  DATABASE_BACKUP_FAILED: "backup-failed",
  DATABASE_MAINTENANCE_FAILED: "failed",
  TIME_READING_NOT_LISTED: "failed",
  TIME_READING_INVALID: "failed",
  TIME_READING_CONFLICT: "failed",
} as const satisfies Record<DatabaseMaintenanceErrorCode, string>;

export async function maintainForApp(request: {
  readonly mode: "maintain" | "check";
  readonly databasePath: string;
  readonly backupDirectory?: string;
}): Promise<MaintainAnswer> {
  const { mode } = request;
  // A writable connection would make SQLite undo a hot journal beside the file, which only the App's own undo may do.
  // A read-only look comes first, and nothing more happens while it finds one; the check cannot read past one either.
  if ((await preflightDatabase(request.databasePath)).status === "needs-recovery") {
    return { mode, status: "needs-recovery" };
  }
  if (mode === "check") {
    const found = await inspectDatabaseReadOnlyMetadata(request.databasePath, { checkIntegrity: true });
    if (found.state === "missing") return { mode, status: "missing" };
    if (found.state === "unreadable") return { mode, status: "invalid" };
    return {
      mode,
      status: found.integrity === "ok" ? "ok" : "integrity-failed",
      ...(found.foreignKeyViolations ? { foreignKeyViolations: found.foreignKeyViolations } : {}),
    };
  }
  const before = fileBytes(request.databasePath);
  try {
    const result = maintainDatabase({
      databasePath: request.databasePath,
      // The App upgrades a database in use only through the update the user approves.
      currentVersionOnly: true,
      backup: {
        ...backupOptionsFromEnvironment(request.databasePath),
        ...(request.backupDirectory ? { directory: request.backupDirectory } : {}),
      },
    });
    const after = fileBytes(request.databasePath);
    return {
      mode,
      status: "ok",
      backupFileName: result.backupFileName,
      ...(before !== undefined && after !== undefined && before > after ? { reclaimedBytes: before - after } : {}),
    };
  } catch (error) {
    if (error instanceof DatabaseMaintenanceError) return { mode, status: MAINTENANCE_ERROR_STATUS[error.code] };
    if (error instanceof DatabaseInitializationError) {
      const status = STOPS_WITH_A_STATUS[error.code];
      return status ? { mode, status } : { mode, status: "stopped", code: error.code };
    }
    return { mode, status: "failed" };
  }
}

function fileBytes(path: string): number | undefined {
  try {
    return statSync(path).size;
  } catch {
    return undefined;
  }
}

export async function readMaintenanceHint(
  databasePath: string,
): Promise<Omit<DesktopMaintenanceHintMessage, "type" | "requestId">> {
  const found = await inspectDatabaseReadOnlyMetadata(databasePath);
  if (found.state === "missing" || found.state === "unreadable") return {};
  const run = found.maintenance;
  return {
    ...(found.reclaimableBytes === undefined ? {} : { reclaimableBytes: found.reclaimableBytes }),
    ...(found.bytes === undefined ? {} : { databaseBytes: found.bytes }),
    ...(found.reclaimableBytes === undefined
      ? {}
      : { suggest: shouldSuggestReclaim(found.reclaimableBytes, found.bytes ?? 0) }),
    ...(run
      ? {
          last: {
            status: run.status,
            at: run.completedAt ?? run.startedAt,
            ...(run.failureCode ? { failureCode: run.failureCode } : {}),
          },
        }
      : {}),
  };
}
