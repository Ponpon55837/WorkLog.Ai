import { DatabaseSync } from "node:sqlite";
import { bindsPositionalParameters, MINIMUM_NODE_VERSION } from "@work-intelligence/shared";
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
