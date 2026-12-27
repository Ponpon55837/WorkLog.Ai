import type { DatabaseSync } from "node:sqlite";

const immediateTransactions = new WeakSet<DatabaseSync>();
/**
 * `committed` runs once the outermost transaction commits. `abandoned`, if any, runs instead when the level that
 * registered it (that transaction, or a nested write in it) fails; after a nested failure the outer one may still commit.
 */
interface AfterCommit {
  readonly committed: () => void;
  readonly abandoned?: () => void;
}

const afterCommitOperations = new WeakMap<DatabaseSync, AfterCommit[]>();
const writeGates = new WeakMap<DatabaseSync, () => void>();

/** Write transactions open in this process, on any connection. */
let openWrites = 0;

/**
 * What `assertNoWriteTransaction` throws.
 * @internal test-only outside this module
 */
export class GitInsideWriteTransactionError extends Error {
  public readonly code = "GIT_INSIDE_WRITE_TRANSACTION";

  public constructor() {
    super("Git was started inside a write transaction.");
    this.name = "GitInsideWriteTransactionError";
  }
}

/**
 * Every Git process of the product is started behind this: while a write transaction is open, every other writer of the
 * database waits for as long as Git runs. What a write needs from Git is observed before it opens.
 */
export function assertNoWriteTransaction(): void {
  if (openWrites > 0) throw new GitInsideWriteTransactionError();
}

export function setImmediateTransactionGate(db: DatabaseSync, gate: () => void): void {
  writeGates.set(db, gate);
}

/**
 * Runs `operation` once the immediate transaction open on this connection commits, or now when none is open. When the
 * write that registered it (the transaction, or a nested write in it) throws instead, `abandoned` runs (to let go of
 * what `operation` would have settled); after a nested write the outer transaction may still commit.
 */
export function runAfterImmediateTransaction(db: DatabaseSync, operation: () => void, abandoned?: () => void): void {
  const operations = afterCommitOperations.get(db);
  if (!immediateTransactions.has(db) || !operations) {
    operation();
    return;
  }
  operations.push({ committed: operation, abandoned });
}

/** Why the engine rolled the open transaction back (its first reason). */
const lostTransactions = new WeakMap<DatabaseSync, unknown>();

function assertTransactionKept(db: DatabaseSync): void {
  if (lostTransactions.has(db)) throw lostTransactions.get(db);
  if (!db.isTransaction) throw new Error("The database rolled this transaction back.");
}

/**
 * A nested write leaves nothing behind when it throws, so a caller may go on with its next item. When the engine rolled
 * the whole transaction back, a new one opens that can only be rolled back: whatever the caller still writes goes with
 * it, and the outer transaction throws the reason. A caller that catches such an error itself, outside any nested
 * write, is not seen here: its transaction fails without the reason, and what it then writes outside a nested write
 * stays.
 */
function runNested<T>(db: DatabaseSync, operation: () => T): T {
  assertTransactionKept(db);
  const registered = afterCommitOperations.get(db)!;
  const mark = registered.length;
  db.exec("SAVEPOINT nested_write");
  try {
    const result = operation();
    assertTransactionKept(db);
    db.exec("RELEASE nested_write");
    return result;
  } catch (error) {
    if (!db.isTransaction) {
      if (!lostTransactions.has(db)) lostTransactions.set(db, error);
      db.exec("BEGIN");
    } else if (!lostTransactions.has(db)) {
      db.exec("ROLLBACK TO nested_write");
      db.exec("RELEASE nested_write");
    }
    abandon(registered.splice(mark));
    throw error;
  }
}

function abandon(operations: readonly AfterCommit[]): void {
  for (const { abandoned } of operations) {
    try {
      abandoned?.();
    } catch {
      // Keep the original error.
    }
  }
}

export function runImmediateTransaction<T>(db: DatabaseSync, operation: () => T): T {
  // A guarded MCP write already owns the immediate transaction; inner services share that atomic boundary.
  if (immediateTransactions.has(db)) return runNested(db, operation);
  db.exec("BEGIN IMMEDIATE");
  immediateTransactions.add(db);
  openWrites += 1;
  const afterCommit = [] as AfterCommit[];
  afterCommitOperations.set(db, afterCommit);
  let result: T;
  try {
    writeGates.get(db)?.();
    result = operation();
    assertTransactionKept(db);
    db.exec("COMMIT");
  } catch (thrown) {
    const error = lostTransactions.get(db) ?? thrown;
    try {
      db.exec("ROLLBACK");
    } catch {
      // Keep the original error.
    }
    abandon(afterCommit);
    throw error;
  } finally {
    openWrites -= 1;
    immediateTransactions.delete(db);
    lostTransactions.delete(db);
    afterCommitOperations.delete(db);
  }
  afterCommit.forEach(({ committed }) => committed());
  return result;
}

