import { existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { UpgradeStop } from "@work-intelligence/schema";
import { MINIMUM_NODE_VERSION } from "@work-intelligence/shared";
import { SQLITE_SIDE_FILE_SUFFIXES } from "@work-intelligence/shared/database-path";
import { satisfiesNodeRange } from "../../../scripts/standalone/node-range.mjs";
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
const LEFTOVER_SIDE_FILES_MESSAGE =
  "資料庫的位置沒有資料庫檔案（或是空檔），旁邊卻有殘留的「-journal」等檔案。以寫入方式開啟會讓 SQLite 刪除或套用它們，所以 Work Intelligence 沒有開啟，也沒有建立新的資料庫。請開啟桌面 App 按「從備份還原」，或用命令列的 db:restore（這些檔案會原樣改名保留）；確定不需要它們時，也可以先把它們移走再試。";

function fileSize(path: string): number | undefined {
  try {
    return statSync(path).size;
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === "ENOENT" ? 0 : undefined;
  }
}

/**
 * The rule every writer follows except the desktop App's undo (its settled preflight): a writable connection makes
 * SQLite apply a hot rollback journal beside the file, or delete one beside a missing or empty file, and nothing can
 * tell whether that journal belongs to this file. So a read-only look comes first. A hot journal (776), or side files
 * beside a missing or empty file, stop the open with `DATABASE_NEEDS_RECOVERY` and nothing written. Any other failure of
 * the look is left to the writable open, which reports it as before. The App's own database is in WAL mode, so a write
 * cut off there leaves no "-journal" and this never stops normal work.
 */
export function assertNoUnfinishedChange(databasePath: string): void {
  if (databasePath === ":memory:") return;
  const size = fileSize(databasePath);
  if (size === 0) {
    if (SQLITE_SIDE_FILE_SUFFIXES.some((suffix) => existsSync(`${databasePath}${suffix}`))) {
      throw new DatabaseInitializationError("DATABASE_NEEDS_RECOVERY", LEFTOVER_SIDE_FILES_MESSAGE);
    }
    return;
  }
  let reader: DatabaseSync | undefined;
  try {
    reader = new DatabaseSync(databasePath, { readOnly: true });
    // Reads the header page under a shared lock, where SQLite checks for a hot journal, without parsing the schema
    // (0.1 ms here; a read of sqlite_master parses every table and trigger, about 7 ms).
    reader.prepare("PRAGMA schema_version").get();
  } catch (error) {
    if ((error as { errcode?: unknown } | null)?.errcode === SQLITE_READONLY_ROLLBACK) {
      throw new DatabaseInitializationError("DATABASE_NEEDS_RECOVERY", UNFINISHED_CHANGE_MESSAGE);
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
