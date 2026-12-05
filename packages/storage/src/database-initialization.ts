import { DatabaseSync } from "node:sqlite";
import { canonicalizeProjectRoot } from "@work-intelligence/project-policy";
import {
  bindsPositionalParameters,
  MIGRATION_LOCK_BUSY_TIMEOUT_MS,
  MINIMUM_NODE_VERSION,
} from "@work-intelligence/shared";
import type { BackupRetentionOptions } from "./backup.js";
import { backupDatabaseBeforeMigration, defaultBackupDirectory } from "./backup.js";
import { DATABASE_SCHEMA } from "./database-schema.js";
import {
  applySchemaMigrations,
  getAppliedSchemaVersions,
  getNextPendingSchemaMigrationVersion,
  LATEST_SCHEMA_VERSION,
  readStoredTimePreflight,
  restoreStoredTimeTriggers,
  storedTimesPending,
  type SchemaMigrationContext,
} from "./schema-migrations.js";
import {
  assertUtf8,
  type StoredTimePreflight,
  StoredTimesNeedReadingError,
  UnsupportedTextEncodingError,
} from "./stored-times.js";
import type { DatabaseUnavailableReason } from "./sqlite-errors.js";
import { databaseUnavailableMessage, databaseUnavailableReason } from "./sqlite-errors.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";
import { backupSpaceShortfall, type FreeBytes, journalBytesAtFailure } from "./upgrade-space.js";

export type DatabaseInitializationErrorCode =
  | "DATABASE_SCHEMA_VERSION_TOO_NEW"
  | "DATABASE_SCHEMA_VERSION_INVALID"
  | "DATABASE_SCHEMA_VERSION_MISMATCH"
  | "DATABASE_MIGRATION_BACKUP_FAILED"
  | "DATABASE_MIGRATION_FAILED"
  | "DATABASE_UNREADABLE_TIMES"
  | "DATABASE_TEXT_ENCODING_UNSUPPORTED"
  | "DATABASE_BUSY"
  | "DATABASE_READ_ONLY"
  | "DATABASE_DISK_FULL"
  | "DATABASE_UPGRADE_REVOKED"
  | "DATABASE_FILE_MISSING"
  | "NODE_SQLITE_UNSUPPORTED";

export class DatabaseInitializationError extends Error {
  public constructor(
    public readonly code: DatabaseInitializationErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DatabaseInitializationError";
  }
}

const UNAVAILABLE_CODES: Record<DatabaseUnavailableReason, DatabaseInitializationErrorCode> = {
  busy: "DATABASE_BUSY",
  read_only: "DATABASE_READ_ONLY",
  disk_full: "DATABASE_DISK_FULL",
};
const SCHEMA_CREATED_OBJECTS = [...DATABASE_SCHEMA.matchAll(/CREATE (?:TABLE|INDEX) IF NOT EXISTS (\w+)/g)].map(
  (match) => match[1]!,
);
const SCHEMA_DROPPED_OBJECTS = [...DATABASE_SCHEMA.matchAll(/DROP (?:TABLE|INDEX) IF EXISTS (\w+)/g)].map(
  (match) => match[1]!,
);

const DEFAULT_CACHE_SIZE_KIB = 16_000;
const DEFAULT_BUSY_TIMEOUT_MS = 5000;
const BACKUP_CONNECTION_BUSY_TIMEOUT_MS = 5000;

/**
 * Checks that `node:sqlite` can bind `?NNN` parameters by position (the capability that 24.7.0 added); it is not a
 * Node.js version check. The version minimum lives in `engines.node`, checked by bootstrap and the standalone launcher.
 * Every connection the store configures below passes through here, and the stored-time repair calls it directly, so an
 * older `node:sqlite` fails the open with a clear message instead of `column index out of range` later; the MCP server
 * reports it on each tool call rather than exiting. Code that opens `node:sqlite` itself (redaction, restore, preflight,
 * inspection, copy, backup) does not pass through here and must not use `?NNN`.
 * The probe runs on its own in-memory connection (about 20 µs): preparing it on the file's connection reads the schema,
 * so a locked or damaged file would be misreported as an old Node.js.
 */
