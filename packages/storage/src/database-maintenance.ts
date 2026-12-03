import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseInstant } from "@work-intelligence/core";
import { commandName, nowIso } from "@work-intelligence/shared";
import type { BackupRetentionOptions } from "./backup.js";
import { backupDatabaseBeforeMaintenance } from "./backup.js";
import { DatabaseInitializationError, initializeWorkIntelligenceDatabase } from "./database-initialization.js";
import { SearchRepository } from "./search-repository.js";
import { getAppliedSchemaVersions, unreadableKeyInstants, type UnreadableKeyInstant } from "./schema-migrations.js";
import { isDatabaseBusyError } from "./sqlite-errors.js";

export type DatabaseMaintenanceErrorCode =
  | "DATABASE_MISSING"
  | "DATABASE_IN_USE"
  | "DATABASE_INVALID"
  | "DATABASE_INTEGRITY_FAILED"
  | "DATABASE_BACKUP_FAILED"
  | "DATABASE_MAINTENANCE_FAILED"
  | "KEY_TIME_NOT_UNREADABLE"
  | "KEY_TIME_INVALID";

export class DatabaseMaintenanceError extends Error {
  public constructor(
    public readonly code: DatabaseMaintenanceErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DatabaseMaintenanceError";
  }
}

export interface DatabaseMaintenanceResult {
  backupFileName: string;
  startedAt: string;
  completedAt: string;
  indexedSessions: number;
  indexedKnowledge: number;
  indexedChunks: number;
  indexedPaths: number;
}

/** One value `repairKeyInstants` sets: a row the upgrade named, and the time to store in its place. */
export interface KeyInstantRepair {
  table: string;
  id: string;
  column: string;
  value: string;
}

export interface KeyInstantRepairResult {
  /** The value stored, `parseInstant` of the given time; absent when nothing was set. */
  stored?: string;
  /** The pre-repair backup; absent when nothing was set. */
  backupFileName?: string;
  /** The key times the upgrade would still stop on, after the repair. */
  remaining: UnreadableKeyInstant[];
}

