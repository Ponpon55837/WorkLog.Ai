/**
 * The files SQLite keeps beside a database, named by appending these to its path. The database and these are one set:
 * a rollback journal or a WAL is applied to whatever main file has its name, so every copy, restore and replacement
 * moves, clears or avoids all of them together. Kept apart from `database-path` so the App's renderer can read it
 * without Node's path module.
 */
export const SQLITE_SIDE_FILE_SUFFIXES = ["-journal", "-wal", "-shm"] as const;

/** A name that ends in a side file's suffix: a kept set that held only side files is reported by the first of them. */
export function isSideFileName(name: string): boolean {
  return SQLITE_SIDE_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}
