import * as nodePath from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DatabaseInitializationErrorCode, UpgradeStop } from "@work-intelligence/schema";
import { SUPPORTED_NODE_RANGE } from "@work-intelligence/shared";
import { leftoversWithoutDatabase } from "@work-intelligence/shared/database-path";
import { inEachLanguage, LanguageError, type LanguageText } from "@work-intelligence/shared/language-error";
import { processLanguage } from "../../../scripts/entry/display-language.mjs";
import { unsupportedNodeMessage } from "../../../scripts/entry/node-range.mjs";
import { defaultBackupDirectory, listDatabaseBackups } from "./backup.js";
import { DATABASE_STOP, DATABASE_STOP_WITH } from "./database-error-text.js";
import { openAttached, type DatabaseConnectionOptions } from "./database-open.js";
import { getAppliedSchemaVersions } from "./schema-migrations.js";
import { DatabaseSchemaChangedError } from "./schema-write-gate.js";

export {
  DEFAULT_BUSY_TIMEOUT_MS,
  DEFAULT_CACHE_SIZE_KIB,
  openWriteLock,
  WAL_SIZE_LIMIT_BYTES,
  type DatabaseConnectionOptions,
  type WriteLock,
} from "./database-open.js";

/*
 * What a connection to an existing database needs without upgrading it: the refusals before an open, the version
 * check and the error type. How a file is opened (every `new DatabaseSync` of a file, the readers-writer name lock, rule R2) is
 * `database-open.ts`, a leaf; every other product module imports `DatabaseSync` as a type only, which
 * tests/storage/sqlite-connection-boundary.test.ts checks (#672). Kept apart from `database-initialization.ts`, whose
 * upgrade carries the stored time hashes and so imports the services that compute them, so a read-only worker
 * (`backup-export-store.ts`) stays out of that import graph.
 */

export type { DatabaseInitializationErrorCode };

export class DatabaseInitializationError extends LanguageError {
  /**
   * What became of the file, set by the upgrade entry (`initializeWorkIntelligenceDatabase`) when it stopped an upgrade
   * that was pending or refused one at its checks; an open that needed no upgrade fails without it.
   */
  public readonly upgrade?: UpgradeStop;

  public constructor(
    public readonly code: DatabaseInitializationErrorCode,
    text: string | LanguageText,
    options?: ErrorOptions & { upgrade?: UpgradeStop },
  ) {
    super(text, options);
    this.name = "DatabaseInitializationError";
    if (options?.upgrade) this.upgrade = options.upgrade;
  }
}

/**
 * The Node.js minimum. A comparison of `process.versions.node` with nothing on disk to read, so it runs before any side
 * effect, at the two places every database access starts: the `WorkIntelligenceStore` constructor (the MCP server, also
 * through the standalone and App launchers; the API server, `pnpm start`, the background service; the desktop backend)
 * and the checkout's `db:*`, `track` and `usage:report` command dispatch, before any command runs. A refused open
 * creates no folder, file or sidecar. Code that opens `node:sqlite` past neither is the backup worker, which the
 * checked API server forks on its own Node.js; the desktop backend's restore, maintenance, preflight and copy, on the
 * Node.js the App bundles; and read-only opens (inspection, finalize-reminder). The comparison is the one `engines.node`
 * is checked with by bootstrap, the standalone launcher and doctor. At the minimum every `node:sqlite` capability the
 * store uses is present (`?NNN` binding from 24.7.0, the WAL-reset-fixed SQLite 3.54.1), so the version is checked, not
 * each capability.
 */
export function assertNodeSqliteSupported(): void {
  const refusal = unsupportedNodeMessage(SUPPORTED_NODE_RANGE, process.versions.node, processLanguage());
  if (refusal !== undefined) throw new DatabaseInitializationError("NODE_SQLITE_UNSUPPORTED", refusal);
}

/** Extended code: a read-only connection met a hot rollback journal it may not undo. */
const SQLITE_READONLY_ROLLBACK = 776;

/**
 * The stopped database and the newest pre-upgrade backup, each on a line of its own with nothing after it, then how to
 * restore without the App: `db:restore` has no option that picks the database, so it restores the one
 * WORK_INTELLIGENCE_DB names, which an Agent's MCP settings may set while the terminal does not. Data, not a command: a composed command line would be rewritten by the shell (`$`, `%`, backquotes) and
 * pick up the punctuation after it when copied. Reading the backups folder never decides the stop: a folder that
 * cannot be listed only leaves the backup line out.
 */
