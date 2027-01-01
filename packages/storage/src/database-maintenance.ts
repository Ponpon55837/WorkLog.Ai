import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "@work-intelligence/shared";
import { inEachLanguage, LanguageError, type LanguageText } from "@work-intelligence/shared/language-error";
import type { BackupRetentionOptions } from "./backup.js";
import { backupDatabaseBeforeMaintenance } from "./backup.js";
import type { StoredTimeFinding, Unreadable } from "@work-intelligence/core";
import { COMMAND_STOP, COMMAND_STOP_WITH } from "./database-error-text.js";
import { DatabaseInitializationError, openDatabaseConnection } from "./database-connection.js";
import {
  acquireMaintenanceLock,
  initializeWorkIntelligenceDatabase,
  readMigrationState,
} from "./database-initialization.js";
import { clearFileRewriteDebt } from "./file-rewrite.js";
import { clearOwedDerived } from "./projector/derived-tables.js";
import { rebuildProjectionOn } from "./projector/maintenance.js";
import { SEARCH } from "./projector/search.js";
import { readStoredTimePreflight, storedTimesPending } from "./schema-migrations.js";
import { assertUtf8, storedReading, UnsupportedTextEncodingError } from "./stored-times.js";
import { isDatabaseBusyError, isDiskIoError, isNotDatabaseError } from "./sqlite-errors.js";
import { CELLS } from "./stored-cells.js";
import { decode } from "@work-intelligence/core";

export type DatabaseMaintenanceErrorCode =
  | "DATABASE_MISSING"
  | "DATABASE_IN_USE"
  | "DATABASE_INVALID"
  | "DATABASE_NEEDS_MIGRATION"
  | "DATABASE_INTEGRITY_FAILED"
  | "DATABASE_BACKUP_FAILED"
  | "DATABASE_MAINTENANCE_FAILED"
  | "TIME_READING_NOT_LISTED"
  | "TIME_READING_INVALID"
  | "TIME_READING_CONFLICT";