function tableExists(database: DatabaseSync, table: string): boolean {
  return Boolean(database.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function assertDatabaseIntegrity(database: DatabaseSync): void {
  const rows = database.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check?: string }>;
  if (rows.length === 0 || rows.some((row) => row.integrity_check !== "ok")) {
    throw new DatabaseMaintenanceError(
      "DATABASE_INTEGRITY_FAILED",
      "資料庫完整性檢查失敗；已停止維護，請先從備份還原或尋求協助。",
    );
  }
}

function acquireExclusiveLock(database: DatabaseSync): void {
  try {
    database.exec("PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
  } catch (error) {
    // Only lock contention means another process is using the file; anything else (a file that is not a SQLite
    // database, for example) must not send the user off to stop servers that are not running.
    if (isDatabaseBusyError(error)) {
      throw new DatabaseMaintenanceError(
        "DATABASE_IN_USE",
        "資料庫目前無法取得獨佔鎖。請先停止 Work Intelligence server，並關閉會啟動 MCP 的 Agent 對話後重試。",
        { cause: error },
      );
    }
    throw new DatabaseMaintenanceError(
      "DATABASE_INVALID",
      "無法讀取這個檔案；它不是 Work Intelligence 資料庫或已損壞。維護程序沒有變更檔案。",
      { cause: error },
    );
  }
}

function recordFailedRun(database: DatabaseSync, id: string, completedAt: string, code: string): void {
  try {
    database
      .prepare(
        "UPDATE database_maintenance_runs SET completed_at = ?, status = 'failed', failure_code = ? WHERE id = ?",
      )
      .run(completedAt, code, id);
  } catch {
    // Keep the original failure; the persisted `running` row stays visible to doctor.
  }
}

export function maintainDatabase(options: {
  databasePath: string;
  backup?: BackupRetentionOptions;
}): DatabaseMaintenanceResult {
  const { databasePath } = options;
  if (databasePath === ":memory:" || !existsSync(databasePath)) {
    throw new DatabaseMaintenanceError(
      "DATABASE_MISSING",
      `找不到已建立的資料庫；請先執行 ${commandName("start")} 建立資料庫，再執行維護。`,
    );
  }

  let database: DatabaseSync;
  try {
    database = new DatabaseSync(databasePath);
  } catch (error) {
    throw new DatabaseMaintenanceError("DATABASE_INVALID", "無法開啟資料庫；檢查檔案權限後再試。", {
      cause: error,
    });
  }

  try {
    acquireExclusiveLock(database);
    if (!tableExists(database, "projects") || !tableExists(database, "sessions")) {
      throw new DatabaseMaintenanceError(
        "DATABASE_INVALID",
        "指定檔案不是 Work Intelligence 資料庫；維護程序沒有變更檔案。",
      );
    }
    assertDatabaseIntegrity(database);

    initializeWorkIntelligenceDatabase(database, databasePath, options.backup);

    let backupFileName: string;
    try {
      backupFileName = backupDatabaseBeforeMaintenance(database, databasePath, options.backup).created.fileName;
    } catch (error) {
      throw new DatabaseMaintenanceError(
        "DATABASE_BACKUP_FAILED",
        "維護前備份失敗；資料庫沒有進入維護程序。請檢查備份目錄後重試。",
        { cause: error },
      );
    }

    const id = randomUUID();
    const startedAt = nowIso();
    database
      .prepare(
        `INSERT INTO database_maintenance_runs (id, started_at, status, backup_file_name)
         VALUES (?, ?, 'running', ?)`,
      )
      .run(id, startedAt, backupFileName);

    try {
      database.exec("VACUUM;");
      const indexed = new SearchRepository(database).rebuildIndex();
      // After the index rebuild: an earlier ANALYZE would be overwritten.
      database.exec("ANALYZE;");
      assertDatabaseIntegrity(database);
      const completedAt = nowIso();
      database
        .prepare(
          `UPDATE database_maintenance_runs
           SET completed_at = ?, status = 'completed', indexed_sessions = ?, indexed_knowledge = ?,
               indexed_chunks = ?, indexed_paths = ?
           WHERE id = ?`,
        )
        .run(completedAt, indexed.sessions, indexed.knowledge, indexed.chunks, indexed.paths, id);
      return {
        backupFileName,
        startedAt,
        completedAt,
        indexedSessions: indexed.sessions,
        indexedKnowledge: indexed.knowledge,
        indexedChunks: indexed.chunks,
        indexedPaths: indexed.paths,
      };
    } catch (error) {
      const code =
        error instanceof DatabaseMaintenanceError && error.code === "DATABASE_INTEGRITY_FAILED"
          ? error.code
          : "DATABASE_MAINTENANCE_FAILED";
      recordFailedRun(database, id, nowIso(), code);
      if (error instanceof DatabaseMaintenanceError) {
        throw error;
      }
      throw new DatabaseMaintenanceError(
        "DATABASE_MAINTENANCE_FAILED",
        `資料庫維護未完成；維護前備份已保留，請執行 ${commandName("check")} 檢查結果。`,
        { cause: error },
      );
    }
  } catch (error) {
    if (error instanceof DatabaseMaintenanceError) {
      throw error;
    }
    if (error instanceof DatabaseInitializationError) {
      throw error;
    }
    throw new DatabaseMaintenanceError(
      "DATABASE_MAINTENANCE_FAILED",
      `資料庫維護未完成；若已建立維護前備份，請保留該檔案並執行 ${commandName("check")} 檢查結果。`,
      { cause: error },
    );
  } finally {
    database.close();
  }
}

/**
 * Lists, and with `repair` sets, the key times migration 55 stops on (texts no product writer produced). It works on the
 * database as it is, without upgrading it: a database whose upgrade stopped is still at schema 54. Only a named row can
 * be set, only to a time `parseInstant` reads, and a backup is written before the change. On a database that already
 * ran migration 55 there is nothing to repair: its triggers refuse such a value.
 */
export function repairKeyInstants(options: {
  databasePath: string;
  repair?: KeyInstantRepair;
  backup?: BackupRetentionOptions;
}): KeyInstantRepairResult {
  const { databasePath, repair } = options;
  if (databasePath === ":memory:" || !existsSync(databasePath)) {
    throw new DatabaseMaintenanceError("DATABASE_MISSING", "找不到已建立的資料庫。");
  }
  const database = new DatabaseSync(databasePath);
  try {
    acquireExclusiveLock(database);
    if (!tableExists(database, "projects") || !tableExists(database, "sessions")) {
      throw new DatabaseMaintenanceError("DATABASE_INVALID", "指定檔案不是 Work Intelligence 資料庫；沒有變更檔案。");
    }
    if (getAppliedSchemaVersions(database).includes(55)) return { remaining: [] };
    const unreadable = unreadableKeyInstants(database);
    if (!repair) return { remaining: unreadable };
    const named = unreadable.find(
      (row) => row.table === repair.table && row.id === repair.id && row.column === repair.column,
    );
    if (!named) {
      throw new DatabaseMaintenanceError(
        "KEY_TIME_NOT_UNREADABLE",
        `${repair.table} ${repair.id} ${repair.column} 不是升級無法讀取的時間；沒有變更檔案。`,
      );
    }
    const stored = parseInstant(repair.value);
    if (stored === undefined) {
      throw new DatabaseMaintenanceError(
        "KEY_TIME_INVALID",
        `${repair.value} 不是帶 UTC 時差的 ISO 8601 時間（例如 2026-01-31T09:30:00+08:00）；沒有變更檔案。`,
      );
    }
    const backupFileName = backupDatabaseBeforeMaintenance(database, databasePath, options.backup).created.fileName;
    // The table and column are those of the named row (migration 55's frozen list), never the caller's text.
    database.prepare(`UPDATE ${named.table} SET ${named.column} = ? WHERE id = ?`).run(stored, named.id);
    return { stored, backupFileName, remaining: unreadableKeyInstants(database) };
  } finally {
    database.close();
  }
}
