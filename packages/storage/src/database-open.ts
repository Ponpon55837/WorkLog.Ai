import { accessSync, constants, lstatSync, readlinkSync } from "node:fs";
import * as nodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  isBackupFileName,
  KEPT_SET_MARK,
  NAME_LOCK_MARK,
  stagingDirectoryOwner,
} from "@work-intelligence/shared/database-path";
import { readFileIdentity, sameFileIdentity, type FileIdentityResult } from "@work-intelligence/shared/file-identity";
import { isDatabaseBusyError } from "./sqlite-errors.js";

/*
 * How a SQLite file is opened and how a database's name is locked (#659 M-r2): every `new DatabaseSync` of a file in
 * product code is in this module (tests/storage/sqlite-connection-boundary.test.ts). A leaf: node:fs, node:path,
 * node:sqlite, two leaf modules of `shared` and `sqlite-errors.ts`, so the plugin's hook that reads the database
 * (`finalize-reminder.ts`) bundles this and nothing of the backup or migration modules. What an open refuses
 * beforehand (an unfinished change, the version) is `database-connection.ts`'s.
 *
 * The name lock is a readers-writer lock implemented by the operating system's file lock on `lock(p)`, an empty SQLite
 * file, taken through SQLite (Node has no other file lock). X (exclusive, `BEGIN EXCLUSIVE`) is held while a database
 * file appears at or leaves a name, or its side files are moved or removed: a restore's swap, a creation's publish, a
 * removal (rule M). S (shared, a read transaction left open) is held for its life by a connection that has nothing
 * else keeping the name from being swapped under it (rule U). S–S share; X excludes both. Both end with the process.
 */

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
   * wait. A read-only connection waits only when this is given. Rule U's shared hold waits as long.
   */
  busyTimeoutMs?: number;
  /** A writable connection's page cache is 16 MB unless given; a read-only connection sets one only when given. */
  cacheSizeKib?: number;
  /** Only names the backups folder in a `DATABASE_NEEDS_RECOVERY` message; the default is the database's own. */
  backupDirectory?: string;
}

/** What a caller needs of the settled preflight's writer: the write lock, and nothing it could run a statement on. */
export interface WriteLock {
  /**
   * Takes the write lock, waiting up to the open's `attemptMs`; false while another holds it. Called until it returns
   * true and not after.
   */
  acquire(): boolean;
  /** Gives the lock back without writing (`ROLLBACK`) and closes the connection. */
  release(): void;
}

type UriPaths = Pick<typeof nodePath, "resolve" | "sep">;

/** The names this process holds X on, by `databaseName`: rule U is implied for a file of a held name. */
const heldNames = new Set<string>();

/**
 * The `file:` URI SQLite opens for a path. `mode` is part of the name SQLite opens, so `rw` cannot create a file the
 * way a plain path does: a missing file answers SQLITE_CANTOPEN (14) and leaves the folder as it was; `rwc`, which
 * creates, is the name lock's alone. Built by hand, not by `pathToFileURL`, which turns a Windows UNC path into a URI
 * authority SQLite refuses: every segment is percent-encoded (a name with `?`, `#`, `%` or `&` stays a name), a drive
 * letter stays as SQLite's own examples write it (`file:///C:/…`), a UNC path keeps its two leading slashes as part of
 * the path (`file:////server/share/…`), and a `\\?\` prefix is dropped because it is a Win32 escape, not part of the
 * path SQLite resolves.
 * @internal test-only `paths` lets the Windows forms be checked on any platform.
 */
