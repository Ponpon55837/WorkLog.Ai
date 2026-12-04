import { DatabaseSync } from "node:sqlite";

/*
 * The one module that constructs SQLite connections to a file (#672). A writable connection is configured here, before
 * anything else runs on it, so the WAL size limit and the other connection settings cannot be skipped; every other
 * product module imports `DatabaseSync` as a type only, which tests/storage/sqlite-connection-boundary.test.ts checks.
 */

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
  /** Replaces the 5 s wait, for a connection that must learn at once that the file is in use; 0 means no wait. */
  busyTimeoutMs?: number;
  cacheSizeKib?: number;
}

/**
 * The page cache is malloc memory that stays resident after close, so a read-once connection passes a smaller one.
 * The busy timeout comes first: `cache_size` reads the schema, so it waits on another connection's exclusive lock, and
 * it must wait only as long as the caller asked.
 */
export function configureWorkIntelligenceDatabaseConnection(
  db: DatabaseSync,
  cacheSizeKib = DEFAULT_CACHE_SIZE_KIB,
  busyTimeoutMs = DEFAULT_BUSY_TIMEOUT_MS,
): void {
  db.exec(
    `PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}; PRAGMA foreign_keys = ON; PRAGMA cache_size = -${Math.trunc(cacheSizeKib)}; PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};`,
  );
}

/** A read-only connection is returned as opened; a writable one is configured before it is returned. */
export function openDatabaseConnection(path: string, options: DatabaseConnectionOptions = {}): DatabaseSync {
  if (options.readOnly) return new DatabaseSync(path, { readOnly: true });
  const db = new DatabaseSync(path);
  try {
    configureWorkIntelligenceDatabaseConnection(db, options.cacheSizeKib, options.busyTimeoutMs);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