/**
 * Runs `operation` with the connection not waiting for another writer's lock: a lock it cannot take fails at once with
 * SQLITE_BUSY. The connection's own wait is put back.
 */
export function withoutBusyWait<T>(db: DatabaseSync, operation: () => T): T {
  const row = db.prepare("PRAGMA busy_timeout").get() as { timeout?: number } | undefined;
  // `all()`, not `run()`: `run()` also reports the last insert rowid, which it rejects after a failed FTS5 delete.
  db.prepare("PRAGMA busy_timeout = 0").all();
  try {
    return operation();
  } finally {
    db.prepare(`PRAGMA busy_timeout = ${Number(row?.timeout ?? 5000)}`).all();
  }
}

/**
 * Empties the WAL into the main file without waiting. False when another connection holds it up (it answers `busy`, not
 * an error) or it fails.
 */
function emptyWal(db: DatabaseSync): boolean {
  try {
    const row = withoutBusyWait(db, () => db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get());
    return (row as { busy: number }).busy === 0;
  } catch {
    return false;
  }
}

/** Holds this thread for `ms`, for work that runs to its end in one synchronous call. */
export function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** How often, and how far apart, the WAL is tried again after a VACUUM. */
const WAL_RETRIES = 10;
const WAL_RETRY_MS = 50;

/**
 * Rewrites the database file after a committed deletion or masking, so that what it removed is not left in the file or
 * its `-wal`. VACUUM waits for another writer as the connection does. A writer that waited for the VACUUM often goes
 * first and holds the WAL for a moment, so emptying it is tried a few times; a reader that stays keeps it. True only
 * when both finished; a failure is an answer, never thrown. O(size of the file), with up to twice that in free disk
 * space.
 */
export function rewriteFile(db: DatabaseSync): boolean {
  // First, while there is room: a VACUUM that fills the disk leaves none for the main file to grow by the pages still in
  // the WAL, so the WAL could not be emptied and would keep the whole disk.
  emptyWal(db);
  let vacuumed = true;
  try {
    db.exec("VACUUM");
  } catch {
    vacuumed = false;
  }
  // Also after a failed VACUUM: the WAL it filled gives its space back.
  let emptied = emptyWal(db);
  for (let retry = 0; vacuumed && !emptied && retry < WAL_RETRIES; retry += 1) {
    pause(WAL_RETRY_MS);
    emptied = emptyWal(db);
  }
  return emptied && vacuumed;
}

/** A read transaction `runReadTransaction` has open, and the connection's change count when a snapshot was first asked for. */
interface ReadSnapshot {
  changes?: number;
}

const readSnapshots = new WeakMap<DatabaseSync, ReadSnapshot>();

/** The rows this connection has ever written; a rollback does not take it back. */
const totalChanges = (db: DatabaseSync): number =>
  (db.prepare("SELECT total_changes() AS changes").get() as { changes: number }).changes;

/**
 * The one moment the connection reads at, the same object from the first time it is asked for in a read transaction until
 * the transaction ends or writes; undefined outside one and after such a write. What is read under a snapshot is what
 * every later read under it would find.
 */
export function readSnapshot(db: DatabaseSync): object | undefined {
  const snapshot = readSnapshots.get(db);
  if (!snapshot || !db.isTransaction) return undefined;
  const changes = totalChanges(db);
  snapshot.changes ??= changes;
  return snapshot.changes === changes ? snapshot : undefined;
}

/** False in a transaction that may write: what SQLite still keeps in memory for its COMMIT is not in the tables yet. */
export function readsOnlyCommitted(db: DatabaseSync): boolean {
  return !db.isTransaction || readSnapshots.has(db);
}

/**
 * Runs `operation` in one read transaction, so every statement of it sees the database at one moment. Inside any
 * transaction already open on this connection it runs in that one.
 */
export function runReadTransaction<T>(db: DatabaseSync, operation: () => T): T {
  if (db.isTransaction) return operation();
  db.exec("BEGIN");
  readSnapshots.set(db, {});
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Keep the original error.
    }
    throw error;
  } finally {
    readSnapshots.delete(db);
  }
}
