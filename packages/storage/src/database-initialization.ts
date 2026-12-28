import type { DatabaseSync } from "node:sqlite";
import { canonicalizeProjectRoot } from "@work-intelligence/project-policy";
import type { UpgradeStop } from "@work-intelligence/schema";
import { MIGRATION_LOCK_BUSY_TIMEOUT_MS } from "@work-intelligence/shared";
import type { BackupRetentionOptions } from "./backup.js";
import {
  backupDatabaseBeforeMigration,
  backupFromSeparateReader,
  defaultBackupDirectory,
  MIGRATION_BACKUP_KEEP,
  type PendingBackup,
} from "./backup.js";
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
import { archiveKnowledge } from "./knowledge-service.js";
import {
  assertUtf8,
  type StoredTimePreflight,
  StoredTimesNeedReadingError,
  UnsupportedTextEncodingError,
} from "./stored-times.js";
import type { DatabaseUnavailableReason } from "./sqlite-errors.js";
import { announceUntilClosed, duringLongWrite, usesExclusiveLocking } from "./long-write.js";
import {
  databaseUnavailableMessage,
  databaseUnavailableReason,
  isDatabaseBusyError,
  isDiskIoError,
  LongWriteInProgressError,
} from "./sqlite-errors.js";
import { runImmediateTransaction, withoutBusyWait } from "./sqlite-transaction.js";
import { DatabaseInitializationError, type DatabaseInitializationErrorCode } from "./database-connection.js";
import { assertWriteLock, DEFAULT_BUSY_TIMEOUT_MS } from "./database-open.js";
import { STORED_TIME_HASHES } from "./stored-time-hashes.js";
import {
  journalBytesOnDisk,
  planUpgradeSpace,
  UPGRADE_HEADROOM_BYTES,
  type UpgradeDisk,
  upgradeVolumes,
} from "./upgrade-space.js";

/** Whatever stopped the open before the upgrade's write lock: nothing was written and no backup was made. */
const BEFORE_LOCK: UpgradeStop = { database: "unchanged", backup: "none" };
/**
 * An upgrade was measured at 0.8 ms a record (80 s for 100,000), so this covers 750,000 records, or 100,000 on a disk 7.5
 * times slower. One that dies gives its announcement back at once: only one that hangs is waited for this long.
 */
const UPGRADE_WAIT_MS = 10 * 60_000;
const UPGRADE_DEFERRED_MESSAGE = "資料庫需要先升級到這個版本；第一次使用工具時才會升級，資料越多，需要的時間越長。";
export const DATABASE_UNAVAILABLE_CODES: Record<DatabaseUnavailableReason, DatabaseInitializationErrorCode> = {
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
 * Every table and index by name. Only the named read indexes carry a form: a created one its definition, a constraint
 * one `origin pk` or `origin u` from `pragma_index_list` (SQLite stores no definition for it).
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
    namedReadIndexesToRestore(objects).length === 0 &&
    !holdsPlannerStatistics(db, objects)
  );
}

/**
 * The database has no planner statistics (docs/architecture.md, "資料庫沒有規劃器統計"): the planner's input is the
 * schema, the SQL and the SQLite version, nothing the data or an `ANALYZE` wrote. `sqlite_stat1` absent and empty plan
 * the same; this build's SQLite has no SQLITE_ENABLE_STAT4, so it reads no other statistics table.
 */
function holdsPlannerStatistics(db: DatabaseSync, objects: ReadonlyMap<string, string | null>): boolean {
  return objects.has("sqlite_stat1") && db.prepare("SELECT 1 FROM sqlite_stat1 LIMIT 1").get() !== undefined;
}

