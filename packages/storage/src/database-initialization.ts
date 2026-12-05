import { DatabaseSync } from "node:sqlite";
import { canonicalizeProjectRoot } from "@work-intelligence/project-policy";
import { MIGRATION_LOCK_BUSY_TIMEOUT_MS } from "@work-intelligence/shared";
import type { BackupRetentionOptions } from "./backup.js";
import { backupDatabaseBeforeMigration, defaultBackupDirectory, type PendingMigrationBackup } from "./backup.js";
import {
  DATABASE_SCHEMA,
  NAMED_READ_INDEXES,
  indexDefinition,
  namedIndexForm,
  type NamedReadIndex,
} from "./database-schema.js";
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
import {
  configureWorkIntelligenceDatabaseConnection,
  DatabaseInitializationError,
  type DatabaseInitializationErrorCode,
} from "./database-connection.js";
import { STORED_TIME_HASHES } from "./stored-time-hashes.js";
import { journalBytesOnDisk, planUpgradeSpace, UPGRADE_HEADROOM_BYTES, type UpgradeDisk } from "./upgrade-space.js";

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

const DEFAULT_BUSY_TIMEOUT_MS = 5000;
const BACKUP_CONNECTION_BUSY_TIMEOUT_MS = 5000;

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

const NAMED_INDEX_NAMES = Object.keys(NAMED_READ_INDEXES) as NamedReadIndex[];
const quotedNames = (names: readonly string[]): string => names.map((name) => `'${name}'`).join(", ");
/**
 * Every table and index by name. Only the named read indexes carry a form: a created one its definition, a primary-key
 * one `origin pk` from `pragma_index_list` (SQLite stores no definition for it).
 */
const SCHEMA_OBJECTS_SQL = `SELECT m.name, CASE
    WHEN m.name IN (${quotedNames(NAMED_INDEX_NAMES.filter((name) => "sql" in NAMED_READ_INDEXES[name]))}) THEN m.sql
    WHEN m.name IN (${quotedNames(NAMED_INDEX_NAMES.filter((name) => "origin" in NAMED_READ_INDEXES[name]))})
      THEN 'origin ' || (SELECT l.origin FROM pragma_index_list(m.tbl_name) l WHERE l.name = m.name)
  END AS sql FROM sqlite_master m WHERE m.type IN ('table', 'index')`;

function schemaObjects(db: DatabaseSync): Map<string, string | null> {
  return new Map(
    (db.prepare(SCHEMA_OBJECTS_SQL).all() as Array<{ name: string; sql: string | null }>).map((row) => [
      row.name,
      row.sql,
    ]),
  );
}

function schemaObjectsCurrent(db: DatabaseSync): boolean {
  const objects = schemaObjects(db);
  return (
    SCHEMA_CREATED_OBJECTS.every((name) => objects.has(name)) &&
    !SCHEMA_DROPPED_OBJECTS.some((name) => objects.has(name)) &&
    namedReadIndexesToRestore(objects).length === 0
  );
}

function namedReadIndexesToRestore(objects: ReadonlyMap<string, string | null>): NamedReadIndex[] {
  return NAMED_INDEX_NAMES.filter((name) => indexDefinition(objects.get(name) ?? "") !== namedIndexForm(name));
}

/**
 * Puts back, after the migrations, each created index a read names that is missing or in another form
 * (`NAMED_READ_INDEXES`). A primary-key index cannot be made again without rebuilding its table, so its absence fails
 * the upgrade instead of letting every read that names it fail.
 */