export function assertNodeSqliteSupported(): void {
  const probe = new DatabaseSync(":memory:");
  let bound: boolean;
  try {
    bound = bindsPositionalParameters(probe);
  } finally {
    probe.close();
  }
  if (bound) return;
  throw new DatabaseInitializationError(
    "NODE_SQLITE_UNSUPPORTED",
    `Node.js ${process.versions.node} 的 node:sqlite 無法依位置綁定 ?NNN 參數；Work Intelligence 需要 Node.js ${MINIMUM_NODE_VERSION} 以上，請升級後再啟動。`,
  );
}

/** The page cache is malloc memory that stays resident after close, so a read-once connection passes a smaller one. */
export function configureWorkIntelligenceDatabaseConnection(
  db: DatabaseSync,
  cacheSizeKib = DEFAULT_CACHE_SIZE_KIB,
): void {
  assertNodeSqliteSupported();
  db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA cache_size = -${Math.trunc(cacheSizeKib)};`);
}

export function assertDatabaseSchemaVersion(db: DatabaseSync, expectedSchemaVersion: number): void {
  const appliedVersions = getAppliedSchemaVersions(db);
  const actualSchemaVersion = Math.max(0, ...appliedVersions);
  if (actualSchemaVersion !== expectedSchemaVersion) {
    throw new DatabaseInitializationError(
      "DATABASE_SCHEMA_VERSION_MISMATCH",
      `資料庫 schema 版本 ${actualSchemaVersion} 與背景工作要求的版本 ${expectedSchemaVersion} 不符；背景工作未修改資料庫。`,
    );
  }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function hasUserTables(db: DatabaseSync): boolean {
  const row = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1")
    .get() as { found?: number } | undefined;
  return Boolean(row?.found);
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>).flatMap((column) =>
      column.name ? [column.name] : [],
    ),
  );
}

function hasPendingLegacyMigration(db: DatabaseSync): boolean {
  if (tableExists(db, "sessions")) {
    const columns = tableColumns(db, "sessions");
    if (
      ["execution_status", "changed_files_provenance_json", "changed_file_changes_json", "work_summary_json"].some(
        (column) => !columns.has(column),
      ) ||
      columns.has("commit_required")
    ) {
      return true;
    }
  }

  if (tableExists(db, "report_summaries")) {
    const columns = tableColumns(db, "report_summaries");
    if (["themes_json", "verification_json", "comparison_json"].some((column) => !columns.has(column))) {
      return true;
    }
  }

  const metadataBackfillTable = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'metadata_backfill_requests'")
    .get() as { sql?: string | null } | undefined;
  return Boolean(metadataBackfillTable?.sql && !metadataBackfillTable.sql.includes("'cancelled'"));
}

function migrateLegacySchema(db: DatabaseSync): void {
  const columns = tableColumns(db, "sessions");
  if (!columns.has("execution_status")) {
    db.exec("ALTER TABLE sessions ADD COLUMN execution_status TEXT NOT NULL DEFAULT 'completed'");
  }
  if (!columns.has("changed_files_provenance_json")) {
    db.exec("ALTER TABLE sessions ADD COLUMN changed_files_provenance_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!columns.has("changed_file_changes_json")) {
    db.exec("ALTER TABLE sessions ADD COLUMN changed_file_changes_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!columns.has("work_summary_json")) {
    db.exec("ALTER TABLE sessions ADD COLUMN work_summary_json TEXT NOT NULL DEFAULT '{}'");
  }
  if (columns.has("commit_required")) {
    db.exec("ALTER TABLE sessions DROP COLUMN commit_required");
  }

  const reportSummaryColumns = tableColumns(db, "report_summaries");
  if (!reportSummaryColumns.has("themes_json")) {
    db.exec("ALTER TABLE report_summaries ADD COLUMN themes_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!reportSummaryColumns.has("verification_json")) {
    db.exec("ALTER TABLE report_summaries ADD COLUMN verification_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!reportSummaryColumns.has("comparison_json")) {
    db.exec("ALTER TABLE report_summaries ADD COLUMN comparison_json TEXT NOT NULL DEFAULT '[]'");
  }

  const metadataBackfillTable = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'metadata_backfill_requests'")
    .get() as { sql?: string | null } | undefined;
  if (metadataBackfillTable?.sql && !metadataBackfillTable.sql.includes("'cancelled'")) {
    db.exec(`
      DROP INDEX IF EXISTS idx_metadata_backfill_requests_status;
      DROP INDEX IF EXISTS idx_metadata_backfill_requests_scope;
      ALTER TABLE metadata_backfill_requests RENAME TO metadata_backfill_requests_legacy;
      CREATE TABLE metadata_backfill_requests (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        scope_type TEXT NOT NULL CHECK (scope_type IN ('all', 'project')),
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
        requested_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        failure_reason TEXT,
        source_session_ids_json TEXT NOT NULL DEFAULT '[]'
      );
      INSERT INTO metadata_backfill_requests (
        id, idempotency_key, scope_type, project_id, status, requested_at,
        started_at, completed_at, failure_reason, source_session_ids_json
      )
      SELECT id, idempotency_key, scope_type, project_id, status, requested_at,
        started_at, completed_at, failure_reason, source_session_ids_json
      FROM metadata_backfill_requests_legacy;
      DROP TABLE metadata_backfill_requests_legacy;
      CREATE INDEX idx_metadata_backfill_requests_status ON metadata_backfill_requests(status, requested_at DESC);
      CREATE INDEX idx_metadata_backfill_requests_scope ON metadata_backfill_requests(project_id, status, requested_at DESC);
    `);
  }
}

/*
 * Only case and a trailing separator are repaired: a root from another platform (a restored backup) belongs to the
 * location service, and merging two projects is not a safe automatic repair.
 */
function nonCanonicalProjectRoots(db: DatabaseSync): Array<{ id: string; rootPath: string }> {
  if (!tableExists(db, "projects")) {
    return [];
  }
  const rows = db.prepare("SELECT id, root_path AS rootPath FROM projects").all() as Array<{
    id: string;
    rootPath: string;
  }>;
  const taken = new Set(rows.map((row) => row.rootPath));
  const repairs: Array<{ id: string; rootPath: string }> = [];
  for (const row of rows) {
    const rootPath = canonicalizeProjectRoot(row.rootPath);
    const spelledAlike = [row.rootPath, row.rootPath.replace(/[\\/]$/, "")].some(
      (candidate) => candidate.toLowerCase() === rootPath.toLowerCase(),
    );
    if (rootPath !== row.rootPath && spelledAlike && !taken.has(rootPath)) {
      taken.add(rootPath);
      repairs.push({ id: row.id, rootPath });
    }
  }
  return repairs;
}

function canonicalizeProjectRoots(db: DatabaseSync): void {
  const update = db.prepare("UPDATE projects SET root_path = ? WHERE id = ?");
  for (const repair of nonCanonicalProjectRoots(db)) {
    update.run(repair.rootPath, repair.id);
  }
}

function schemaObjectsCurrent(db: DatabaseSync): boolean {
  const names = new Set(
    (
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')").all() as Array<{ name: string }>
    ).map((row) => row.name),
  );
  return (
    SCHEMA_CREATED_OBJECTS.every((name) => names.has(name)) && !SCHEMA_DROPPED_OBJECTS.some((name) => names.has(name))
  );
}

function usesWriteAheadLog(db: DatabaseSync): boolean {
  const row = db.prepare("PRAGMA journal_mode").get() as { journal_mode?: string } | undefined;
  return row?.journal_mode?.toLowerCase() === "wal";
}

/**
 * Switches to WAL once the upgrade is written. A connection joins the WAL index only at its next read, and until then
 * another process cannot see it holding the database (a restore's in-use check would pass), so it reads once here.
 */
function useWriteAheadLog(db: DatabaseSync): void {
  if (usesWriteAheadLog(db)) return;
  db.exec("PRAGMA journal_mode = WAL;");
  db.prepare("SELECT count(*) FROM sqlite_master").get();
}

function unavailableError(error: unknown): DatabaseInitializationError | undefined {
  const reason = databaseUnavailableReason(error);
  return reason
    ? new DatabaseInitializationError(UNAVAILABLE_CODES[reason], databaseUnavailableMessage(reason), { cause: error })
    : undefined;
}

/*
 * Rewriting the header's unchanged user_version once makes a read-only database answer with its own code from inside
 * the migration transaction, before any backup is written (BEGIN IMMEDIATE alone can succeed on a read-only file).
 */
function assertWritable(db: DatabaseSync): void {
  const { user_version: userVersion } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  db.exec(`PRAGMA user_version = ${Number(userVersion)}`);
}

function assertSchemaVersionSupported(db: DatabaseSync): void {
  if (!tableExists(db, "schema_migrations")) {
    return;
  }
  const versions = getAppliedSchemaVersions(db);
  if (versions.some((version) => !Number.isSafeInteger(version) || version < 1)) {
    throw new DatabaseInitializationError(
      "DATABASE_SCHEMA_VERSION_INVALID",
      "資料庫的 schema 版本資訊無效；Work Intelligence 尚未修改資料庫。請更新 Work Intelligence 或從備份還原。",
    );
  }
  const databaseVersion = Math.max(0, ...versions);
  if (databaseVersion > LATEST_SCHEMA_VERSION) {
    throw new DatabaseInitializationError(
      "DATABASE_SCHEMA_VERSION_TOO_NEW",
      `資料庫 schema 版本 ${databaseVersion} 比此程式支援的版本 ${LATEST_SCHEMA_VERSION} 新。請更新 Work Intelligence 後再開啟資料庫。`,
    );
  }
}

interface MigrationState {
  isFreshDatabase: boolean;
  nextMigrationVersion: number | undefined;
  /** The stored times must be read before anything is written (migration 57 to run, or its triggers not current). */
  storedTimesPending: boolean;
  migrationPending: boolean;
}

function readMigrationState(db: DatabaseSync): MigrationState {
  const isFreshDatabase = !hasUserTables(db);
  const nextMigrationVersion = getNextPendingSchemaMigrationVersion(db);
  const legacyMigrationPending = hasPendingLegacyMigration(db) || nonCanonicalProjectRoots(db).length > 0;
  const storedTimes = !isFreshDatabase && storedTimesPending(db);
  return {
    isFreshDatabase,
    nextMigrationVersion,
    storedTimesPending: storedTimes,
    migrationPending: nextMigrationVersion !== undefined || legacyMigrationPending || storedTimes,
  };
}

function schemaCurrent(db: DatabaseSync, state: MigrationState): boolean {
  return !state.isFreshDatabase && !state.migrationPending && schemaObjectsCurrent(db);
}

function isCurrent(db: DatabaseSync, state: MigrationState): boolean {
  return schemaCurrent(db, state) && usesWriteAheadLog(db);
}

function readBusyTimeout(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA busy_timeout").get() as { timeout?: number } | undefined;
  return Number(row?.timeout ?? DEFAULT_BUSY_TIMEOUT_MS);
}

function backupFailed(error: unknown): DatabaseInitializationError {
  if (databaseUnavailableReason(error) === "disk_full") {
    return new DatabaseInitializationError(
      "DATABASE_DISK_FULL",
      "磁碟空間不足，寫不下更新前的備份；Work Intelligence 尚未修改資料庫。請釋放備份資料夾所在磁碟的空間後再試。",
      { cause: error },
    );
  }
  return new DatabaseInitializationError(
    "DATABASE_MIGRATION_BACKUP_FAILED",
    "migration 前自動備份失敗；為保護資料，Work Intelligence 已停止開啟這個資料庫。請檢查備份目錄後再試。",
    { cause: error },
  );
}

/*
 * VACUUM INTO cannot run inside the connection's own transaction, but a separate read-only connection reads the
 * content from before it, in both rollback-journal and WAL mode. The caller already holds the write lock, so no other
 * process can write a second backup of the same state.
 */
function backupInsideMigrationLock(
  databasePath: string,
  schemaVersion: number,
  backupOptions: BackupRetentionOptions,
): void {
  try {
    const snapshotSource = new DatabaseSync(databasePath, { readOnly: true });
    try {
      snapshotSource.exec(`PRAGMA busy_timeout = ${BACKUP_CONNECTION_BUSY_TIMEOUT_MS}`);
      backupDatabaseBeforeMigration(snapshotSource, databasePath, schemaVersion, backupOptions);
    } finally {
      snapshotSource.close();
    }
  } catch (error) {
    throw backupFailed(error);
  }
}

/*
 * A connection in exclusive locking mode (database maintenance) keeps the file locked against every other connection
 * and process, so a second connection could not read it and none can write a competing backup: it backs up through
 * its own connection before the transaction instead.
 */
function usesExclusiveLocking(db: DatabaseSync): boolean {
  const row = db.prepare("PRAGMA locking_mode").get() as { locking_mode?: string } | undefined;
  return row?.locking_mode?.toLowerCase() === "exclusive";
}

function backupBeforeExclusiveMigration(
  db: DatabaseSync,
  databasePath: string,
  schemaVersion: number,
  backupOptions: BackupRetentionOptions,
): void {
  try {
    backupDatabaseBeforeMigration(db, databasePath, schemaVersion, backupOptions);
  } catch (error) {
    throw backupFailed(error);
  }
}

/**
 * The stored times are checked on the file as found, before any backup and any change, once per entry: `read` is the
 * preflight the caller already read under the same exclusive lock (the repair), else it is read here.
 */
function stopOnStoredTimes(
  db: DatabaseSync,
  state: MigrationState,
  context: SchemaMigrationContext,
  read?: StoredTimePreflight,
): void {
  if (!state.storedTimesPending) return;
  const findings = (read ?? readStoredTimePreflight(db)).findings(context.instantReadings);
  if (findings.length > 0) throw new StoredTimesNeedReadingError(findings);
}

function migrateInsideLock(
  db: DatabaseSync,
  databasePath: string,
  backupOptions: BackupRetentionOptions,
  /** The exclusive lock was held from before the transaction, and the preflight and backup ran there. */
  preparedUnderExclusiveLock: boolean,
  context: SchemaMigrationContext,
  upgradeFence?: () => boolean,
): void {
  assertSchemaVersionSupported(db);
  const state = readMigrationState(db);
  if (schemaCurrent(db, state)) {
    return;
  }
  // Under the write lock and before anything is written: a run start-up recovery revoked rolls back here (M-1).
  if (upgradeFence && !upgradeFence()) {
    throw new DatabaseInitializationError(
      "DATABASE_UPGRADE_REVOKED",
      "這次資料庫更新已由 App 的啟動復原撤回；Work Intelligence 沒有修改資料庫。",
    );
  }
  assertWritable(db);
  if (!preparedUnderExclusiveLock) stopOnStoredTimes(db, state, context);
  if (!preparedUnderExclusiveLock && !state.isFreshDatabase && state.migrationPending && databasePath !== ":memory:") {
    backupInsideMigrationLock(databasePath, state.nextMigrationVersion ?? LATEST_SCHEMA_VERSION, backupOptions);
  }
  db.exec(DATABASE_SCHEMA);
  migrateLegacySchema(db);
  applySchemaMigrations(db, context);
  restoreStoredTimeTriggers(db, context);
  canonicalizeProjectRoots(db);
}

function knownInitializationError(error: unknown): DatabaseInitializationError | undefined {
  if (error instanceof DatabaseInitializationError) return error;
  if (error instanceof StoredTimesNeedReadingError)
    return new DatabaseInitializationError("DATABASE_UNREADABLE_TIMES", error.message, { cause: error });
  if (error instanceof UnsupportedTextEncodingError)
    return new DatabaseInitializationError("DATABASE_TEXT_ENCODING_UNSUPPORTED", error.message, { cause: error });
  return unavailableError(error);
}

/** How an upgrade runs: how long it waits for the write lock, and the owner's readings of stored texts. */
export interface DatabaseInitializationOptions extends SchemaMigrationContext {
  lockTimeoutMs?: number;
  /**
   * The stored-time preflight the caller read on this connection under its exclusive lock (the repair), so the entry
   * reads the file once. Refused on a connection without that lock: the file could have changed since.
   */
  storedTimePreflight?: StoredTimePreflight;
  /** Free bytes of a folder's volume (tests stand in for the disk). */
  freeBytes?: FreeBytes;
  /**
   * Asked under the write lock before a migration changes anything; false rolls the transaction back with
   * `DATABASE_UPGRADE_REVOKED` (the desktop child's upgrade fence, `upgradeRunAllowed`).
   */
  upgradeFence?: () => boolean;
}

function gibibytes(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(2);
}

/** Refused before the lock and the backup when the backup copy itself cannot fit: that much is certainly written. */
function assertBackupSpace(
  db: DatabaseSync,
  databasePath: string,
  backupOptions: BackupRetentionOptions,
  freeBytes?: FreeBytes,
): void {
  const shortfall = backupSpaceShortfall(
    db,
    backupOptions.directory ?? defaultBackupDirectory(databasePath),
    freeBytes,
  );
  if (!shortfall) return;
  throw new DatabaseInitializationError(
    "DATABASE_DISK_FULL",
    `磁碟空間不足，無法安全更新資料庫：更新前的備份需要約 ${gibibytes(shortfall.neededBytes)} GiB 可用空間，備份資料夾所在磁碟只有 ${gibibytes(shortfall.freeBytes)} GiB。Work Intelligence 尚未修改資料庫；請釋放空間後再試。`,
  );
}

/**
 * A disk that filled during the upgrade's transaction: SQLite rolled the whole upgrade back, so the file is as it was.
 * The message says how far the update had got (its journal's size when the write failed); how much more it needed is
 * not known, so it says no more than that.
 */
function upgradeDiskFull(databasePath: string, error: unknown): DatabaseInitializationError {
  const written = databasePath === ":memory:" ? undefined : journalBytesAtFailure(databasePath);
  const reached =
    written === undefined
      ? "更新需要的可用空間比目前可用的多"
      : `更新過程的暫存寫到約 ${gibibytes(written)} GiB 時磁碟已滿，完成更新需要比這更多的可用空間`;
  return new DatabaseInitializationError(
    "DATABASE_DISK_FULL",
    `磁碟空間不足，資料庫更新沒有完成：${reached}。更新已整個取消，資料庫仍是更新前的版本，沒有任何變更；請釋放資料庫所在磁碟的空間後再試。`,
    { cause: error },
  );
}

/*
 * A current database is only read: opening it needs no write lock, so another process's write cannot block it.
 * Otherwise one write transaction re-reads the state, writes the pre-migration backup and migrates, so a process that
 * lost the race finds the database current once it has the lock and writes no second backup. Nothing is written to the
 * file before the stored-time preflight has passed: the switch to WAL, which rewrites a rollback-journal file's header,
 * comes after the upgrade commits.
 */
export function initializeWorkIntelligenceDatabase(
  db: DatabaseSync,
  databasePath: string,
  backupOptions: BackupRetentionOptions = {},
  options: DatabaseInitializationOptions = {},
): void {
  const {
    lockTimeoutMs = MIGRATION_LOCK_BUSY_TIMEOUT_MS,
    storedTimePreflight,
    freeBytes,
    upgradeFence,
    ...context
  } = options;
  configureWorkIntelligenceDatabaseConnection(db);
  let waitsForMigrationLock: boolean;
  let pendingBackupVersion: number;
  let exclusiveLocking: boolean;
  let state: MigrationState;
  try {
    assertUtf8(db);
    assertSchemaVersionSupported(db);
    state = readMigrationState(db);
    if (isCurrent(db, state)) {
      return;
    }
    waitsForMigrationLock = !state.isFreshDatabase && state.migrationPending && databasePath !== ":memory:";
    pendingBackupVersion = state.nextMigrationVersion ?? LATEST_SCHEMA_VERSION;
    exclusiveLocking = waitsForMigrationLock && usesExclusiveLocking(db);
    if (waitsForMigrationLock) assertBackupSpace(db, databasePath, backupOptions, freeBytes);
  } catch (error) {
    throw knownInitializationError(error) ?? error;
  }
  if (storedTimePreflight && !exclusiveLocking) {
    throw new Error("A stored-time preflight can be reused only on the connection that holds the exclusive lock.");
  }

  let previousBusyTimeout: number | undefined;
  const restoreBusyTimeout = (): void => {
    if (previousBusyTimeout !== undefined) {
      db.exec(`PRAGMA busy_timeout = ${previousBusyTimeout}`);
      previousBusyTimeout = undefined;
    }
  };
  try {
    if (waitsForMigrationLock) {
      previousBusyTimeout = readBusyTimeout(db);
      db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(lockTimeoutMs))}`);
    }
    if (exclusiveLocking) {
      // The exclusive lock is held already, so the file cannot change between this check and the backup.
      stopOnStoredTimes(db, state, context, storedTimePreflight);
      backupBeforeExclusiveMigration(db, databasePath, pendingBackupVersion, backupOptions);
    }
    runImmediateTransaction(db, () => {
      restoreBusyTimeout();
      migrateInsideLock(db, databasePath, backupOptions, exclusiveLocking, context, upgradeFence);
    });
    useWriteAheadLog(db);
  } catch (error) {
    if (!(error instanceof DatabaseInitializationError) && databaseUnavailableReason(error) === "disk_full") {
      throw upgradeDiskFull(databasePath, error);
    }
    throw (
      knownInitializationError(error) ??
      new DatabaseInitializationError(
        "DATABASE_MIGRATION_FAILED",
        "Work Intelligence 無法安全完成資料庫升級；migration 前備份已保留（如果已成功建立）。請從備份還原或更新 Work Intelligence。",
        { cause: error },
      )
    );
  } finally {
    restoreBusyTimeout();
  }
}