/**
 * Removes the statistics from every connection on the file, not only from the table. A connection loads them when it
 * reads the schema and keeps them until it reads the schema again. `DROP TABLE sqlite_stat1` changes the schema cookie,
 * so every other open connection, read-only ones included, reads the schema again before its next statement runs;
 * `ANALYZE sqlite_schema` makes this connection read it again (it is the one that changed the cookie, so it would not)
 * and leaves an empty `sqlite_stat1`. Each half alone leaves some connection planning with the old statistics. A read
 * transaction that began before this commits keeps its snapshot, statistics included, until it ends.
 */
function clearPlannerStatistics(db: DatabaseSync): void {
  if (!holdsPlannerStatistics(db, schemaObjects(db))) return;
  db.exec("DROP TABLE sqlite_stat1; ANALYZE sqlite_schema;");
}

function namedReadIndexesToRestore(objects: ReadonlyMap<string, string | null>): NamedReadIndex[] {
  return NAMED_INDEX_NAMES.filter((name) => indexDefinition(objects.get(name) ?? "") !== namedIndexForm(name));
}

/**
 * Puts back, after the migrations, each created index a read names that is missing or in another form
 * (`NAMED_READ_INDEXES`). A constraint index cannot be made again without rebuilding its table, so its absence fails
 * the upgrade instead of letting every read that names it fail.
 */