export function databaseFileUri(path: string, mode: "ro" | "rw" | "rwc", paths: UriPaths = nodePath): string {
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
 * T(p), the name a database path stands for: T(p) = p when p is not a symbolic link or nothing is there, else
 * T(resolve(dirname(p), readlink(p))); p is resolved first. A closed form of the last component's link chain that
 * does not need the file to exist, so it answers the same while the database file is away from its name, which is when
 * the lock matters (`realpath` would not). A link seen twice is ELOOP. Aliases in the folder part (a linked folder, a
 * relative path, letter case on a case-insensitive volume) need nothing here: the operating system resolves them to the
 * same lock file. A hard link to the database file is not an alias SQLite supports (each name has its own side files).
 */
export function databaseName(path: string): string {
  const seen = new Set<string>();
  let name = nodePath.resolve(path);
  for (;;) {
    let link: string;
    try {
      if (!lstatSync(name).isSymbolicLink()) return name;
      link = readlinkSync(name);
    } catch {
      return name;
    }
    if (seen.has(name)) throw Object.assign(new Error(`Too many symbolic links at ${path}`), { code: "ELOOP" });
    seen.add(name);
    name = nodePath.resolve(nodePath.dirname(name), link);
  }
}

/** lock(p) = T(p) + ".name-lock". */
export function nameLockPath(path: string): string {
  return `${databaseName(path)}${NAME_LOCK_MARK}`;
}

/**
 * The settings every connection gets, and its first read of the file (`attach`): the wait and foreign keys are
 * constructor options, so the wait is in place before anything touches the file; a writable connection then gets the WAL
 * limit, which touches nothing, and its page cache, which reads the schema; a read-only connection gets only what the
 * caller names and then reads the header page (`PRAGMA schema_version`, 0.1 ms; a read of sqlite_master parses every
 * table and trigger, about 7 ms). A failure closes the connection and goes up unchanged.
 */
function connect(path: string, options: DatabaseConnectionOptions): DatabaseSync {
  const readOnly = options.readOnly === true;
  const db = new DatabaseSync(path === ":memory:" ? path : databaseFileUri(path, readOnly ? "ro" : "rw"), {
    readOnly,
    timeout: waitMs(connectionWaitMs(options)),
    enableForeignKeyConstraints: true,
  });
  try {
    if (!readOnly) db.prepare(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`).run();
    const cacheSizeKib = options.cacheSizeKib ?? (readOnly ? undefined : DEFAULT_CACHE_SIZE_KIB);
    if (cacheSizeKib !== undefined) db.prepare(`PRAGMA cache_size = -${Math.trunc(cacheSizeKib)}`).run();
    if (readOnly && path !== ":memory:") db.prepare("PRAGMA schema_version").get();
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

function connectionWaitMs(options: DatabaseConnectionOptions): number {
  return options.busyTimeoutMs ?? (options.readOnly === true ? 0 : DEFAULT_BUSY_TIMEOUT_MS);
}

/**
 * Whether another file took `path` between the two readings: both have a file id and they differ, or the second finds
 * nothing there. A file system without file ids (`fileId` null) cannot tell, so it counts as the same file, as
 * `preflightDatabase` counts it; `sameFileIdentity` answers false there and so cannot be negated here.
 */
function replacedBetween(before: FileIdentityResult, after: FileIdentityResult): boolean {
  if (!before.ok) return false;
  if (!after.ok) return true;
  return (
    before.identity.fileId !== null &&
    after.identity.fileId !== null &&
    !sameFileIdentity(before.identity, after.identity)
  );
}

/**
 * A file no product process puts another file in place of while it is open, so rule U has nothing to guard; each
 * condition is checked, none is the caller's word:
 * - in this process's own staging directory (`stagingDirectoryOwner` is this pid): a private 0700 directory under a
 *   random name, which no other process knows and only this one removes while it runs;
 * - the name this process holds X on, or one of that name's kept sets (`<name>.replaced-…`): X excludes every swap;
 * - a backup file (`isBackupFileName`): written once under a fresh name by a no-clobber publish and only ever removed by
 *   pruning, never replaced (a database configured at a backup's name is outside this, docs/architecture.md).
 */
function isStableFile(path: string): boolean {
  const file = nodePath.resolve(path);
  if (stagingDirectoryOwner(nodePath.basename(nodePath.dirname(file))) === process.pid) return true;
  for (const name of heldNames) if (file === name || file.startsWith(`${name}${KEPT_SET_MARK}`)) return true;
  return isBackupFileName(nodePath.basename(file));
}

/**
 * Whether the folder is on a file system mounted read-only (`access(W_OK)` answers EROFS): nothing can create, rename or
 * remove a file in it through this path. A folder that is only not writable to this user (EACCES) is not this.
 */
function onReadOnlyFileSystem(directory: string): boolean {
  try {
    accessSync(directory, constants.W_OK);
    return false;
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === "EROFS";
  }
}

/** The longest busy wait one SQLite call is given inside `untilDeadline`. */
const BUSY_SLICE_MS = 100;

/**
 * `attempt(timeoutMs)` until it returns a value or the monotonic deadline passes; `undefined` stands for busy. SQLite's
 * busy handler adds up its own nominal sleeps, not the clock, so one busy_timeout of T can run well past T where sleeps
 * run long (a macOS runner waited 9.4 s on a 5 s timeout). Bounded retry against a deadline: each call gets
 * min(BUSY_SLICE_MS, max(0, D − now)) and the clock decides whether to call again, so the overrun is at most one
 * slice's inflation. Cost: at most ⌈T / BUSY_SLICE_MS⌉ + 1 calls.
 */
function untilDeadline<T>(deadline: number, attempt: (timeoutMs: number) => T | undefined): T | undefined {
  for (;;) {
    const result = attempt(Math.min(BUSY_SLICE_MS, waitMs(deadline - performance.now())));
    if (result !== undefined || performance.now() >= deadline) return result;
  }
}

/** The lock database of a name: made by SQLite (`rwc`), never by `fs`; journal in memory, so nothing beside it. */
function lockDatabase(lock: string, attemptMs: number): DatabaseSync {
  const db = new DatabaseSync(databaseFileUri(lock, "rwc"), { timeout: waitMs(attemptMs) });
  try {
    db.exec("PRAGMA journal_mode = MEMORY");
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/**
 * S on `lock(path)` until the returned connection closes; busy while X is held past `attemptMs`. `undefined` only when
 * the lock file does not exist and its folder is on a read-only file system: no product process can take X there (X
 * needs the file, and nothing can make it), so there is nothing to hold. Any other failure to make or open the lock
 * file goes up as it is: a reader is never handed over without the hold it needs.
 */
function shareDatabaseName(path: string, attemptMs: number): DatabaseSync | undefined {
  const lock = nameLockPath(path);
  if (!lstatSync(lock, { throwIfNoEntry: false }) && onReadOnlyFileSystem(nodePath.dirname(lock))) return undefined;
  const db = lockDatabase(lock, attemptMs);
  try {
    db.exec("BEGIN; SELECT count(*) FROM sqlite_master");
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/**
 * Rule U: whether a connection must hold S for its life. A connection attached in WAL mode holds SQLite's shared lock
 * on the database file for life, which a restore's in-use look sees, so it needs nothing more. One on a file in
 * rollback-journal mode holds no lock between transactions, so nothing would keep a restore from swapping the file
 * under it: a writable one would write the old file's pages into the new file, a read-only one would read the old file
 * or a mixture. It holds S, unless its file is stable (`isStableFile`).
 */
function needsShare(db: DatabaseSync, path: string): boolean {
  const mode = (db.prepare("PRAGMA journal_mode").get() as { journal_mode?: unknown } | undefined)?.journal_mode;
  return String(mode).toLowerCase() !== "wal" && !isStableFile(path);
}

function closingBoth(db: DatabaseSync, share: DatabaseSync): DatabaseSync {
  const close = db.close.bind(db);
  db.close = () => {
    try {
      close();
    } finally {
      share.close();
    }
  };
  return db;
}

/**
 * How every product connection to a file is made (`openDatabaseConnection` adds the refusals before a writable open):
 * `":memory:"` as it is, anything else an existing file never created here.
 *
 * Rule I5: a connection is handed over only attached to the file at `path`. SQLite holds the file it opened by
 * descriptor but finds "-wal" by the path, at the connection's first read; a connection opened before a restore moved
 * the file and first used after the restore published another one would read the old file's pages through the new
 * file's WAL, and write into it. So `connect` reads once, and the file at `path` must be the same before the open and
 * after that read; another file there means a restore published meanwhile, and the open starts again, also when that
 * read failed (a read through the other file's WAL fails as that mixture reads). Optimistic read, then validate and
 * retry: two `realpath` and two `stat` calls more per open, and a read-only one a header read; it runs once plus once
 * per restore published during it. A file system without file ids is not compared (`replacedBetween`).
 *
 * Rule U (`needsShare`): S is taken after the first read and before the identity is compared, so once the comparison
 * passes nothing can take the name from the connection until it closes, which closes S too.
 */
export function openAttached(path: string, options: DatabaseConnectionOptions = {}): DatabaseSync {
  if (path === ":memory:") return connect(path, options);
  for (;;) {
    const before = readFileIdentity(path);
    let db: DatabaseSync;
    try {
      db = connect(path, options);
    } catch (error) {
      if (replacedBetween(before, readFileIdentity(path))) continue;
      throw error;
    }
    let share: DatabaseSync | undefined;
    try {
      if (needsShare(db, path)) share = shareDatabaseName(path, connectionWaitMs(options));
    } catch (error) {
      db.close();
      throw error;
    }
    if (!replacedBetween(before, readFileIdentity(path))) return share ? closingBoth(db, share) : db;
    share?.close();
    db.close();
  }
}

/** The one implementation of a write lock on a connection: `begin` is the only thing that differs between X and the preflight's. */
function writeLock(db: DatabaseSync, begin: "BEGIN IMMEDIATE" | "BEGIN EXCLUSIVE"): WriteLock {
  let held = false;
  return {
    acquire: () => {
      try {
        db.exec(begin);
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

/**
 * The settled preflight's writer, and the only connection allowed to roll back a hot journal: the lock is all it
 * takes. It runs no statement until `acquire`, so opening it reads nothing, waits on nothing and leaves a hot journal
 * as it is; the journal is rolled back when `acquire` takes the lock. It opens only an existing file. No connection is
 * returned, so nothing that reads the schema can run on it. Throws when the file cannot be opened for writing. It is
 * not attached before the lock (rule I5 reads first, which would meet the hot journal), so the file it holds is
 * compared with the path by its caller, `preflightDatabase`, once the lock is taken.
 */
export function openWriteLock(path: string, attemptMs: number): WriteLock {
  return writeLock(new DatabaseSync(databaseFileUri(path, "rw"), { timeout: waitMs(attemptMs) }), "BEGIN IMMEDIATE");
}

/**
 * X on the name of `databasePath` while `run` runs: `{ done }` with what it returned, or `undefined` when the name is
 * still held (X, or S by a connection under rule U) at the deadline. One deadline D = now + attemptMs on the monotonic
 * clock covers opening the lock file, its journal setting and the wait for the lock, each run through `untilDeadline`.
 * `BEGIN EXCLUSIVE`, not IMMEDIATE: RESERVED coexists with SHARED and so would not exclude S. Any failure that is not
 * busy (permissions, a full disk, I/O) goes up as it is.
 */
export function holdDatabaseName<T>(databasePath: string, attemptMs: number, run: () => T): { done: T } | undefined {
  const deadline = performance.now() + waitMs(attemptMs);
  const name = databaseName(databasePath);
  const db = untilDeadline(deadline, (timeoutMs) => {
    try {
      return lockDatabase(`${name}${NAME_LOCK_MARK}`, timeoutMs);
    } catch (error) {
      if (isDatabaseBusyError(error)) return undefined;
      throw error;
    }
  });
  if (!db) return undefined;
  const lock = writeLock(db, "BEGIN EXCLUSIVE");
  try {
    const acquired = untilDeadline(deadline, (timeoutMs) => {
      db.exec(`PRAGMA busy_timeout = ${timeoutMs}`);
      return lock.acquire() || undefined;
    });
    if (!acquired) return undefined;
    heldNames.add(name);
    try {
      return { done: run() };
    } finally {
      heldNames.delete(name);
    }
  } finally {
    lock.release();
  }
}
