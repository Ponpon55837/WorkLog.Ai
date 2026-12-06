import * as nodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MINIMUM_NODE_VERSION } from "@work-intelligence/shared";
import { satisfiesNodeRange } from "../../../scripts/standalone/node-range.mjs";
import { getAppliedSchemaVersions } from "./schema-migrations.js";
import { isDatabaseBusyError } from "./sqlite-errors.js";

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

export const DEFAULT_CACHE_SIZE_KIB = 16_000;
export const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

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
  /** A writable connection's page cache is 16 MB unless given; a read-only connection sets one only when given. */
  cacheSizeKib?: number;
}

/** What a caller needs of the settled preflight's writer: the write lock, and nothing it could run a statement on. */
export interface WriteLock {
  /**
   * Takes the write lock (`BEGIN IMMEDIATE`), waiting up to the open's `attemptMs`; false while another holds it. Called
   * until it returns true and not after.
   */
  acquire(): boolean;
  /** Gives the lock back without writing (`ROLLBACK`) and closes the connection. */
  release(): void;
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

type UriPaths = Pick<typeof nodePath, "resolve" | "sep">;

/**
 * The `file:` URI SQLite opens for a path. `mode` is part of the name SQLite opens, so `rw` cannot create a file the
 * way a plain path does: a missing file answers SQLITE_CANTOPEN (14) and leaves the folder as it was. Built by hand,
 * not by `pathToFileURL`, which turns a Windows UNC path into a URI authority SQLite refuses: every segment is
 * percent-encoded (a name with `?`, `#`, `%` or `&` stays a name), a drive letter stays as SQLite's own examples write
 * it (`file:///C:/…`), a UNC path keeps its two leading slashes as part of the path (`file:////server/share/…`), and a
 * `\\?\` prefix is dropped because it is a Win32 escape, not part of the path SQLite resolves.
 * @internal test-only `paths` lets the Windows forms be checked on any platform.
 */
export function databaseFileUri(path: string, mode: "ro" | "rw", paths: UriPaths = nodePath): string {
  let absolute = paths.resolve(path);
  if (paths.sep === "\\") absolute = absolute.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
  const encoded = absolute
    .split(paths.sep)
    .map((segment, index) => (index === 0 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment)))
    .join("/");
  return `file:${encoded.startsWith("/") ? "//" : "///"}${encoded}?mode=${mode}`;
}

function waitMs(ms: number): number {
  return Math.max(0, Math.trunc(ms));
}

/**
 * The one way product code connects to a database: `":memory:"` as it is, anything else an existing file that is never
 * created here. A new database is a file made first (`prepareDatabaseFiles`, `wx`) and opened afterwards, so SQLite
 * never makes one here where a file was expected and has gone (a moved or deleted database, a journal left without its
 * file). That holds for this open only: opening the store's new empty file still lets SQLite discard a journal left
 * without its file, which #677's creation stops before the file is made. The wait and foreign keys are constructor
 * options, so the wait is in place before anything touches the file; a writable connection then gets the WAL limit,
 * which touches nothing, and its page cache, the one setting that reads the schema. A read-only connection gets only
 * what the caller names.
 */
export function openDatabaseConnection(path: string, options: DatabaseConnectionOptions = {}): DatabaseSync {
  const readOnly = options.readOnly === true;
  const busyTimeoutMs = options.busyTimeoutMs ?? (readOnly ? 0 : DEFAULT_BUSY_TIMEOUT_MS);
  // #677 joins here: before a writable connection exists, a read-only look refuses a file with an unfinished change.
  const db = new DatabaseSync(path === ":memory:" ? path : databaseFileUri(path, readOnly ? "ro" : "rw"), {
    readOnly,
    timeout: waitMs(busyTimeoutMs),
    enableForeignKeyConstraints: true,
  });
  try {
    if (!readOnly) db.prepare(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`).run();
    const cacheSizeKib = options.cacheSizeKib ?? (readOnly ? undefined : DEFAULT_CACHE_SIZE_KIB);
    if (cacheSizeKib !== undefined) db.prepare(`PRAGMA cache_size = -${Math.trunc(cacheSizeKib)}`).run();
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/**
 * The settled preflight's writer, and the only connection allowed to roll back a hot journal: the lock is all it
 * takes. It runs no statement until `acquire`, so opening it reads nothing, waits on nothing and leaves a hot journal
 * as it is; the journal is rolled back when `acquire` takes the lock. It opens only an existing file. No connection is
 * returned, so nothing that reads the schema can run on it. Throws when the file cannot be opened for writing.
 */
export function openWriteLock(path: string, attemptMs: number): WriteLock {
  const db = new DatabaseSync(databaseFileUri(path, "rw"), { timeout: waitMs(attemptMs) });
  let held = false;
  return {
    acquire: () => {
      try {
        db.exec("BEGIN IMMEDIATE");
      } catch (error) {
        if (isDatabaseBusyError(error)) return false;
        throw error;
      }
      held = true;
      return true;
    },
    release: () => {
      try {
        if (held) db.exec("ROLLBACK");
      } finally {
        held = false;
        db.close();
      }
    },
  };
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