function restoreNamedReadIndexes(db: DatabaseSync): void {
  for (const name of namedReadIndexesToRestore(schemaObjects(db))) {
    const entry: { table: string; sql: string } | { table: string; origin: "pk" | "u" } = NAMED_READ_INDEXES[name];
    if (!("sql" in entry)) throw new Error(`The ${entry.table} table has no constraint index named ${name}.`);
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
  db.prepare("PRAGMA journal_mode = WAL").get();
  db.prepare("SELECT count(*) FROM sqlite_master").get();
}

function unavailableError(error: unknown): DatabaseInitializationError | undefined {
  const reason = databaseUnavailableReason(error);
  return reason
    ? new DatabaseInitializationError(DATABASE_UNAVAILABLE_CODES[reason], databaseUnavailableMessage(reason, error), {
        cause: error,
      })
    : undefined;
}

/*
 * Rewriting the header's unchanged user_version once makes a read-only database answer with its own code from inside
 * the migration transaction, before any backup is written (BEGIN IMMEDIATE alone can succeed on a read-only file).
 */
function assertWritable(db: DatabaseSync): void {
  const { user_version: userVersion } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  db.prepare(`PRAGMA user_version = ${Number(userVersion)}`).run();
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

/** What a failed upgrade's file is compared with: the applied migrations, and the journal mode, before it began. */
interface BeforeUpgrade {
  versions: string;
  writeAheadLog: boolean;
}

/** What became of a failed upgrade's backup, and whether the file was shown to be as before it. */
interface SettledBackup {
  backup: PendingBackup | undefined;
  unchanged: boolean;
  discarded: boolean;
}

interface MigrationState {
  isFreshDatabase: boolean;
  nextMigrationVersion: number | undefined;
  /** The stored times must be read before anything is written (migration 57 to run, or its triggers not current). */
  storedTimesPending: boolean;
  migrationPending: boolean;
}

export function readMigrationState(db: DatabaseSync): MigrationState {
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

/* The caller holds the write lock and has written nothing yet (`backupFromSeparateReader`). */
function backupInsideMigrationLock(
  databasePath: string,
  schemaVersion: number,
  backupOptions: BackupRetentionOptions,
): PendingBackup {
  try {
    return backupFromSeparateReader(databasePath, (source) =>
      backupDatabaseBeforeMigration(source, databasePath, schemaVersion, backupOptions),
    );
  } catch (error) {
    throw backupFailed(error);
  }
}

/*
 * A connection in exclusive locking mode (database maintenance) keeps the file locked against every other connection
 * and process, so a second connection could not read it and none can write a competing backup: it backs up through
 * its own connection before the transaction instead.
 */
function backupBeforeExclusiveMigration(
  db: DatabaseSync,
  databasePath: string,
  schemaVersion: number,
  backupOptions: BackupRetentionOptions,
): PendingBackup {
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
  onBackup: (backup: PendingBackup) => void,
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
  clearPlannerStatistics(db);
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

/** The facts are decided where the upgrade entry gives up, from what it saw of the file. */
function stopped(error: DatabaseInitializationError, upgrade: UpgradeStop): DatabaseInitializationError {
  return new DatabaseInitializationError(error.code, error.message, { cause: error.cause, upgrade });
}

/**
 * Facts describe an upgrade, so they stay only on the failure of an open that had one pending (#677 round 3, M2). A
 * current file that only needed its schema objects or the switch to WAL, or a read that met a lock before the state was
 * known, fails with its plain code: "still at the earlier version" would claim an update it does not need.
 */
function forUpgrade(error: DatabaseInitializationError, pending: boolean): DatabaseInitializationError {
  return pending || !error.upgrade
    ? error
    : new DatabaseInitializationError(error.code, error.message, { cause: error.cause });
}

/**
 * How an upgrade runs: how long it waits (for another process's long write first, then for the write lock; given here,
 * the same time bounds both), and the owner's readings of stored texts. The stored hashes
 * over time text are always carried (`STORED_TIME_HASHES`): no entry chooses to leave them out (B32 round 4, MF-B).
 */
export interface DatabaseInitializationOptions extends Omit<SchemaMigrationContext, "timeHashes"> {
  lockTimeoutMs?: number;
  /** Refuse with `DATABASE_BUSY`, before any lock, a file that has to be upgraded: its caller opens it again later. */
  deferUpgrade?: boolean;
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
  try {
    withoutBusyWait(db, () => db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get());
  } catch {
    // A reader or writer holds it: the next upgrade attempt tries again.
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
  const { neededBytes, freeBytes, backupBytes, temporaryBytes, volume, directory } = plan.shortfall;
  // SQLite's temporary folder on this volume: index builds write there, outside the page cap (B32 round 5, MF-C).
  const temporary =
    temporaryBytes > 0
      ? `SQLite 的暫存資料夾也在這個磁碟上，建立索引時的暫存檔最多約 ${gibibytes(temporaryBytes)} GiB，完成或取消後歸還；`
      : "";
  const place = { database: "資料庫", backup: "備份資料夾", temporary: "暫存資料夾" }[volume];
  const parts =
    volume === "database"
      ? `更新需要在資料庫所在磁碟暫時使用約 ${gibibytes(neededBytes)} GiB（${
          backupBytes > 0 ? `更新前的備份約 ${gibibytes(backupBytes)} GiB，會保留下來；` : ""
        }${temporary}更新過程寫在資料庫旁的暫存最多約 ${gibibytes(neededBytes - backupBytes - temporaryBytes - UPGRADE_HEADROOM_BYTES)} GiB，完成或取消後歸還；另外留 ${gibibytes(UPGRADE_HEADROOM_BYTES)} GiB 給系統），這個磁碟只有 ${gibibytes(freeBytes)} GiB 可用`
      : volume === "backup"
        ? `更新前的備份需要在備份資料夾所在磁碟使用約 ${gibibytes(neededBytes)} GiB（${temporary}含留給系統的 ${gibibytes(UPGRADE_HEADROOM_BYTES)} GiB），這個磁碟只有 ${gibibytes(freeBytes)} GiB 可用`
        : `更新建立索引時，SQLite 會在暫存資料夾（${directory}）寫入暫存檔，最多約 ${gibibytes(temporaryBytes)} GiB，完成或取消後歸還；加上留給系統的 ${gibibytes(UPGRADE_HEADROOM_BYTES)} GiB，需要約 ${gibibytes(neededBytes)} GiB，這個磁碟只有 ${gibibytes(freeBytes)} GiB 可用`;
  throw new DatabaseInitializationError(
    "DATABASE_DISK_FULL",
    `磁碟空間不足，無法安全更新資料庫：${parts}。請在${place}所在磁碟再釋放約 ${gibibytes(neededBytes - freeBytes)} GiB 後再試。Work Intelligence 尚未修改資料庫，也沒有寫入任何檔案。${leftoverJournalNote(databasePath)}`,
  );
}

/**
 * A disk that filled during the upgrade's transaction, or a migration that needed more pages than the room allowed
 * (`max_page_count`). The error only names the cause: whether the backup went was decided as for any upgrade that did
 * not commit (`settleBackup`, B32 round 9), so a disk that filled near COMMIT, where the rollback cannot be shown, keeps
 * it and the message does not claim the file is as it was. A file shown unchanged has its WAL emptied unless a reader
 * still needs it.
 */
function upgradeDiskFull(
  db: DatabaseSync,
  databasePath: string,
  settled: SettledBackup,
  backupDirectory: string,
  disk: UpgradeDisk | undefined,
  error: unknown,
): DatabaseInitializationError {
  const upgrade = upgradeStopOf(settled);
  const { backup, discarded } = settled;
  const unchanged = upgrade.database === "unchanged";
  // A file not shown unchanged is left for SQLite to recover at its next open: its journal is not touched here, and the
  // connection may be in SQLite's error state, where reading the journal mode fails too.
  const written = !unchanged || databasePath === ":memory:" ? 0 : journalBytesOnDisk(databasePath);
  const emptied = written === 0 || reclaimJournal(db, databasePath);
  const returned = [
    ...(backup && discarded
      ? [`刪除了這次寫出的更新前備份（約 ${gibibytes(backup.bytes)} GiB，內容與現在的資料庫相同）`]
      : []),
    ...(written > 0 && emptied ? [`清空了更新過程的暫存（約 ${gibibytes(written)} GiB）`] : []),
  ];
  const keptBytes = backup && upgrade.backup === "kept" ? gibibytes(backup.bytes) : undefined;
  const state = unchanged
    ? `更新已整個取消，資料庫仍是更新前的版本，沒有任何變更。${
        keptBytes ? `這次寫出的更新前備份（約 ${keptBytes} GiB）沒能刪除，已保留。` : ""
      }`
    : `更新已取消，但無法確認資料庫仍是更新前的版本${
        keptBytes ? `；這次寫出的更新前備份（約 ${keptBytes} GiB）已保留` : ""
      }。資料庫旁若留下沒有完成的變更，下一次開啟會停下說明；請在桌面 App 按「撤銷沒有完成的變更」，或從備份還原。`;
  const kept =
    written > 0 && !emptied
      ? `更新過程的暫存（約 ${gibibytes(written)} GiB，資料庫旁的 -wal 檔）還沒有歸還：還有其他程式（例如 Agent 的 MCP）正在讀這個資料庫，SQLite 要等它讀完才能清空；它關閉後，下次更新前 Work Intelligence 會自動回收。`
      : "";
  const { short, free } = filledVolume(databasePath, backupDirectory, disk);
  return new DatabaseInitializationError(
    "DATABASE_DISK_FULL",
    `磁碟空間不足，資料庫更新沒有完成：${short}。${state}${
      returned.length > 0 ? `更新暫時占用的空間已歸還：${returned.join("、")}。` : ""
    }${kept}${free}`,
    { cause: error, upgrade },
  );
}

/**
 * Which disk an upgrade filled, as far as it can be told (B32 round 6, S-i). SQLITE_FULL is the same for the page cap,
 * the database's disk, the backup and SQLite's temporary files. With every folder on the database's disk that is the
 * one; otherwise each disk the upgrade writes to is named with its folder and what it has free now.
 */
function filledVolume(
  databasePath: string,
  backupDirectory: string,
  disk: UpgradeDisk | undefined,
): { short: string; free: string } {
  const volumes = databasePath === ":memory:" ? [] : upgradeVolumes(databasePath, backupDirectory, disk);
  if (volumes.length <= 1) {
    const temporary = volumes[0]?.folders.find((folder) => folder.name === "temporary");
    return {
      short: `更新需要的空間比資料庫所在磁碟目前可用的多${
        temporary ? `（SQLite 的暫存資料夾 ${temporary.directory} 也在這個磁碟上）` : ""
      }`,
      free: "請釋放資料庫所在磁碟的空間後再試。",
    };
  }
  const names = { database: "資料庫", backup: "備份資料夾", temporary: "SQLite 的暫存資料夾" };
  const listed = volumes.map((volume) => {
    const folders = volume.folders.map((folder) => `${names[folder.name]}（${folder.directory}）`).join("、");
    const free = volume.freeBytes === undefined ? "" : `，現在可用 ${gibibytes(volume.freeBytes)} GiB`;
    return `${folders}所在的磁碟${free}`;
  });
  return {
    short: `更新寫入的磁碟中有一個空間不夠，SQLite 不會指出是哪一個：${listed.join("；")}`,
    free: "請釋放其中空間不足的磁碟後再試。",
  };
}

/**
 * A step after the upgrade committed failed (B32 round 5, S-f): the switch of a rollback-journal file to WAL, which
 * writes. The file holds the new version and the backup from before it is kept, so the message says so; the next open
 * finds the schema current and only switches.
 */
/**
 * What fails once the upgrade's transaction has committed (the switch to WAL) leaves the file at the new version. The
 * file may already have been at it (#677 L3: a current rollback-journal file, such as a restored backup, only needs the
 * switch), so the text says it holds the new version and says it was updated only when this attempt migrated it.
 */
function failedAfterCommit(
  error: unknown,
  backup: PendingBackup | undefined,
  migrated: boolean,
): DatabaseInitializationError {
  const diskFull = databaseUnavailableReason(error) === "disk_full";
  const upgrade: UpgradeStop = { database: "upgraded", backup: backup ? "kept" : "none" };
  return new DatabaseInitializationError(
    diskFull ? "DATABASE_DISK_FULL" : "DATABASE_MIGRATION_FAILED",
    `${migrated ? "資料庫已更新到新版本" : "資料庫已是新版本，不需要更新"}${upgrade.backup === "kept" ? "，更新前的備份已保留" : ""}。${
      migrated ? "更新完成後" : ""
    }切換到 WAL 寫入模式時${
      diskFull
        ? "磁碟空間不足，所以還沒有切換。請釋放資料庫所在磁碟的空間後再開啟，Work Intelligence 會接著切換。"
        : "失敗，所以還沒有切換。請再開啟一次；仍然失敗時，請從備份還原或更新 Work Intelligence。"
    }`,
    { cause: error, upgrade },
  );
}

/** Older pre-migration snapshots are pruned once the upgrade has committed (#659 M-r1); a failure leaves one more copy. */
function keepBackup(backup: PendingBackup | undefined): void {
  try {
    backup?.keep();
  } catch {
    // The new snapshot is written; an old one left over is pruned by the next upgrade's backup.
  }
}

/**
 * Whether an upgrade that did not commit left the file as its backup copied it (B32 round 9, M-1), from what can be
 * seen, not from the connection's transaction flag: SQLite ends the transaction on an I/O error, and can even answer
 * ROLLBACK with success, while the journal it could not delete is still hot. So no transaction may be open (a read in
 * one sees its own writes), and a read on this connection must find the migrations from before: before reading, SQLite
 * plays back a hot journal, and the read fails when it cannot. In WAL an error from COMMIT does not say whether the
 * commit frame reached the disk, where a later recovery would replay it unseen here, so there the upgrade must have
 * failed before COMMIT.
 */
function unchangedSinceBackup(db: DatabaseSync, before: BeforeUpgrade, reachedCommit: boolean): boolean {
  if (db.isTransaction || (reachedCommit && before.writeAheadLog)) return false;
  try {
    return getAppliedSchemaVersions(db).join(",") === before.versions;
  } catch {
    return false;
  }
}

/** Removes a backup shown to copy the file as it still is; one that cannot be removed (a scanner holding it) stays. */
function discardBackup(backup: PendingBackup): boolean {
  try {
    backup.discard();
    return true;
  } catch {
    return false;
  }
}

/**
 * The backup of an upgrade that ended before it committed, whatever the cause (B32 round 9): removed only when the file
 * is shown unchanged, kept otherwise. Nothing older is pruned here (B32 round 10, L-1): a kept copy may only duplicate
 * the file, and must not push out an older, different snapshot; the prune before the next backup bounds the folder. The
 * cause only shapes the message.
 */
function settleBackup(
  db: DatabaseSync,
  backup: PendingBackup | undefined,
  before: BeforeUpgrade,
  reachedCommit: boolean,
): SettledBackup {
  const unchanged = unchangedSinceBackup(db, before, reachedCommit);
  const discarded = unchanged && backup !== undefined && discardBackup(backup);
  return { backup, unchanged, discarded };
}

/** A backup removed because it copied the file as it still is counts as none: nothing of this attempt is left. */
function upgradeStopOf(settled: SettledBackup): UpgradeStop {
  return {
    database: settled.unchanged ? "unchanged" : "unconfirmed",
    backup: settled.backup && !settled.discarded ? "kept" : "none",
  };
}

/** An upgrade that ended before it committed, for a reason other than space; the message follows `settleBackup`. */
function upgradeNotCommitted(settled: SettledBackup, error: unknown): DatabaseInitializationError {
  const upgrade = upgradeStopOf(settled);
  const known = knownInitializationError(error);
  if (known) return stopped(known, upgrade);
  const { discarded } = settled;
  const unchanged = upgrade.database === "unchanged";
  const disk = isDiskIoError(error)
    ? "讀寫資料庫或 SQLite 的暫存檔時磁碟回報錯誤，更新 Work Intelligence 無法解決：請確認資料庫所在的磁碟與 SQLite 的暫存資料夾正常、可以寫入，檔案沒有被其他程式（例如防毒軟體）鎖住，再開啟一次"
    : undefined;
  const kept = upgrade.backup === "kept" ? "這次寫出的更新前備份已保留" : "";
  const message = unchanged
    ? `Work Intelligence 無法安全完成資料庫升級；升級已整個取消，資料庫仍是更新前的版本，沒有任何變更${
        discarded
          ? `（這次寫出的更新前備份與它相同，已刪除；更新前備份只保留最近 ${MIGRATION_BACKUP_KEEP} 份）`
          : kept
            ? `（${kept}）`
            : ""
      }。${disk ? `${disk}。` : "請更新 Work Intelligence。"}`
    : `Work Intelligence 無法安全完成資料庫升級，也無法確認資料庫仍是更新前的版本${kept ? `；${kept}` : ""}。${
        disk
          ? `${disk}；資料庫旁若留下沒有完成的變更，下一次開啟會停下說明，請在桌面 App 按「撤銷沒有完成的變更」，或從備份還原。`
          : "請從備份還原或更新 Work Intelligence。"
      }`;
  return new DatabaseInitializationError("DATABASE_MIGRATION_FAILED", message, { cause: error, upgrade });
}

function readMaxPageCount(db: DatabaseSync): number {
  return Number((db.prepare("PRAGMA max_page_count").get() as { max_page_count?: number }).max_page_count);
}

/**
 * Takes the exclusive lock a maintenance command writes under, then refuses a schema this program does not support,
 * before the command's backup and first write. `locking_mode = EXCLUSIVE` keeps the lock until the connection closes, so
 * no upgrade lands between the verdict and the writes, and what others then wait for is announced as long. A lock that
 * cannot be taken is answered by `lockError`.
 */
export function acquireMaintenanceLock(db: DatabaseSync, lockError: (error: unknown) => Error): void {
  // Rule W: on a file this user cannot write, the lock taken is a shared one; refused here as read-only, before the
  // backup and before anything it ranks out is removed. Busy and a file that is not a database stay `lockError`'s. The
  // proof's transaction ends with ROLLBACK (the lock stays, in exclusive locking mode), so the file is left as it was.
  try {
    announceUntilClosed(db);
    db.exec("PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
    assertWriteLock(db);
  } catch (error) {
    // SQLite ends the transaction itself on some failures (I/O), and a ROLLBACK that fails must not hide this error.
    try {
      if (db.isTransaction) db.exec("ROLLBACK");
    } catch {
      // Keep the original error.
    }
    throw databaseUnavailableReason(error) === "read_only" ? (unavailableError(error) ?? error) : lockError(error);
  }
  db.exec("ROLLBACK");
  assertSchemaVersionSupported(db);
}

/** The state an upgrade is judged by; `undefined` where the open itself tells why. Busy is no answer: it may need one. */
function peekMigrationState(db: DatabaseSync): MigrationState | undefined {
  try {
    return readMigrationState(db);
  } catch (error) {
    if (isDatabaseBusyError(error)) throw unavailableError(error);
    return undefined;
  }
}

/** Opens or upgrades the database (`openOrUpgrade`), one process at a time where an upgrade or a repair is pending. */
export function initializeWorkIntelligenceDatabase(
  db: DatabaseSync,
  databasePath: string,
  backupOptions: BackupRetentionOptions = {},
  options: DatabaseInitializationOptions = {},
): void {
  const seen = databasePath === ":memory:" ? undefined : peekMigrationState(db);
  const readState = () => readMigrationState(db);
  if (!seen?.migrationPending) {
    return openOrUpgrade(db, databasePath, backupOptions, options, seen ? () => seen : readState);
  }
  if (options.deferUpgrade && !seen.isFreshDatabase) {
    throw new DatabaseInitializationError("DATABASE_BUSY", UPGRADE_DEFERRED_MESSAGE, { upgrade: BEFORE_LOCK });
  }
  try {
    duringLongWrite(db, () => openOrUpgrade(db, databasePath, backupOptions, options, readState), {
      path: databasePath,
      waitMs: options.lockTimeoutMs ?? UPGRADE_WAIT_MS,
    });
  } catch (error) {
    if (!(error instanceof LongWriteInProgressError)) throw error;
    throw new DatabaseInitializationError("DATABASE_BUSY", error.message, { cause: error, upgrade: BEFORE_LOCK });
  }
}

/*
 * A current database is only read: opening it needs no write lock, so another process's write cannot block it.
 * Otherwise one write transaction re-reads the state, writes the pre-migration backup and migrates, so a process that
 * lost the race finds the database current once it has the lock and writes no second backup. Nothing is written to the
 * file before the stored-time preflight has passed: the switch to WAL, which rewrites a rollback-journal file's header,
 * comes after the upgrade commits. A new database runs this on a private staging file (`createDatabaseFile`), so its
 * first migration and switch are never seen at the database's name.
 */
function openOrUpgrade(
  db: DatabaseSync,
  databasePath: string,
  backupOptions: BackupRetentionOptions,
  options: DatabaseInitializationOptions,
  /** A state read before is good only when nothing was waited for since. */
  readState: () => MigrationState,
): void {
  const {
    lockTimeoutMs = MIGRATION_LOCK_BUSY_TIMEOUT_MS,
    storedTimePreflight,
    disk,
    upgradeFence,
    ...readings
  } = options;
  const context: SchemaMigrationContext = {
    ...readings,
    timeHashes: STORED_TIME_HASHES,
    archiveKnowledge,
  };
  let waitsForMigrationLock: boolean;
  let pendingBackupVersion: number;
  let exclusiveLocking: boolean;
  let state: MigrationState;
  let maxPageCount: number | undefined;
  // A failed upgrade's backup is removed only if the file is shown to be as it was here.
  let before: BeforeUpgrade;
  try {
    assertUtf8(db);
    assertSchemaVersionSupported(db);
  } catch (error) {
    // A verdict of these checks refuses the upgrade before anything is written; a lock met while reading says nothing of one.
    const known = knownInitializationError(error);
    if (!known) throw error;
    throw unavailableError(error) ? known : stopped(known, BEFORE_LOCK);
  }
  let pending = false;
  try {
    state = readState();
    pending = state.migrationPending;
    if (isCurrent(db, state)) {
      return;
    }
    before = { versions: getAppliedSchemaVersions(db).join(","), writeAheadLog: usesWriteAheadLog(db) };
    waitsForMigrationLock = !state.isFreshDatabase && state.migrationPending && databasePath !== ":memory:";
    pendingBackupVersion = state.nextMigrationVersion ?? LATEST_SCHEMA_VERSION;
    exclusiveLocking = waitsForMigrationLock && usesExclusiveLocking(db);
    if (waitsForMigrationLock) {
      // A WAL an earlier attempt could not empty (a reader still needed it) is given back here, the next chance.
      reclaimJournal(db, databasePath);
      maxPageCount = upgradeSpaceOrRefuse(db, databasePath, backupOptions, disk);
    }
  } catch (error) {
    const known = knownInitializationError(error);
    if (!known) throw error;
    throw forUpgrade(stopped(known, BEFORE_LOCK), pending);
  }
  if (storedTimePreflight && !exclusiveLocking) {
    throw new Error("A stored-time preflight can be reused only on the connection that holds the exclusive lock.");
  }

  let previousBusyTimeout: number | undefined;
  const restoreBusyTimeout = (): void => {
    if (previousBusyTimeout !== undefined) {
      db.prepare(`PRAGMA busy_timeout = ${previousBusyTimeout}`).run();
      previousBusyTimeout = undefined;
    }
  };
  const previousMaxPageCount = maxPageCount === undefined ? undefined : readMaxPageCount(db);
  let backup: PendingBackup | undefined;
  // Whether the upgrade's transaction has committed: what fails after it (the switch to WAL) leaves the new version.
  let committed = false;
  // Whether COMMIT ran: in WAL an error from it does not say which side of the commit the file is on.
  let reachedCommit = false;
  try {
    if (waitsForMigrationLock) {
      previousBusyTimeout = readBusyTimeout(db);
      db.prepare(`PRAGMA busy_timeout = ${Math.trunc(lockTimeoutMs)}`).run();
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
      reachedCommit = true;
    });
    committed = true;
    if (previousMaxPageCount !== undefined) db.exec(`PRAGMA max_page_count = ${previousMaxPageCount}`);
    useWriteAheadLog(db);
    keepBackup(backup);
  } catch (error) {
    try {
      if (previousMaxPageCount !== undefined) db.exec(`PRAGMA max_page_count = ${previousMaxPageCount}`);
    } catch {
      // SQLite left in its error state (a rollback it could not finish) refuses this too; the upgrade's error stands.
    }
    if (committed) {
      keepBackup(backup);
      throw failedAfterCommit(error, backup, state.migrationPending);
    }
    const settled = settleBackup(db, backup, before, reachedCommit);
    if (!(error instanceof DatabaseInitializationError) && databaseUnavailableReason(error) === "disk_full") {
      throw forUpgrade(
        upgradeDiskFull(
          db,
          databasePath,
          settled,
          backupOptions.directory ?? defaultBackupDirectory(databasePath),
          disk,
          error,
        ),
        pending,
      );
    }
    throw forUpgrade(upgradeNotCommitted(settled, error), pending);
  } finally {
    restoreBusyTimeout();
    // Kept, discarded, or neither (an upgrade that failed with the file changed): what it ranked out is let go.
    backup?.close();
  }
}
