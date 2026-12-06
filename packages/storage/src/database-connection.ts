import { DatabaseSync } from "node:sqlite";
import { MINIMUM_NODE_VERSION } from "@work-intelligence/shared";
import { satisfiesNodeRange } from "../../../scripts/standalone/node-range.mjs";
import { getAppliedSchemaVersions } from "./schema-migrations.js";

/*
 * What a connection to an existing database needs without upgrading it: the one factory that constructs SQLite
 * connections to a file, its settings, the version check and the error type. A writable connection is configured here,
 * before anything else runs on it, so the WAL size limit and the other connection settings cannot be skipped; every
 * other product module imports `DatabaseSync` as a type only, which tests/storage/sqlite-connection-boundary.test.ts
 * checks (#672). Kept apart from `database-initialization.ts`, whose upgrade carries the stored time hashes and so
 * imports the services that compute them, so a read-only worker (`backup-export-store.ts`) stays out of that import
 * graph.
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
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

/*
 * After a checkpoint has copied every frame back, the connection that starts the next write rewinds the WAL and, at
 * that commit, truncates the file to this size; without it the file keeps the size of the largest transaction until
 * the last connection closes (#672). It is a setting of the connection that rewinds, so every writable connection gets
 * it here. The value is at least the auto-checkpoint threshold (999 frames, 3.9 MiB) plus the largest routine
 * transaction measured on synthetic data (bench/wal-limit.bench.mjs; docs/architecture.md has the derivation).
 */
export const WAL_SIZE_LIMIT_BYTES = 16 * 1024 * 1024;

export interface DatabaseConnectionOptions {
  readOnly?: boolean;
  /**
   * Replaces a writable connection's 5 s wait, for one that must learn at once that the file is in use; 0 means no
   * wait. A read-only connection waits only when this is given.
   */
  busyTimeoutMs?: number;
  cacheSizeKib?: number;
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

/**
 * The page cache is malloc memory that stays resident after close, so a read-once connection passes a smaller one.
 * The busy timeout comes first: `cache_size` reads the schema, so it waits on another connection's exclusive lock, and
 * it must wait only as long as the caller asked. Each pragma runs as a prepared statement so a read probe counts it.
 */
export function configureWorkIntelligenceDatabaseConnection(
  db: DatabaseSync,
  cacheSizeKib = DEFAULT_CACHE_SIZE_KIB,
  busyTimeoutMs = DEFAULT_BUSY_TIMEOUT_MS,
): void {
  db.prepare(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`).run();
  db.prepare("PRAGMA foreign_keys = ON").run();
  db.prepare(`PRAGMA cache_size = -${Math.trunc(cacheSizeKib)}`).run();
}

/**
 * A writable connection is configured and given the WAL limit before it is returned; the limit is set here, not in
 * `configureWorkIntelligenceDatabaseConnection`, because a read-only connection never rewinds the WAL and the store
 * configures its read-only connections too. A read-only one opened here gets only the wait the caller names, if any.
 */
export function openDatabaseConnection(path: string, options: DatabaseConnectionOptions = {}): DatabaseSync {
  const db = options.readOnly ? new DatabaseSync(path, { readOnly: true }) : new DatabaseSync(path);
  try {
    if (!options.readOnly) {
      configureWorkIntelligenceDatabaseConnection(db, options.cacheSizeKib, options.busyTimeoutMs);
      db.prepare(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`).run();
    } else if (options.busyTimeoutMs !== undefined) {
      db.prepare(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(options.busyTimeoutMs))}`).run();
    }
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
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
