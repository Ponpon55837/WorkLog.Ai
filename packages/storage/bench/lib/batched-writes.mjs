import { walBytes } from "./wal-limit.mjs";

/** What one batch of a large file may write: enough rows for a commit to cost nothing beside them. */
export const BATCH_BYTES = 64 * 1024 * 1024;

/** The dirty pages a connection keeps in memory before it writes them to the WAL (https://sqlite.org/pragma.html#pragma_cache_size). */
function cacheBytes(database) {
  const size = Number(database.prepare("PRAGMA cache_size").get()?.cache_size);
  return size < 0 ? -size * 1024 : size * Number(database.prepare("PRAGMA page_size").get()?.page_size);
}

/**
 * Transactions of at most `batchBytes` and one unit, whatever the rows weigh in indexes and triggers. Each batch starts
 * on an empty WAL, so with w the WAL's size, C the page cache and u what the last unit wrote, a batch has written
 *
 *   at most w + C, and it ends at the first unit with w >= batchBytes - C  =>  batch < batchBytes + u
 *
 * Without `batchBytes` it is one transaction, and the WAL is left to SQLite. One stat of the WAL per unit.
 * @param {{ database: import("node:sqlite").DatabaseSync, databasePath: string, batchBytes?: number }} options
 */
export function batchedWrites({ database, databasePath, batchBytes = Infinity }) {
  const batched = batchBytes !== Infinity;
  const cache = cacheBytes(database);
  if (!(batchBytes >= 2 * cache)) throw new Error(`A batch takes at least ${2 * cache} bytes, twice the page cache.`);
  const fullAt = batchBytes - cache;
  const stats = { batches: 0, largestBatchBytes: 0 };

  const begin = () => database.exec("BEGIN");
  const commit = () => {
    database.exec("COMMIT");
    stats.batches += 1;
    stats.largestBatchBytes = Math.max(stats.largestBatchBytes, walBytes(databasePath));
    if (!batched) return;
    const emptied = database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (emptied?.busy !== 0) throw new Error("Another connection keeps the WAL of the file that is being generated.");
  };
  return {
    stats,
    begin,
    commit,
    /** Called after each unit: rows that belong together (a Session with its events). */
    written() {
      if (!batched || walBytes(databasePath) < fullAt) return;
      commit();
      begin();
    },
  };
}
