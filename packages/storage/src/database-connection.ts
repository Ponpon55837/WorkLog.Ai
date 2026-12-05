import { DatabaseSync } from "node:sqlite";
import { MINIMUM_NODE_VERSION } from "@work-intelligence/shared";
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

const DEFAULT_CACHE_SIZE_KIB = 16_000;

/**
 * The Node.js minimum, enforced where every database open meets: each connection the store configures below (every
 * open mode, initialize, the backup-export store) and the stored-time repair. So the MCP server (also through the
 * plugin's launcher and `.mcpb`), the API server, `pnpm start`, the background service and the desktop backend refuse
 * a Node.js below `MINIMUM_NODE_VERSION`; the MCP server reports it on each tool call rather than exiting. The
 * comparison is the one `engines.node` is checked with by bootstrap, the standalone launcher and doctor. At the
 * minimum every `node:sqlite` capability the store uses is present (`?NNN` binding from 24.7.0, the WAL-reset-fixed
 * SQLite 3.54.1), so the version is checked, not each capability. Code that opens `node:sqlite` itself (redaction,
 * restore, preflight, inspection, copy, backup) does not pass through here.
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
  assertNodeSqliteSupported();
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