export class DatabaseMaintenanceError extends LanguageError {
  public constructor(
    public readonly code: DatabaseMaintenanceErrorCode,
    text: string | LanguageText,
    options?: ErrorOptions,
  ) {
    super(text, options);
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

/** One reading the owner gives: every stored value `read` (in any listed column) stands for the instant `as`. */
export interface StoredTimeReadingInput {
  read: string;
  as: string;
}

/**
 * A Session whose times, after the readings, put its start after its completion or its completion before its creation.
 * The values are stored as read (r7k decision 6: a start after the completion is no start for any reader).
 */
export interface StoredTimeReadingWarning {
  sessionId: string;
  kind: "started_after_completed" | "completed_before_created";
  createdAt: string;
  startedAt: string | null;
  completedAt: string;
}

export interface StoredTimeRepairResult extends Unreadable<"rewritten"> {
  /** True when the upgrade ran with the readings and completed. */
  upgraded: boolean;
  /** Values rewritten per column by the upgrade (its report); absent when it did not run or nobody can read it. */
  rewritten?: Readonly<Record<string, number>>;
  /** What the upgrade would still stop on: everything when no reading was given, else what the readings leave. */
  remaining: StoredTimeFinding[];
  /** Sessions holding a time given by a reading whose times are now out of order; empty when the upgrade did not run. */
  warnings: StoredTimeReadingWarning[];
}

function tableExists(database: DatabaseSync, table: string): boolean {
  return Boolean(database.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function assertDatabaseIntegrity(database: DatabaseSync): void {
  const rows = database.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check?: string }>;
  if (rows.length === 0 || rows.some((row) => row.integrity_check !== "ok")) {
    throw new DatabaseMaintenanceError("DATABASE_INTEGRITY_FAILED", COMMAND_STOP.integrityFailed);
  }
}

// Only lock contention means another process is using the file; anything else (a file that is not a SQLite database,
// for example) must not send the user off to stop servers that are not running.
function lockOrFileError(error: unknown): DatabaseMaintenanceError {
  if (isDatabaseBusyError(error)) {
    return new DatabaseMaintenanceError("DATABASE_IN_USE", COMMAND_STOP.inUse, { cause: error });
  }
  return new DatabaseMaintenanceError("DATABASE_INVALID", COMMAND_STOP.maintainUnreadable, { cause: error });
}

/**
 * Opens without waiting, so another process's exclusive lock is answered at once. The connection's settings read the
 * schema, so a busy file or a file that is not a database already fails here, and is reported as the lock would be; a
 * file SQLite cannot open is a permission question. Any other error is the factory's own answer (a file with an
 * unfinished change, `DATABASE_NEEDS_RECOVERY`) and goes up unchanged.
 */
function openForMaintenance(databasePath: string, backupDirectory: string | undefined): DatabaseSync {
  try {
    return openDatabaseConnection(databasePath, { busyTimeoutMs: 0, backupDirectory });
  } catch (error) {
    if (isDatabaseBusyError(error) || isNotDatabaseError(error)) throw lockOrFileError(error);
    if (!isDiskIoError(error)) throw error;
    throw new DatabaseMaintenanceError("DATABASE_INVALID", COMMAND_STOP.maintainNotOpened, {
      cause: error,
    });
  }
}

/** What the rebuilt search index holds, for the record of a maintenance run. */
function indexedCounts(database: DatabaseSync): {
  sessions: number;
  knowledge: number;
  chunks: number;
  paths: number;
} {
  return database
    .prepare(
      `SELECT (SELECT COUNT(*) FROM sessions) AS sessions, (SELECT COUNT(*) FROM knowledge) AS knowledge,
         (SELECT COUNT(*) FROM search_fts_docsize) AS chunks, (SELECT COUNT(*) FROM search_path_refs) AS paths`,
    )
    .get() as { sessions: number; knowledge: number; chunks: number; paths: number };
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
  /** For a caller that may not upgrade the file: stop, changing nothing, when a migration is pending. */
  currentVersionOnly?: boolean;
}): DatabaseMaintenanceResult {
  const { databasePath } = options;
  if (databasePath === ":memory:" || !existsSync(databasePath)) {
    throw new DatabaseMaintenanceError(
      "DATABASE_MISSING",
      inEachLanguage((language) => COMMAND_STOP_WITH.maintainMissing[language]()),
    );
  }

  const database = openForMaintenance(databasePath, options.backup?.directory);

  try {
    acquireMaintenanceLock(database, lockOrFileError);
    if (!tableExists(database, "projects") || !tableExists(database, "sessions")) {
      throw new DatabaseMaintenanceError("DATABASE_INVALID", COMMAND_STOP.maintainOtherFile);
    }
    assertDatabaseIntegrity(database);
    // Read under the maintenance lock: another process can change the version after any earlier look.
    if (options.currentVersionOnly && readMigrationState(database).migrationPending) {
      throw new DatabaseMaintenanceError("DATABASE_NEEDS_MIGRATION", COMMAND_STOP.maintainNeedsMigration);
    }

    initializeWorkIntelligenceDatabase(database, databasePath, options.backup);

    let backupFileName: string;
    try {
      backupFileName = backupDatabaseBeforeMaintenance(database, databasePath, options.backup).created.fileName;
    } catch (error) {
      throw new DatabaseMaintenanceError("DATABASE_BACKUP_FAILED", COMMAND_STOP.maintainBackupFailed, {
        cause: error,
      });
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
      // First: the rewrite would copy the words that an interrupted deletion left in an index.
      clearOwedDerived(database);
      database.exec("VACUUM;");
      clearFileRewriteDebt(database);
      // The exclusive lock is held here. An index a newer build made is left to that build.
      rebuildProjectionOn(database, SEARCH, { alone: true });
      const indexed = indexedCounts(database);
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
        inEachLanguage((language) => COMMAND_STOP_WITH.maintainFailedAfterBackup[language]()),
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
      inEachLanguage((language) => COMMAND_STOP_WITH.maintainFailed[language]()),
      { cause: error },
    );
  } finally {
    database.close();
  }
}

/**
 * The readings as text → stored instant. Refuses, changing nothing, an unlisted text, a time outside the range, and one
 * text given two different times; the same text given the same time twice (in any spelling) is one reading.
 */
function givenReadings(
  readings: readonly StoredTimeReadingInput[],
  listed: readonly StoredTimeFinding[],
): Map<string, string> {
  const listedTexts = new Set(listed.flatMap((finding) => (typeof finding.value === "string" ? [finding.value] : [])));
  const given = new Map<string, string>();
  for (const reading of readings) {
    if (!listedTexts.has(reading.read)) {
      throw new DatabaseMaintenanceError(
        "TIME_READING_NOT_LISTED",
        inEachLanguage((language) => COMMAND_STOP_WITH.readingNotListed[language](JSON.stringify(reading.read))),
      );
    }
    const stored = storedReading(reading.as);
    if (stored === undefined) {
      throw new DatabaseMaintenanceError(
        "TIME_READING_INVALID",
        inEachLanguage((language) => COMMAND_STOP_WITH.readingInvalid[language](reading.as)),
      );
    }
    const earlier = given.get(reading.read);
    if (earlier !== undefined && earlier !== stored) {
      throw new DatabaseMaintenanceError(
        "TIME_READING_CONFLICT",
        inEachLanguage((language) =>
          COMMAND_STOP_WITH.readingConflict[language](JSON.stringify(reading.read), earlier, stored),
        ),
      );
    }
    given.set(reading.read, stored);
  }
  return given;
}

/** The Sessions that hold a read text in a time the order checks compare, read before the upgrade rewrites them. */
function sessionsHoldingReadTexts(database: DatabaseSync, texts: readonly string[]): string[] {
  return (
    database
      .prepare(
        `SELECT id FROM sessions WHERE created_at IN (SELECT value FROM json_each(?1))
           OR started_at IN (SELECT value FROM json_each(?1)) OR completed_at IN (SELECT value FROM json_each(?1))`,
      )
      .all(JSON.stringify(texts)) as Array<{ id: string }>
  ).map((row) => row.id);
}

function readingWarnings(database: DatabaseSync, sessionIds: readonly string[]): StoredTimeReadingWarning[] {
  if (sessionIds.length === 0) return [];
  const rows = database
    .prepare(
      `SELECT id, created_at, started_at, completed_at FROM sessions
       WHERE id IN (SELECT value FROM json_each(?)) AND (started_at > completed_at OR completed_at < created_at)
       ORDER BY completed_at, id`,
    )
    .all(JSON.stringify(sessionIds)) as Array<{
    id: string;
    created_at: string;
    started_at: string | null;
    completed_at: string;
  }>;
  return rows.flatMap((row) =>
    (["started_after_completed", "completed_before_created"] as const)
      .filter((kind) =>
        kind === "started_after_completed"
          ? row.started_at !== null && row.started_at > row.completed_at
          : row.completed_at < row.created_at,
      )
      .map((kind) => ({
        sessionId: row.id,
        kind,
        createdAt: row.created_at,
        startedAt: row.started_at,
        completedAt: row.completed_at,
      })),
  );
}

/**
 * Lists, and with readings completes, an upgrade that stopped on stored times (the preflight of migration 57). The file
 * is read once, under the exclusive lock: without readings that read is the listing, and with readings the same read
 * decides which texts are listed, what the readings leave, and serves the upgrade, which does not read it again. A
 * reading is keyed on the text alone, so every column holding the text gets the same instant and a copy stays equal to
 * its source. It refuses, changing nothing, a reading whose text the upgrade does not list, a time that is not an
 * instant inside UTC years 0000–9999, one text given two different times, and readings that leave any value unread.
 * The upgrade writes its own pre-migration backup. A Session the readings leave with its start after its completion,
 * or its completion before its creation, is stored as read and named in `warnings`.
 */
export function repairStoredTimes(options: {
  databasePath: string;
  readings?: readonly StoredTimeReadingInput[];
  backup?: BackupRetentionOptions;
}): StoredTimeRepairResult {
  const { databasePath, readings = [] } = options;
  if (databasePath === ":memory:" || !existsSync(databasePath)) {
    throw new DatabaseMaintenanceError("DATABASE_MISSING", COMMAND_STOP.repairMissing);
  }
  const database = openForMaintenance(databasePath, options.backup?.directory);
  try {
    acquireMaintenanceLock(database, lockOrFileError);
    try {
      assertUtf8(database);
    } catch (error) {
      if (error instanceof UnsupportedTextEncodingError)
        throw new DatabaseInitializationError("DATABASE_TEXT_ENCODING_UNSUPPORTED", error.message, { cause: error });
      throw error;
    }
    if (!tableExists(database, "projects") || !tableExists(database, "sessions")) {
      throw new DatabaseMaintenanceError("DATABASE_INVALID", COMMAND_STOP.repairOtherFile);
    }
    if (!storedTimesPending(database)) return { upgraded: false, remaining: [], warnings: [] };
    const preflight = readStoredTimePreflight(database);
    const listed = preflight.findings();
    if (readings.length === 0) return { upgraded: false, remaining: listed, warnings: [] };
    const given = givenReadings(readings, listed);
    const remaining = preflight.findings(given);
    if (remaining.length > 0) return { upgraded: false, remaining, warnings: [] };
    const touched = sessionsHoldingReadTexts(database, [...given.keys()]);
    initializeWorkIntelligenceDatabase(database, databasePath, options.backup, {
      instantReadings: given,
      storedTimePreflight: preflight,
    });
    const row = database.prepare("SELECT report FROM schema_migrations WHERE version = 57").get() as
      { report: string | null } | undefined;
    const report = decode(CELLS.schema_migrations.report, row?.report);
    return {
      upgraded: true,
      ...(report.kind === "unreadable"
        ? { unreadable: ["rewritten" as const] }
        : { rewritten: (report.kind === "value" && report.value.rewritten) || {} }),
      remaining: [],
      warnings: readingWarnings(database, touched),
    };
  } finally {
    database.close();
  }
}
