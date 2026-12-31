import { accessSync, constants, lstatSync } from "node:fs";
import * as nodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type DatabaseName,
  databaseName,
  isBackupFileName,
  KEPT_SET_MARK,
  NAME_LOCK_MARK,
  isOwnStagingDirectory,
} from "@work-intelligence/shared/database-path";
import { registerSearchFold } from "./search-fold.js";
import { databaseUnavailableReason, isDatabaseBusyError } from "./sqlite-errors.js";

export { type DatabaseName, databaseName };

/*
 * How a SQLite file is opened and how a database's name is locked (#659 M-r2): every `new DatabaseSync` of a file in
 * product code is in this module (tests/storage/sqlite-connection-boundary.test.ts). A leaf: node:fs, node:path,
 * node:sqlite, leaf modules of `shared` and `core`, `sqlite-errors.ts` and `search-fold.ts`, so the hook that reads the database
 * (`finalize-reminder.ts`) bundles this and nothing of the backup or migration modules. What an open refuses
 * beforehand (an unfinished change, the version) is `database-connection.ts`'s.
 *
 * The name lock is a readers-writer lock (shared/exclusive locking) implemented by the operating system's file lock on
 * `lock(p)`, an empty SQLite file, taken through SQLite (Node has no other file lock). X (exclusive, `BEGIN EXCLUSIVE`)
 * is held while a database file appears at or leaves a name, or its side files are moved or removed: a restore's swap,
 * a creation's publish, a removal, an export's publish (rule M). S (shared, a read transaction left open) is held by
 * every product connection to a file that can be swapped, from before it first touches the file or a side file until
 * its main connection has closed (rule R2), whatever its journal mode and whether it writes. S–S share; X excludes
 * both, so X(n) ⇒ S_count(n) = 0 (rule R1) and X is the one answer to "is the name in use by the product". Both end
 * with the process.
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

/*
 * Every connection that can write zeroes what it frees, which narrows what deleted content stays until the file is
 * rewritten (`rewriteFile`). It is a setting of the connection, not of the file, and reads nothing. `FAST` is not enough:
 * it leaves whole pages that are put on the free list as they were.
 */
const ZERO_FREED_CONTENT = "PRAGMA secure_delete = ON";

