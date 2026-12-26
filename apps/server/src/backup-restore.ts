import { lstatSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { basename, join } from "node:path";
import {
  backupOptionsFromEnvironment,
  DatabaseInitializationError,
  compareBackup,
  defaultBackupDirectory,
  initializeWorkIntelligenceDatabase,
  openDatabaseConnection,
  inspectDatabaseBackup,
  listDatabaseBackups,
  restoreDatabase,
  RestoreDatabaseError,
  type RestoreExpectation,
} from "@work-intelligence/storage";
import {
  DESKTOP_MAX_INSPECTED_BACKUPS,
  DESKTOP_MAX_BACKUP_ROOTS,
  type DatabaseInitializationErrorCode,
  type DesktopBackupCompareResultMessage,
  type DesktopBackupRootsResultMessage,
  type DesktopInspectedBackup,
  type DesktopRestoreResultMessage,
} from "@work-intelligence/schema";
import { publishedIdentity, type DatabaseIdentity } from "./database-preflight.js";
import { MISSING_PROJECT_ROOT } from "@work-intelligence/core";
import { sliceWholeCharacters } from "@work-intelligence/shared";

export interface InspectBackupsResult {
  readonly items: readonly DesktopInspectedBackup[];
  readonly directoryReadable: boolean;
}

function fileBytes(path: string): number | undefined {
  try {
    const stats = lstatSync(path);
    return stats.isFile() ? stats.size : undefined;
  } catch {
    return undefined;
  }
}

function inspectFile(path: string, integrity: boolean): DesktopInspectedBackup {
  const bytes = fileBytes(path);
  const fileName = basename(path);
  if (bytes === undefined) return { path, fileName, bytes: 0, status: "missing", needsMigration: false };
  const found = inspectDatabaseBackup(path, { integrity });
  if (found.status === "ok") {
    return {
      path,
      fileName,
      bytes,
      status: "ok",
      schemaVersion: found.schemaVersion,
      needsMigration: found.needsMigration,
      projects: found.projects,
      sessions: found.sessions,
    };
  }
  if (found.status === "newer-schema") {
    return {
      path,
      fileName,
      bytes,
      status: "newer-schema",
      schemaVersion: found.schemaVersion,
      needsMigration: false,
    };
  }
  return { path, fileName, bytes, status: found.status, needsMigration: false };
}

export function inspectBackups(request: {
  readonly databasePath: string;
  readonly backupDirectory?: string;
  readonly files?: readonly string[];
  readonly integrity?: boolean;
  readonly limit?: number;
}): InspectBackupsResult {
  const integrity = request.integrity !== false;
  if (request.files) {
    return { items: request.files.map((file) => inspectFile(file, integrity)), directoryReadable: true };
  }
  const directory = request.backupDirectory ?? defaultBackupDirectory(request.databasePath);
  let listed;
  try {
    listed = listDatabaseBackups(request.databasePath, directory);
  } catch {
    return { items: [], directoryReadable: false };
  }
  const items = listed.slice(0, request.limit ?? DESKTOP_MAX_INSPECTED_BACKUPS).map((backup) => ({
    ...inspectFile(join(directory, backup.fileName), integrity),
    kind: backup.kind,
    createdAt: backup.createdAt,
  }));
  return { items, directoryReadable: true };
}

function errnoOf(error: unknown): string | undefined {
  const { code } = (error ?? {}) as { code?: unknown };
  return typeof code === "string" ? code : undefined;
}

function outOfSpace(error: unknown): boolean {
  const { errcode, message } = (error ?? {}) as { errcode?: unknown; message?: unknown };
  const code = errnoOf(error);
  if (code === "ENOSPC" || code === "EDQUOT") return true;
  if (typeof errcode === "number" && (errcode & 0xff) === 13) return true;
  return typeof message === "string" && /database or disk is full|no space left/i.test(message);
}

export type RestoreFailureStatus = Exclude<DesktopRestoreResultMessage["status"], "ok">;

type RestoreFailure =
  | { readonly status: "stopped"; readonly code: DatabaseInitializationErrorCode }
  | { readonly status: Exclude<RestoreFailureStatus, "stopped"> };

type WithoutType<T> = T extends unknown ? Omit<T, "type"> : never;

// Storage stops the restore already has a status for; every other code goes up as it is.
const STOPS_WITH_A_STATUS: Partial<Record<DatabaseInitializationErrorCode, Exclude<RestoreFailureStatus, "stopped">>> =
  {
    DATABASE_SCHEMA_VERSION_TOO_NEW: "newer-schema",
    DATABASE_DISK_FULL: "no-space",
    DATABASE_FILE_MISSING: "missing",
  };

function failureOf(error: unknown): RestoreFailure {
  if (error instanceof DatabaseInitializationError) {
    const status = STOPS_WITH_A_STATUS[error.code];
    return status ? { status } : { status: "stopped", code: error.code };
  }
  if (error instanceof RestoreDatabaseError) {
    switch (error.code) {
      case "RESTORE_TARGET_EXISTS":
        return { status: "target-exists" };
      case "RESTORE_DATABASE_IN_USE":
        return { status: "in-use" };
      case "RESTORE_SCHEMA_TOO_NEW":
        return { status: "newer-schema" };
      case "RESTORE_UPGRADE_NOT_ALLOWED":
        return { status: "upgrade-not-allowed" };
      case "RESTORE_NOT_DATABASE":
        return { status: "not-database" };
      case "RESTORE_SOURCE_CORRUPT":
        return { status: "corrupt" };
      case "RESTORE_VERIFY_FAILED":
        return { status: "verify-failed" };
      case "RESTORE_SOURCE_MISSING":
        return { status: "missing" };
      case "RESTORE_SAME_FILE":
        return { status: "same-file" };
      case "RESTORE_FILES_LOCKED":
        return { status: "locked" };
      case "RESTORE_PREVIEW_CHANGED":
        return { status: "preview-changed" };
    }
  }
  const code = errnoOf(error);
  if (
    code === "EBUSY" ||
    code === "EPERM" ||
    code === "EACCES" ||
    code === "ENOTEMPTY" ||
    code === "NAME_LOCK_NOT_WRITABLE"
  )
    return { status: "locked" };
  if (outOfSpace(error)) return { status: "no-space" };
  return { status: "failed" };
}

/** @internal test-only */
export function classifyRestoreFailure(error: unknown): RestoreFailureStatus {
  return failureOf(error).status;
}

export function restoreFromBackup(request: {
  readonly source: string;
  readonly databasePath: string;
  readonly upgradeAllowedAt: string | null;
  readonly backupDirectory?: string;
  readonly remap?: readonly { readonly from: string; readonly to: string }[];
  /** A new database: refused over anything, and its identity comes back with the result (#666). */
  readonly targetMustBeNew?: boolean;
  readonly expected?: RestoreExpectation;
}): WithoutType<DesktopRestoreResultMessage> {
  let made: DatabaseIdentity | undefined;
  try {
    const result = restoreDatabase({
      source: request.source,
      databasePath: request.databasePath,
      upgradeAllowedAt: request.upgradeAllowedAt,
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
      backup: {
        ...backupOptionsFromEnvironment(request.databasePath),
        ...(request.backupDirectory ? { directory: request.backupDirectory } : {}),
      },
      ...(request.remap && request.remap.length > 0 ? { remap: request.remap } : {}),
      ...(request.expected ? { expected: request.expected } : {}),
      ...(request.targetMustBeNew
        ? {
            targetMustBeNew: true,
            publishing: (file: string, name: string) => {
              made = publishedIdentity(file, name);
            },
          }
        : {}),
    });
    return {
      status: "ok",
      ...(made ? { identity: made } : {}),
      ...(result.safetyBackup ? { safetyBackup: result.safetyBackup } : {}),
      ...(result.previousKeptAs ? { previousKeptAs: result.previousKeptAs } : {}),
      schemaVersion: result.schemaVersion,
      projects: result.projects,
      sessions: result.sessions,
      ...(result.remapped.projects > 0 ? { remappedProjects: result.remapped.projects } : {}),
      ...(result.foreignKeyViolations > 0 ? { foreignKeyViolations: result.foreignKeyViolations } : {}),
    };
  } catch (error) {
    const failure = failureOf(error);
    // The database could not be put back under its own name: where it is now is the one thing the user must hear.
    const keptAs = error instanceof RestoreDatabaseError ? error.previousKeptAs : undefined;
    return {
      ...failure,
      ...(keptAs ? { previousKeptAs: keptAs } : {}),
      detail: `the restore did not replace the database (${failure.status})`,
    };
  }
}

export function compareBackupForApp(
  source: string,
  databasePath: string,
): WithoutType<DesktopBackupCompareResultMessage> {
  try {
    return compareBackup(source, databasePath);
  } catch {
    return { status: "failed" };
  }
}

export function listBackupProjectRoots(source: string): Omit<DesktopBackupRootsResultMessage, "type"> {
  let database: DatabaseSync | undefined;
  try {
    database = openDatabaseConnection(source, { readOnly: true });
    const rows = database
      // A placeholder for a project that was gone has no folder to look for or point elsewhere (#736).
      .prepare(
        `SELECT name, root_path AS path FROM projects WHERE root_path IS NOT NULL AND root_path NOT GLOB ?
         ORDER BY root_path LIMIT ?`,
      )
      .all(`${MISSING_PROJECT_ROOT}*`, DESKTOP_MAX_BACKUP_ROOTS + 1) as Array<{ name: unknown; path: unknown }>;
    const roots = rows
      .filter((row) => typeof row.path === "string" && row.path.length > 0 && row.path.length <= 4096)
      .slice(0, DESKTOP_MAX_BACKUP_ROOTS)
      .map((row) => ({
        path: row.path as string,
        name: typeof row.name === "string" ? sliceWholeCharacters(row.name, 0, 512) : "",
      }));
    return { status: "ok", roots, ...(rows.length > DESKTOP_MAX_BACKUP_ROOTS ? { truncated: true } : {}) };
  } catch {
    return { status: "failed", roots: [] };
  } finally {
    database?.close();
  }
}
