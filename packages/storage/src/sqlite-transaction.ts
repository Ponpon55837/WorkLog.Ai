import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";
import { prepared } from "./prepared-statements.js";
import { isDatabaseBusyError } from "./sqlite-errors.js";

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

/** The request that runs has waited for another process as long as it may, and ended with `error`. */
const waitedOut = new AsyncLocalStorage<{ readonly error: unknown }>();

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

/** Asks the connection's write gate now, for a verdict that only spares work: the one that counts is under the lock. */
export function assertWriteGate(db: DatabaseSync): void {
  writeGates.get(db)?.();
}

/**
 * Runs `operation` once the immediate transaction open on this connection commits, or once the read transaction
 * `runReadTransaction` has open ends, or now when neither is open. When the write that registered it (the transaction,
 * or a nested write in it) throws instead, `abandoned` runs (to let go of what `operation` would have settled); after a
 * nested write the outer transaction may still commit.
 */
export function runAfterImmediateTransaction(db: DatabaseSync, operation: () => void, abandoned?: () => void): void {
  const operations = afterCommitOperations.get(db);
  if (!operations) {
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

/** Runs a request whose wait ended with `error`: a write lock it cannot take at once is refused as that wait was. */
export function runWaitedOut<T>(operation: () => T, error: unknown): T {
  return waitedOut.run({ error }, operation);
}

export function hasWaitedOut(): boolean {
  return waitedOut.getStore() !== undefined;
}

function takeWriteLock(db: DatabaseSync): void {
  const waited = waitedOut.getStore();
  if (!waited) return void db.exec("BEGIN IMMEDIATE");
  try {
    withoutBusyWait(db, () => db.exec("BEGIN IMMEDIATE"));
  } catch (error) {
    throw isDatabaseBusyError(error) ? waited.error : error;
  }
}

export function runImmediateTransaction<T>(db: DatabaseSync, operation: () => T): T {
  // A service called inside another's write shares that atomic boundary.
  if (immediateTransactions.has(db)) return runNested(db, operation);
  takeWriteLock(db);
  immediateTransactions.add(db);
  openWrites += 1;
  const afterCommit = [] as AfterCommit[];
  afterCommitOperations.set(db, afterCommit);
  let result: T;
  try {
    assertWriteGate(db);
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

/** What only a read after the commit can add to an answer. The write is stored, so a read that fails answers `without`. */
export function supplement<T>(read: () => T, without: T): T {
  try {
    return read();
  } catch {
    return without;
  }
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
 * Empties the WAL into the main file, or answers false at once when another connection holds it up: a checkpoint that
 * waits keeps the write lock while it waits for readers, so every writer would wait behind it.
 */
export function truncateWal(db: DatabaseSync): boolean {
  const row = withoutBusyWait(db, () => db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get());
  return (row as { busy: number }).busy === 0;
}

/** Holds this thread for `ms`, for work that runs to its end in one synchronous call. */
export function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** A read transaction `runReadTransaction` has open, and the connection's change count when a snapshot was first asked for. */
interface ReadSnapshot {
  changes?: number;
}

const readSnapshots = new WeakMap<DatabaseSync, ReadSnapshot>();

/** The rows this connection has ever written; a rollback does not take it back. */
const totalChanges = (db: DatabaseSync): number =>
  (prepared(db, "SELECT total_changes() AS changes").get() as { changes: number }).changes;

const undoneReads = new WeakMap<DatabaseSync, number>();

/**
 * How many read transactions of the connection were rolled back. A row one of them wrote before it first asked for its
 * snapshot is gone, and another process may give the revision it had made to other rows.
 */
export function undoneReadTransactions(db: DatabaseSync): number {
  return undoneReads.get(db) ?? 0;
}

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

/**
 * Runs `operation` in one read transaction, so every statement of it sees the database at one moment. Inside any
 * transaction already open on this connection it runs in that one.
 */
export function runReadTransaction<T>(db: DatabaseSync, operation: () => T): T {
  if (db.isTransaction) return operation();
  db.exec("BEGIN");
  readSnapshots.set(db, {});
  const afterCommit: AfterCommit[] = [];
  afterCommitOperations.set(db, afterCommit);
  let result: T;
  try {
    result = operation();
    db.exec("COMMIT");
  } catch (error) {
    undoneReads.set(db, undoneReadTransactions(db) + 1);
    try {
      db.exec("ROLLBACK");
    } catch {
      // Keep the original error.
    }
    abandon(afterCommit);
    throw error;
  } finally {
    readSnapshots.delete(db);
    afterCommitOperations.delete(db);
  }
  afterCommit.forEach(({ committed }) => committed());
  return result;
}
