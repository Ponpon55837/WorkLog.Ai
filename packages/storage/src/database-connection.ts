import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { UpgradeStop } from "@work-intelligence/schema";
import { commandName, MINIMUM_NODE_VERSION } from "@work-intelligence/shared";
import { leftoversWithoutDatabase } from "@work-intelligence/shared/database-path";
import { satisfiesNodeRange } from "../../../scripts/standalone/node-range.mjs";
import { defaultBackupDirectory, listDatabaseBackups } from "./backup.js";
import { getAppliedSchemaVersions } from "./schema-migrations.js";

/*
 * What a connection to an existing database needs without upgrading it: its settings, the version check and the error
 * type. Kept apart from `database-initialization.ts`, whose upgrade carries the stored time hashes and so imports the
 * services that compute them, so a read-only worker (`backup-export-store.ts`) stays out of that import graph.
 */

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
  | "DATABASE_UPGRADE_UNCONFIRMED"
  | "DATABASE_FILE_MISSING"
  | "DATABASE_NEEDS_RECOVERY"
  | "NODE_SQLITE_UNSUPPORTED";

export class DatabaseInitializationError extends Error {
  /**
   * What became of the file, set by the upgrade entry (`initializeWorkIntelligenceDatabase`) when it stopped an upgrade
   * that was pending or refused one at its checks; an open that needed no upgrade fails without it.
   */
  public readonly upgrade?: UpgradeStop;

  public constructor(
    public readonly code: DatabaseInitializationErrorCode,
    message: string,
    options?: ErrorOptions & { upgrade?: UpgradeStop },
  ) {
    super(message, options);
    this.name = "DatabaseInitializationError";
    if (options?.upgrade) this.upgrade = options.upgrade;
  }
}

const DEFAULT_CACHE_SIZE_KIB = 16_000;
/** Extended code: a read-only connection met a hot rollback journal it may not undo. */
const SQLITE_READONLY_ROLLBACK = 776;

const UNFINISHED_CHANGE_MESSAGE =
  "資料庫旁有一筆沒有完成的變更（檔名結尾是「-journal」的檔案），無法確認它屬於這個資料庫，所以 Work Intelligence 沒有以寫入方式開啟它，也沒有寫入任何東西。請開啟桌面 App，依「狀態」分頁「資料庫」卡片的說明按「撤銷沒有完成的變更」或「從備份還原」；沒有 App 時，用命令列的 db:restore 從備份還原（目前的檔案會原樣改名保留）。";
const LEFTOVER_FILES_MESSAGE =
  "資料庫的位置沒有資料庫檔案，旁邊卻留著它的「-journal」等檔案，或還原時改名保留的檔案（名稱含「.replaced-」或「.restoring」）。在這裡建立新的資料庫會讓 SQLite 刪除或套用那些檔案，或占住還原要放回的位置，所以 Work Intelligence 沒有建立。請開啟桌面 App 按「從備份還原」，或用命令列的 db:restore 從備份還原（殘留的檔案會原樣改名保留）。";

/** The newest pre-upgrade backup, named with the command that restores it, for a stop the App may not be there to undo. */
function restoreHint(databasePath: string, backupDirectory: string | undefined): string {
  const directory = backupDirectory ?? defaultBackupDirectory(databasePath);
  const newest = listDatabaseBackups(databasePath, directory).find((backup) => backup.kind === "migration");
  if (!newest) return "";
  const path = join(directory, newest.fileName);
  return `最新的更新前備份是「${path}」；還原它的指令：${commandName("db:restore")} "${path}"`;
}

function needsRecovery(message: string, databasePath: string, backupDirectory: string | undefined) {
  const hint = restoreHint(databasePath, backupDirectory);
  return new DatabaseInitializationError("DATABASE_NEEDS_RECOVERY", hint ? `${message}${hint}。` : message);
}

