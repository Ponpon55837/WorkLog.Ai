import * as nodePath from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { UpgradeStop } from "@work-intelligence/schema";
import { commandName, MINIMUM_NODE_VERSION } from "@work-intelligence/shared";
import { STANDALONE } from "@work-intelligence/shared/database-location";
import { leftoversWithoutDatabase } from "@work-intelligence/shared/database-path";
import { satisfiesNodeRange } from "../../../scripts/standalone/node-range.mjs";
import { defaultBackupDirectory, listDatabaseBackups } from "./backup.js";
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

export type DatabaseInitializationErrorCode =
  | "DATABASE_SCHEMA_VERSION_TOO_NEW"
  | "DATABASE_SCHEMA_VERSION_INVALID"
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

/** Extended code: a read-only connection met a hot rollback journal it may not undo. */
const SQLITE_READONLY_ROLLBACK = 776;

const UNFINISHED_CHANGE_MESSAGE =
  "資料庫旁有一筆沒有完成的變更（檔名結尾是「-journal」的檔案），無法確認它屬於這個資料庫，所以 Work Intelligence 沒有以寫入方式開啟它，也沒有寫入任何東西。請開啟桌面 App，依「狀態」分頁「資料庫」卡片的說明按「撤銷沒有完成的變更」或「從備份還原」；還原時目前的檔案會原樣改名保留。";
const LEFTOVER_FILES_MESSAGE =
  "資料庫的位置沒有資料庫檔案，旁邊卻留著它的「-journal」等檔案，或還原時改名保留的檔案（名稱含「.replaced-」），或舊版還原留下的暫存檔（名稱含「.restoring」）。在這裡建立新的資料庫會讓 SQLite 刪除或套用那些檔案，或占住還原要放回的位置，所以 Work Intelligence 沒有建立。要找回資料時，請開啟桌面 App 按「從備份還原」（殘留的檔案會原樣改名保留）；確定不需要那些檔案、要從空的資料庫重新開始時，可以自己把它們移到別的資料夾（Agent 不會替你移動）。";

/**
 * How to restore without the App, as prose: `db:restore` has no option that picks the database, so it restores the one
 * WORK_INTELLIGENCE_DB names, which an Agent's MCP settings may set while the terminal does not. A plugin or `.mcpb`
 * install is built like the standalone package but has no command line.
 */
function restoreWithoutApp(): string {
  const restore = commandName("db:restore");
  const where = STANDALONE
    ? `執行 ${restore}，後面接要還原的備份檔路徑`
    : `在 Work Intelligence checkout 的根目錄執行 ${restore}，後面接要還原的備份檔路徑`;
  const plugin = STANDALONE ? "只安裝 plugin 或 .mcpb 時沒有這個命令列，請用桌面 App。" : "";
  return `沒有桌面 App 時，關閉開著 Work Intelligence MCP 的 Agent 對話，${where}。db:restore 沒有選擇資料庫的選項，它還原的是環境變數 WORK_INTELLIGENCE_DB 指向的資料庫，沒有設定時是預設位置的資料庫，不一定是這一個；所以執行前要把 WORK_INTELLIGENCE_DB 設成上面「停下的資料庫」的完整路徑。${commandName("db:backups")} 在同樣的設定下列出其他備份。${plugin}`;
}

/**
 * The stopped database and the newest pre-upgrade backup, each on a line of its own with nothing after it, then how to
 * restore. Data, not a command: a composed command line would be rewritten by the shell (`$`, `%`, backquotes) and
 * pick up the punctuation after it when copied. Reading the backups folder never decides the stop: a folder that
 * cannot be listed only leaves the backup line out.
 */
function recoveryDetails(databasePath: string, backupDirectory: string | undefined): string {
  const directory = backupDirectory ?? defaultBackupDirectory(databasePath);
  let newest: string | undefined;
  try {
    const backup = listDatabaseBackups(databasePath, directory).find((entry) => entry.kind === "migration");
    if (backup) newest = nodePath.resolve(directory, backup.fileName);
  } catch {
    newest = undefined;
  }
  return [
    "停下的資料庫：",
    nodePath.resolve(databasePath),
    ...(newest ? ["最新的更新前備份：", newest] : []),
    restoreWithoutApp(),
  ].join("\n");
}

function needsRecovery(message: string, databasePath: string, backupDirectory: string | undefined) {
  return new DatabaseInitializationError(
    "DATABASE_NEEDS_RECOVERY",
    `${message}\n${recoveryDetails(databasePath, backupDirectory)}`,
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
 * The precondition of making a database at a name: no files left there without it (`leftoversWithoutDatabase`). A new
 * file would let SQLite delete or apply a leftover "-journal", or take the place a restore is filling. Checked by the
 * one thing that makes a database (`createDatabaseFile`), so no caller has to remember it.
 */
export function assertNothingLeftAt(databasePath: string, backupDirectory?: string): void {
  if (leftoversWithoutDatabase(databasePath))
    throw needsRecovery(LEFTOVER_FILES_MESSAGE, databasePath, backupDirectory);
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
