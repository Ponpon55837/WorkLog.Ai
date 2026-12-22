import type { DatabaseSync } from "node:sqlite";

const immediateTransactions = new WeakSet<DatabaseSync>();
/** Each runs once its transaction commits; its `abandoned`, if any, once that transaction rolls back instead. */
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
  openWrites += 1;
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
    openWrites -= 1;
    immediateTransactions.delete(db);
    afterCommitOperations.delete(db);
  }
  afterCommit.forEach(({ committed }) => committed());
  return result;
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