/**
 * The rule every writer follows except the desktop App's undo (its settled preflight): a writable connection makes
 * SQLite apply a hot rollback journal beside the file, and nothing can tell whether that journal belongs to this file.
 * So SQLite decides, on a read-only look first: a hot journal (776) stops the open with `DATABASE_NEEDS_RECOVERY` and
 * nothing written. A journal SQLite does not count as hot (beside an empty file, or with nothing recorded in it, as a
 * new database's first write leaves while it runs or when it is cut off) is not a stop: the writable open waits for a
 * live writer's lock, or SQLite discards it. With no database file at all, the files left at its name stop it too
 * (`leftoversWithoutDatabase`), since a new file would take them over. Any other failure of the look is left to the
 * writable open, which reports it as before. A write cut off in WAL mode leaves no "-journal", so this stops only a file
 * still in rollback-journal mode (a 1.7 file whose upgrade was cut off) or one a program other than Work Intelligence
 * was writing.
 */
export function assertNoUnfinishedChange(databasePath: string, backupDirectory?: string): void {
  if (databasePath === ":memory:") return;
  if (leftoversWithoutDatabase(databasePath)) {
    throw needsRecovery(LEFTOVER_FILES_MESSAGE, databasePath, backupDirectory);
  }
  let reader: DatabaseSync | undefined;
  try {
    reader = new DatabaseSync(databasePath, { readOnly: true });
    // Reads the header page under a shared lock, where SQLite checks for a hot journal, without parsing the schema
    // (0.1 ms here; a read of sqlite_master parses every table and trigger, about 7 ms).
    reader.prepare("PRAGMA schema_version").get();
  } catch (error) {
    if ((error as { errcode?: unknown } | null)?.errcode === SQLITE_READONLY_ROLLBACK) {
      throw needsRecovery(UNFINISHED_CHANGE_MESSAGE, databasePath, backupDirectory);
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
 * The Node.js minimum. A comparison of `process.versions.node` with nothing on disk to read, so it runs before any side
 * effect, at the two places every database access starts: the `WorkIntelligenceStore` constructor (the MCP server, also
 * through the plugin's launcher and `.mcpb`; the API server, `pnpm start`, the background service; the desktop backend)
 * and the checkout's `db:*`, `track` and `usage:report` command dispatch, before any command runs. A refused open
 * creates no folder, file or sidecar. Code that opens `node:sqlite` past neither is the backup worker, which the
 * checked API server forks on its own Node.js; the desktop backend's restore, maintenance, preflight and copy, on the
 * Node.js the App bundles; and read-only opens (inspection, finalize-reminder). The MCP server reports it on each tool
 * call rather than exiting. The comparison is the one `engines.node` is checked with by bootstrap, the standalone
 * launcher and doctor. At the minimum every `node:sqlite` capability the store uses is present (`?NNN` binding from
 * 24.7.0, the WAL-reset-fixed SQLite 3.54.1), so the version is checked, not each capability.
 */
export function assertNodeSqliteSupported(): void {
  const nodeVersion = process.versions.node;
  if (satisfiesNodeRange(`>=${MINIMUM_NODE_VERSION}`, nodeVersion)) return;
  throw new DatabaseInitializationError(
    "NODE_SQLITE_UNSUPPORTED",
    `目前的 Node.js ${nodeVersion} 低於 Work Intelligence 需要的版本；需要 Node.js ${MINIMUM_NODE_VERSION} 以上，請升級後再啟動。`,
  );
}

/** The page cache is malloc memory that stays resident after close, so a read-once connection passes a smaller one. */
export function configureWorkIntelligenceDatabaseConnection(
  db: DatabaseSync,
  cacheSizeKib = DEFAULT_CACHE_SIZE_KIB,
): void {
  db.prepare("PRAGMA foreign_keys = ON").run();
  db.prepare("PRAGMA busy_timeout = 5000").run();
  db.prepare(`PRAGMA cache_size = -${Math.trunc(cacheSizeKib)}`).run();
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