export interface DatabaseConnectionOptions {
  readOnly?: boolean;
  /**
   * Replaces a writable connection's 5 s wait, for one that must learn at once that the file is in use; 0 means no
   * wait. A read-only connection waits only when this is given. Its shared hold (S) waits as long.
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

/** The name each connection to a swappable file was opened by, so that what the connection waits for can be asked. */
const connectionNames = new WeakMap<DatabaseSync, DatabaseName>();

/** The names this process holds X on: a file of a held name needs no S (E3), X is stronger. */
const heldNames = new Set<DatabaseName>();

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
 * The settings every connection gets, and its first read of the file (`attach`): the wait and foreign keys are
 * constructor options, so the wait is in place before anything touches the file; a writable connection then gets the WAL
 * limit, which touches nothing, its page cache, which reads the schema, and the zeroing of what it frees; a read-only connection
 * gets only what the caller names and then reads the header page (`PRAGMA schema_version`, 0.1 ms; a read of sqlite_master parses every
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
    registerSearchFold(db);
    if (!readOnly) db.prepare(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`).run();
    const cacheSizeKib = options.cacheSizeKib ?? (readOnly ? undefined : DEFAULT_CACHE_SIZE_KIB);
    if (cacheSizeKib !== undefined) db.prepare(`PRAGMA cache_size = -${Math.trunc(cacheSizeKib)}`).run();
    if (!readOnly && path !== ":memory:") db.prepare(ZERO_FREED_CONTENT).get();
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
 * A file no product process puts another file in place of while it is open, so S has nothing to guard; each condition
 * is checked on the name T(p), none is the caller's word:
 * - in this process's own staging directory (`isOwnStagingDirectory`): a private 0700 directory under a
 *   random name, which no other process knows and only this one removes while it runs;
 * - the name this process holds X on, or one of that name's kept sets (`<name>.replaced-…`): X excludes every swap;
 * - a backup file (`isBackupFileName`): written once under a fresh name by a no-clobber publish and only ever removed by
 *   pruning, never replaced (a database configured at a backup's name is outside this, docs/architecture.md).
 */
function isStableFile(file: DatabaseName): boolean {
  if (isOwnStagingDirectory(nodePath.basename(nodePath.dirname(file)))) return true;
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
    db.prepare("PRAGMA journal_mode = MEMORY").run();
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/**
 * S: a read transaction left open. Its read goes through `prepare()`, as all SQL but transaction control does, so a
 * work probe counts it.
 */
const SHARE = (lock: DatabaseSync): void => {
  lock.exec("BEGIN");
  lock.prepare("SELECT count(*) FROM sqlite_master").get();
};
/** The file's first plain table (not virtual, not a virtual table's shadow, not SQLite's own), if it has one. */
const PLAIN_TABLE = `SELECT name FROM pragma_table_list
  WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' LIMIT 1`;

/**
 * Rule W (general code, two statements): a lock taken for what it excludes counts as taken only once its holder has
 * shown, on the connection that holds it, that it holds the strength asked for. A file this user cannot write is opened
 * read-only without a word (`mode=rw` and `rwc` fall back; Windows' `winOpen` does the same), and on such a connection
 * `BEGIN IMMEDIATE` and `BEGIN EXCLUSIVE` succeed as read transactions: the lock asked for is not the lock held. Inside
 * the transaction just begun, this runs a statement that needs a write transaction, which a read-only connection is
 * refused with SQLite's own SQLITE_READONLY (8), whatever any other connection holds, so the answer is this connection's
 * own. The statement changes nothing, so it may run inside a transaction that commits (a write's own, #659 rule G):
 * a zero-row DELETE (`WHERE 0`) on a plain table the file has, found in the same transaction, so it exists when the
 * DELETE runs. SQLite opens the write transaction before it reads a row; no row matches, so no trigger fires, no page is
 * dirtied, the free pages stay free and COMMIT writes nothing (measured in rollback and WAL mode, and on a file in
 * incremental auto-vacuum mode with free pages). A file with no plain table (a name lock's lock file, a database not yet
 * written) holds no row to keep: there the statement rewrites the header's unchanged `user_version`, and the callers
 * that can meet such a file (the name lock, the restore's looks, the maintenance lock) end the transaction with
 * `ROLLBACK` or by closing, so it is not written either.
 * Why not the others: `PRAGMA incremental_vacuum` frees pages in an incremental auto-vacuum file, which a transaction
 * that commits would keep; `assertWritable`'s rewrite of `user_version` dirties the header page on every file, so a
 * rollback-journal file gets a journal beside it while the lock is held, which a process stopped there leaves behind
 * (#677: a look leaves nothing); `access(W_OK)` predicts for the real user, it does not answer for this connection.
 * Cost: two prepared statements per lock.
 */
export function assertWriteLock(db: DatabaseSync): void {
  const table = db.prepare(PLAIN_TABLE).get() as { name: string } | undefined;
  if (table) {
    db.prepare(`DELETE FROM main."${table.name.replaceAll('"', '""')}" WHERE 0`).run();
    return;
  }
  const { user_version: userVersion } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  db.prepare(`PRAGMA user_version = ${Number(userVersion)}`).run();
}

/**
 * X: `BEGIN EXCLUSIVE` (not IMMEDIATE: RESERVED coexists with SHARED and so would not exclude S), shown to be held (rule
 * W). On a lock file this user cannot write it is refused with SQLITE_READONLY, never taken as a shared lock.
 */
const EXCLUDE = (lock: DatabaseSync): void => {
  lock.exec("BEGIN EXCLUSIVE");
  assertWriteLock(lock);
};

/**
 * U, the announcement of a long write (`long-write.ts`): RESERVED on the same file, which coexists with every S and
 * excludes another U. Shown to be held (rule W), and the operating system takes it back when its holder dies.
 */
const ANNOUNCE = (lock: DatabaseSync): void => {
  lock.exec("BEGIN IMMEDIATE");
  assertWriteLock(lock);
};

/**
 * The name lock of `name` (T(p)) in one mode, on lock(p) = T(p) + ".name-lock", held by the returned connection until it
 * closes (`SHARE`, `EXCLUDE`, `ANNOUNCE`).
 * All are taken by this one function against one deadline D = now + attemptMs on the monotonic clock, which covers
 * opening the lock file, its journal setting and the wait for the lock, each run through `untilDeadline`; at D the last
 * busy error SQLite gave goes up as it is. Any failure that is not busy (permissions, a full disk, I/O) goes up at once.
 */
function lockName(name: DatabaseName, attemptMs: number, begin: typeof SHARE): DatabaseSync {
  const deadline = performance.now() + waitMs(attemptMs);
  let busy: unknown;
  const whenBusy = (error: unknown): undefined => {
    if (!isDatabaseBusyError(error)) throw error;
    busy = error;
    return undefined;
  };
  const db = untilDeadline(deadline, (timeoutMs) => {
    try {
      return lockDatabase(`${name}${NAME_LOCK_MARK}`, timeoutMs);
    } catch (error) {
      return whenBusy(error);
    }
  });
  if (!db) throw busy;
  try {
    const taken = untilDeadline(deadline, (timeoutMs) => {
      db.prepare(`PRAGMA busy_timeout = ${timeoutMs}`).run();
      try {
        begin(db);
        return true;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        return whenBusy(error);
      }
    });
    if (!taken) throw busy;
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/**
 * S on the name of `path` until the returned connection closes (rule R2); SQLite's busy error while X is held past
 * `attemptMs`. `undefined`, holding nothing, only for a stable file (`isStableFile`, E2–E4) or when the lock file does
 * not exist and its folder is on a read-only file system (E1): no product process can take X there (X needs the file,
 * and nothing can make it). Any other failure to make or open the lock file goes up as it is: a connection is never
 * handed over without the hold it needs.
 */
function shareDatabaseName(path: string, attemptMs: number): DatabaseSync | undefined {
  const name = databaseName(path);
  if (isStableFile(name)) return undefined;
  const lock = `${name}${NAME_LOCK_MARK}`;
  if (!lstatSync(lock, { throwIfNoEntry: false }) && onReadOnlyFileSystem(nodePath.dirname(lock))) return undefined;
  return lockName(name, attemptMs, SHARE);
}

/**
 * U on the name of `path` until the returned connection closes. Every long write takes it before the write lock, so
 * while it is held by another, that other is writing for long or next in line to: a wait here is a wait for one, which
 * the write lock alone cannot tell from any other write. (X also has RESERVED while it is being taken, for at most its
 * own 5 s.) SQLite's busy error once `attemptMs` has passed. It only informs: the write lock alone keeps two writers
 * apart, so where U cannot be taken (a stable file, a lock file this user cannot write) the answer is `undefined` and the
 * write goes on without it. A build before 1.8.0 does not take it.
 */
export function announceLongWrite(path: string, attemptMs: number): DatabaseSync | undefined {
  const name = databaseName(path);
  if (isStableFile(name)) return undefined;
  try {
    return lockName(name, attemptMs, ANNOUNCE);
  } catch (error) {
    if (isDatabaseBusyError(error)) throw error;
    return undefined;
  }
}

/** Whether another connection has announced a long write on `name`: U cannot be taken while S can (X excludes both). */
export function isLongWriteAnnounced(name: DatabaseName): boolean {
  try {
    lockName(name, 0, SHARE).close();
  } catch {
    return false;
  }
  try {
    announceLongWrite(name, 0)?.close();
    return false;
  } catch {
    return true;
  }
}

/** The name a product connection was opened by; `undefined` for one in memory or not opened here. */
export function databaseNameOf(db: DatabaseSync): DatabaseName | undefined {
  return connectionNames.get(db);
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
 * Rule R2 (readers-writer lock): S on the file's name is taken first, before anything touches the file or a side file;
 * then `beforeOpen` runs (a look at the file under the same S, `look` opening it read-only), then the connection is
 * made; S is released after the connection closes. Any failure on the way releases S. While S is held no restore,
 * creation or removal can take X, so the file at the name stays the one the connection opened, in every journal mode,
 * until it closes: a connection is never handed over attached to a file that has left its name, which needs no reading
 * of the file's identity. While X is held the open waits for it up to its own wait (`busyTimeoutMs`, a writable one 5 s,
 * a read-only one none) and then opens the file then at the name, or fails with SQLite's busy error. Cost per open: one
 * lock-file connection held for the connection's life (one more file descriptor); on it three prepared statements
 * (`PRAGMA journal_mode = MEMORY`, `PRAGMA busy_timeout` once per wait slice, S's read) and `BEGIN`; one close.
 */
export function openAttached(
  path: string,
  options: DatabaseConnectionOptions = {},
  beforeOpen?: (look: () => DatabaseSync) => void,
): DatabaseSync {
  if (path === ":memory:") return connect(path, options);
  const share = shareDatabaseName(path, connectionWaitMs(options));
  try {
    beforeOpen?.(() => connect(path, { readOnly: true }));
    const db = connect(path, options);
    connectionNames.set(db, databaseName(path));
    return share ? closingBoth(db, share) : db;
  } catch (error) {
    share?.close();
    throw error;
  }
}

/**
 * The settled preflight's writer, and the only connection allowed to roll back a hot journal: the lock is all it
 * takes. Opening it touches nothing: S on the name, the file and `BEGIN IMMEDIATE` all come at the first `acquire`, so
 * a name held by X then reads as "not yet" (false, try again), never as a file that cannot be written; a hot journal is
 * rolled back when `BEGIN IMMEDIATE` takes the lock, under S. It opens only an existing file (`rw`: a missing one
 * answers SQLITE_CANTOPEN at `acquire`), and the lock is shown to be held (rule W, `assertWriteLock`): on a file this
 * user cannot write, `acquire` throws SQLITE_READONLY instead of answering true for a shared lock, so its caller's plain
 * read stands. No connection is returned, so nothing that reads the schema can run on it.
 * `release` gives the lock back without writing (`ROLLBACK`), closes the file, then S. The file it holds is compared
 * with the path by its caller, `preflightDatabase`, once the lock is taken.
 */
export function openWriteLock(path: string, attemptMs: number): WriteLock {
  let share: DatabaseSync | undefined;
  let db: DatabaseSync | undefined;
  let held = false;
  return {
    acquire: () => {
      try {
        if (!db) {
          share = shareDatabaseName(path, attemptMs);
          try {
            db = new DatabaseSync(databaseFileUri(path, "rw"), { timeout: waitMs(attemptMs) });
            // It may roll a hot journal back, which writes pages.
            db.prepare(ZERO_FREED_CONTENT).get();
          } catch (error) {
            db?.close();
            db = undefined;
            share?.close();
            share = undefined;
            throw error;
          }
        }
        db.exec("BEGIN IMMEDIATE");
        assertWriteLock(db);
      } catch (error) {
        if (isDatabaseBusyError(error)) return false;
        throw error;
      }
      held = true;
      return true;
    },
    release: () => {
      try {
        if (held) db?.exec("ROLLBACK");
      } finally {
        held = false;
        try {
          db?.close();
        } finally {
          share?.close();
        }
      }
    },
  };
}

function nameLockNotWritable(name: DatabaseName, cause: unknown): Error {
  return Object.assign(
    new Error(
      `This user may not write the name lock file ${name}${NAME_LOCK_MARK}, so the lock that keeps other connections off the database could not be taken; nothing was changed. Give this user write access to that file (or remove it while no Work Intelligence process is running), then try again.`,
      { cause },
    ),
    { code: "NAME_LOCK_NOT_WRITABLE" },
  );
}

/**
 * X on `name` while `run` runs: `{ done }` with what it returned, or `undefined` when the name is still held (X, or S
 * by a product connection) at the deadline D = now + attemptMs (`lockName`). A lock file this user cannot write is
 * refused (rule W): `NAME_LOCK_NOT_WRITABLE`, naming the lock file, with SQLite's SQLITE_READONLY as its cause. Any
 * other failure that is not busy goes up as it is. `name` is already T(p): the caller made it (`databaseName`) and
 * needs it before the hold too, so it is not made again here. While `run` runs, a file of the name or of its kept sets, opened by the name handed to `run`, is opened
 * in this process without S (E3): X is stronger, and waiting on S would wait on X itself. Another spelling of the same
 * file (through a linked folder, which T leaves as written) is a different string, takes S, and is refused busy by this
 * very X: the conservative answer, never a file handed over without a hold.
 */
export function holdDatabaseName<T>(
  name: DatabaseName,
  attemptMs: number,
  run: (name: DatabaseName) => T,
): { done: T } | undefined {
  let lock: DatabaseSync;
  try {
    lock = lockName(name, attemptMs, EXCLUDE);
  } catch (error) {
    if (isDatabaseBusyError(error)) return undefined;
    throw databaseUnavailableReason(error) === "read_only" ? nameLockNotWritable(name, error) : error;
  }
  heldNames.add(name);
  try {
    return { done: run(name) };
  } finally {
    heldNames.delete(name);
    lock.close();
  }
}