function restoreNamedReadIndexes(db: DatabaseSync): void {
  for (const name of namedReadIndexesToRestore(schemaObjects(db))) {
    const entry: { table: string; sql: string } | { table: string; origin: "pk" } = NAMED_READ_INDEXES[name];
    if (!("sql" in entry)) throw new Error(`The ${entry.table} table has no primary-key index named ${name}.`);
    db.exec(`DROP INDEX IF EXISTS ${name}; ${entry.sql}`);
  }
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
): PendingMigrationBackup {
  try {
    const snapshotSource = new DatabaseSync(databasePath, { readOnly: true });
    try {
      snapshotSource.exec(`PRAGMA busy_timeout = ${BACKUP_CONNECTION_BUSY_TIMEOUT_MS}`);
      return backupDatabaseBeforeMigration(snapshotSource, databasePath, schemaVersion, backupOptions);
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
): PendingMigrationBackup {
  try {
    return backupDatabaseBeforeMigration(db, databasePath, schemaVersion, backupOptions);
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

/**
 * The desktop child's answer from the App's journal, under the write lock (M-1): the run is recorded and not revoked;
 * revoked, or replaced by a later run; or the journal could not be read to say (S-c).
 */
export type UpgradeFenceVerdict = "allowed" | "revoked" | "unconfirmed";

function assertUpgradeAllowed(upgradeFence: (() => UpgradeFenceVerdict) | undefined): void {
  const verdict = upgradeFence?.() ?? "allowed";
  if (verdict === "revoked") {
    throw new DatabaseInitializationError(
      "DATABASE_UPGRADE_REVOKED",
      "這次資料庫更新已由 App 的啟動復原撤回；Work Intelligence 沒有修改資料庫。",
    );
  }
  if (verdict === "unconfirmed") {
    throw new DatabaseInitializationError(
      "DATABASE_UPGRADE_UNCONFIRMED",
      "讀不到 App 的操作紀錄，無法確認這次資料庫更新仍然有效；Work Intelligence 沒有修改資料庫。請再試一次更新。",
    );
  }
}

function migrateInsideLock(
  db: DatabaseSync,
  databasePath: string,
  backupOptions: BackupRetentionOptions,
  /** The exclusive lock was held from before the transaction, and the preflight and backup ran there. */
  preparedUnderExclusiveLock: boolean,
  context: SchemaMigrationContext,
  upgradeFence: (() => UpgradeFenceVerdict) | undefined,
  onBackup: (backup: PendingMigrationBackup) => void,
): void {
  assertSchemaVersionSupported(db);
  const state = readMigrationState(db);
  if (schemaCurrent(db, state)) {
    return;
  }
  // Under the write lock and before anything is written: a run start-up recovery revoked rolls back here (M-1).
  assertUpgradeAllowed(upgradeFence);
  assertWritable(db);
  if (!preparedUnderExclusiveLock) stopOnStoredTimes(db, state, context);
  if (!preparedUnderExclusiveLock && !state.isFreshDatabase && state.migrationPending && databasePath !== ":memory:") {
    onBackup(
      backupInsideMigrationLock(databasePath, state.nextMigrationVersion ?? LATEST_SCHEMA_VERSION, backupOptions),
    );
  }
  db.exec(DATABASE_SCHEMA);
  migrateLegacySchema(db);
  applySchemaMigrations(db, context);
  restoreStoredTimeTriggers(db, context);
  restoreNamedReadIndexes(db);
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

/**
 * How an upgrade runs: how long it waits for the write lock, and the owner's readings of stored texts. The stored hashes
 * over time text are always carried (`STORED_TIME_HASHES`): no entry chooses to leave them out (B32 round 4, MF-B).
 */
export interface DatabaseInitializationOptions extends Omit<SchemaMigrationContext, "timeHashes"> {
  lockTimeoutMs?: number;
  /**
   * The stored-time preflight the caller read on this connection under its exclusive lock (the repair), so the entry
   * reads the file once. Refused on a connection without that lock: the file could have changed since.
   */
  storedTimePreflight?: StoredTimePreflight;
  /** The disk's free space and volumes (tests stand in for it). */
  disk?: UpgradeDisk;
  /**
   * Asked under the write lock before a migration changes anything; anything but "allowed" rolls the transaction back
   * (the desktop child's upgrade fence, `upgradeRunVerdict`).
   */
  upgradeFence?: () => UpgradeFenceVerdict;
}

function gibibytes(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(2);
}

/**
 * Empties the WAL when no reader still needs it, without waiting: its committed frames go into the file first, and the
 * frames an interrupted or rolled-back transaction left are dropped. True when nothing is left beside the file.
 */
function reclaimJournal(db: DatabaseSync, databasePath: string): boolean {
  if (databasePath === ":memory:" || !usesWriteAheadLog(db)) return journalBytesOnDisk(databasePath) === 0;
  const busyTimeout = readBusyTimeout(db);
  db.exec("PRAGMA busy_timeout = 0");
  try {
    db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  } catch {
    // A reader or writer holds it: the next upgrade attempt tries again.
  } finally {
    db.exec(`PRAGMA busy_timeout = ${busyTimeout}`);
  }
  return journalBytesOnDisk(databasePath) === 0;
}

function leftoverJournalNote(databasePath: string): string {
  const leftover = journalBytesOnDisk(databasePath);
  return leftover === 0
    ? ""
    : `另外，資料庫旁的暫存檔（-wal）目前占用約 ${gibibytes(leftover)} GiB：還有其他程式（例如 Agent 的 MCP）開著這個資料庫，SQLite 要等它們讀完才能清空；它們關閉後，下次更新前 Work Intelligence 會自動回收。`;
}

/** Refused before the lock, the backup and any write when what the upgrade writes cannot fit. */
function upgradeSpaceOrRefuse(
  db: DatabaseSync,
  databasePath: string,
  backupOptions: BackupRetentionOptions,
  disk: UpgradeDisk | undefined,
): number | undefined {
  const plan = planUpgradeSpace(
    db,
    databasePath,
    backupOptions.directory ?? defaultBackupDirectory(databasePath),
    disk,
  );
  if (plan.fits) return plan.maxPageCount;
  const { neededBytes, freeBytes, backupBytes, databaseVolume } = plan.shortfall;
  const parts = databaseVolume
    ? `更新需要在資料庫所在磁碟暫時使用約 ${gibibytes(neededBytes)} GiB（${
        backupBytes > 0 ? `更新前的備份約 ${gibibytes(backupBytes)} GiB，會保留下來；` : ""
      }更新過程的暫存最多約 ${gibibytes(neededBytes - backupBytes - UPGRADE_HEADROOM_BYTES)} GiB，完成或取消後歸還；另外留 ${gibibytes(UPGRADE_HEADROOM_BYTES)} GiB 給系統），這個磁碟只有 ${gibibytes(freeBytes)} GiB 可用`
    : `更新前的備份需要在備份資料夾所在磁碟使用約 ${gibibytes(neededBytes)} GiB（含留給系統的 ${gibibytes(UPGRADE_HEADROOM_BYTES)} GiB），這個磁碟只有 ${gibibytes(freeBytes)} GiB 可用`;
  throw new DatabaseInitializationError(
    "DATABASE_DISK_FULL",
    `磁碟空間不足，無法安全更新資料庫：${parts}。請在${databaseVolume ? "資料庫" : "備份資料夾"}所在磁碟再釋放約 ${gibibytes(neededBytes - freeBytes)} GiB 後再試。Work Intelligence 尚未修改資料庫，也沒有寫入任何檔案。${leftoverJournalNote(databasePath)}`,
  );
}

/**
 * A disk that filled during the upgrade's transaction, or a migration that needed more pages than the room allowed
 * (`max_page_count`): SQLite rolled the whole upgrade back, so the file is as it was. What the attempt took is given
 * back first: its backup copies the unchanged file and is removed, and the WAL is emptied unless a reader still needs it.
 */
function upgradeDiskFull(
  db: DatabaseSync,
  databasePath: string,
  backup: PendingMigrationBackup | undefined,
  error: unknown,
): DatabaseInitializationError {
  const written = databasePath === ":memory:" ? 0 : journalBytesOnDisk(databasePath);
  backup?.discard();
  const emptied = databasePath === ":memory:" || reclaimJournal(db, databasePath);
  const returned = [
    ...(backup ? [`刪除了這次寫出的更新前備份（約 ${gibibytes(backup.bytes)} GiB，內容與現在的資料庫相同）`] : []),
    ...(written > 0 && emptied ? [`清空了更新過程的暫存（約 ${gibibytes(written)} GiB）`] : []),
  ];
  const kept =
    written > 0 && !emptied
      ? `更新過程的暫存（約 ${gibibytes(written)} GiB，資料庫旁的 -wal 檔）還沒有歸還：還有其他程式（例如 Agent 的 MCP）正在讀這個資料庫，SQLite 要等它讀完才能清空；它關閉後，下次更新前 Work Intelligence 會自動回收。`
      : "";
  return new DatabaseInitializationError(
    "DATABASE_DISK_FULL",
    `磁碟空間不足，資料庫更新沒有完成：更新需要的空間比資料庫所在磁碟目前可用的多。更新已整個取消，資料庫仍是更新前的版本，沒有任何變更。${
      returned.length > 0 ? `更新暫時占用的空間已歸還：${returned.join("、")}。` : ""
    }${kept}請釋放資料庫所在磁碟的空間後再試。`,
    { cause: error },
  );
}

/** Older pre-migration snapshots are pruned once the upgrade has ended; a failure to prune leaves one more copy. */
function keepBackup(backup: PendingMigrationBackup | undefined): void {
  try {
    backup?.keep();
  } catch {
    // The new snapshot is written; an old one left over is pruned by the next upgrade's backup.
  }
}

function readMaxPageCount(db: DatabaseSync): number {
  return Number((db.prepare("PRAGMA max_page_count").get() as { max_page_count?: number }).max_page_count);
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
    disk,
    upgradeFence,
    ...readings
  } = options;
  const context: SchemaMigrationContext = { ...readings, timeHashes: STORED_TIME_HASHES };
  configureWorkIntelligenceDatabaseConnection(db);
  let waitsForMigrationLock: boolean;
  let pendingBackupVersion: number;
  let exclusiveLocking: boolean;
  let state: MigrationState;
  let maxPageCount: number | undefined;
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
    if (waitsForMigrationLock) {
      // A WAL an earlier attempt could not empty (a reader still needed it) is given back here, the next chance.
      reclaimJournal(db, databasePath);
      maxPageCount = upgradeSpaceOrRefuse(db, databasePath, backupOptions, disk);
    }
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
  const previousMaxPageCount = maxPageCount === undefined ? undefined : readMaxPageCount(db);
  let backup: PendingMigrationBackup | undefined;
  try {
    if (waitsForMigrationLock) {
      previousBusyTimeout = readBusyTimeout(db);
      db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(lockTimeoutMs))}`);
    }
    if (exclusiveLocking) {
      // The exclusive lock is held already, so the file cannot change between this check and the backup.
      stopOnStoredTimes(db, state, context, storedTimePreflight);
      backup = backupBeforeExclusiveMigration(db, databasePath, pendingBackupVersion, backupOptions);
    }
    // The upgrade's pages are capped to the room the disk has, so a migration that needs more fails before it is full.
    if (maxPageCount !== undefined) db.exec(`PRAGMA max_page_count = ${maxPageCount}`);
    runImmediateTransaction(db, () => {
      restoreBusyTimeout();
      migrateInsideLock(db, databasePath, backupOptions, exclusiveLocking, context, upgradeFence, (written) => {
        backup = written;
      });
    });
    if (previousMaxPageCount !== undefined) db.exec(`PRAGMA max_page_count = ${previousMaxPageCount}`);
    useWriteAheadLog(db);
  } catch (error) {
    if (previousMaxPageCount !== undefined) db.exec(`PRAGMA max_page_count = ${previousMaxPageCount}`);
    if (!(error instanceof DatabaseInitializationError) && databaseUnavailableReason(error) === "disk_full") {
      throw upgradeDiskFull(db, databasePath, backup, error);
    }
    keepBackup(backup);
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
  keepBackup(backup);
}
