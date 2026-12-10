import type { DatabaseSync } from "node:sqlite";

const immediateTransactions = new WeakSet<DatabaseSync>();
/** Each runs once its transaction commits; its `abandoned`, if any, once that transaction rolls back instead. */
interface AfterCommit {
  readonly committed: () => void;
  readonly abandoned?: () => void;
}

const afterCommitOperations = new WeakMap<DatabaseSync, AfterCommit[]>();
const writeGates = new WeakMap<DatabaseSync, () => void>();

export function setImmediateTransactionGate(db: DatabaseSync, gate: () => void): void {
  writeGates.set(db, gate);
}

/**
 * Runs `operation` once the immediate transaction open on this connection commits, or now when none is open. When that
 * transaction rolls back instead, `abandoned` runs (to let go of what `operation` would have settled).
 */
export function runAfterImmediateTransaction(db: DatabaseSync, operation: () => void, abandoned?: () => void): void {
  const operations = afterCommitOperations.get(db);
  if (!immediateTransactions.has(db) || !operations) {
    operation();
    return;
  }
  operations.push({ committed: operation, abandoned });
}

export function runImmediateTransaction<T>(db: DatabaseSync, operation: () => T): T {
  // A guarded MCP write already owns the immediate transaction; inner services share that atomic boundary.
  if (immediateTransactions.has(db)) return operation();
  db.exec("BEGIN IMMEDIATE");
  immediateTransactions.add(db);
  const afterCommit = [] as AfterCommit[];
  afterCommitOperations.set(db, afterCommit);
  let result: T;
  try {
    writeGates.get(db)?.();
    result = operation();
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Keep the original error.
    }
    for (const { abandoned } of afterCommit) {
      try {
        abandoned?.();
      } catch {
        // Keep the original error.
      }
    }
    throw error;
  } finally {
    immediateTransactions.delete(db);
    afterCommitOperations.delete(db);
  }
  afterCommit.forEach(({ committed }) => committed());
  return result;
}

/**
 * Runs `run` while this connection holds the database's write lock, for work that is not itself a database write
 * (removing the backups a published one ranked out, #659 M-r1): inside an immediate transaction already open here it
 * runs there; otherwise in an empty `BEGIN IMMEDIATE` … `COMMIT` of its own, with no write gate and no after-commit work.
 * A lock it cannot take throws as `BEGIN IMMEDIATE` does (busy after the connection's busy timeout).
 */
export function holdWriteLock<T>(db: DatabaseSync, run: () => T): T {
  if (immediateTransactions.has(db)) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    return run();
  } finally {
    db.exec("COMMIT");
  }
}

/**
 * Runs `operation` in one read transaction, so every statement of it sees the database at one moment. Inside any
 * transaction already open on this connection it runs in that one.
 */
export function runReadTransaction<T>(db: DatabaseSync, operation: () => T): T {
  if (db.isTransaction) return operation();
  db.exec("BEGIN");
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
  }
}