function recoveryDetails(databasePath: string, backupDirectory: string | undefined): LanguageText {
  const directory = backupDirectory ?? defaultBackupDirectory(databasePath);
  let newest: string | undefined;
  try {
    const backup = listDatabaseBackups(databasePath, directory).find((entry) => entry.kind === "migration");
    if (backup) newest = nodePath.resolve(directory, backup.fileName);
  } catch {
    newest = undefined;
  }
  const stoppedAt = nodePath.resolve(databasePath);
  return inEachLanguage((language) => DATABASE_STOP_WITH.recovery[language](stoppedAt, newest));
}

function needsRecovery(stop: LanguageText, databasePath: string, backupDirectory: string | undefined) {
  const details = recoveryDetails(databasePath, backupDirectory);
  return new DatabaseInitializationError(
    "DATABASE_NEEDS_RECOVERY",
    inEachLanguage((language) => `${stop[language]}\n${details[language]}`),
  );
}

/**
 * A hot rollback journal beside the file stops a writable open with `DATABASE_NEEDS_RECOVERY` and nothing written: a
 * writable connection makes SQLite apply it, and nothing can tell whether that journal belongs to this file. So SQLite
 * decides, on a read-only look first (776). A journal SQLite does not count as hot (beside an empty file, or with
 * nothing recorded in it) is not a stop: the writable open waits for a live writer's lock, or SQLite discards it. Any
 * other failure of the look, a missing file included, is left to the writable open, which reports it as before. A new
 * database is built aside and published in WAL (`createDatabaseFile`), and a write cut off in WAL mode leaves no
 * "-journal", so this stops only a file still in rollback-journal mode: a 1.7 file whose upgrade was cut off, a copied
 * backup or export whose first open was cut off while it migrated or switched to WAL, or one a program other than Work
 * Intelligence was writing. The one connection allowed to roll a hot journal back is `openWriteLock`, the desktop App's
 * undo, which does not come through here.
 */
function assertNoUnfinishedChange(
  look: () => DatabaseSync,
  databasePath: string,
  backupDirectory: string | undefined,
): void {
  let reader: DatabaseSync | undefined;
  try {
    // A read-only open reads the header page under a shared lock (`connect`), where SQLite checks for a hot journal.
    reader = look();
  } catch (error) {
    if ((error as { errcode?: unknown } | null)?.errcode === SQLITE_READONLY_ROLLBACK) {
      throw needsRecovery(DATABASE_STOP.unfinishedChange, databasePath, backupDirectory);
    }
  } finally {
    try {
      reader?.close();
    } catch {
      // The answer is already known.
    }
  }
}

/**
 * The precondition of making a database at a name: no files left there without it (`leftoversWithoutDatabase`). A new
 * file would let SQLite delete or apply a leftover "-journal", or take the place a restore is filling. Checked by the
 * one thing that makes a database (`createDatabaseFile`), so no caller has to remember it.
 */
export function assertNothingLeftAt(databasePath: string, backupDirectory?: string): void {
  if (leftoversWithoutDatabase(databasePath))
    throw needsRecovery(DATABASE_STOP.leftoverFiles, databasePath, backupDirectory);
}

/**
 * The one way product code connects to a database: `openAttached` (rule R2, S on the name first), and for a writable
 * open, under that same S, the refusal of a file with an unfinished change (`assertNoUnfinishedChange`), before the
 * connection exists and so before the page cache setting, the one setting that reads the schema and so would apply a
 * hot journal: one S per connection. A new database is a file made first
 * (`createDatabaseFile`, `wx` in a private staging directory) and opened afterwards, so SQLite never makes one here where
 * a file was expected and has gone (a moved or deleted database, a journal left without its file).
 */
export function openDatabaseConnection(path: string, options: DatabaseConnectionOptions = {}): DatabaseSync {
  if (options.readOnly === true) return openAttached(path, options);
  return openAttached(path, options, (look) => assertNoUnfinishedChange(look, path, options.backupDirectory));
}

export function assertDatabaseSchemaVersion(db: DatabaseSync, expectedSchemaVersion: number): void {
  const appliedVersions = getAppliedSchemaVersions(db);
  const actualSchemaVersion = Math.max(0, ...appliedVersions);
  if (actualSchemaVersion !== expectedSchemaVersion) throw new DatabaseSchemaChangedError();
}
