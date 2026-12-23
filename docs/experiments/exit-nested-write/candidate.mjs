// The candidate of sqlite-transaction.ts as tsc emits it. run-mutants.mjs breaks this copy one rule at a time.
const immediateTransactions = new WeakSet();
const afterCommitOperations = new WeakMap();
const writeGates = new WeakMap();
/** Write transactions open in this process, on any connection. */
let openWrites = 0;
/**
 * What `assertNoWriteTransaction` throws.
 * @internal test-only outside this module
 */
export class GitInsideWriteTransactionError extends Error {
  code = "GIT_INSIDE_WRITE_TRANSACTION";
  constructor() {
    super("Git was started inside a write transaction.");
    this.name = "GitInsideWriteTransactionError";
  }
}
/**
 * Every Git process of the product is started behind this: while a write transaction is open, every other writer of the
 * database waits for as long as Git runs. What a write needs from Git is observed before it opens.
 */
export function assertNoWriteTransaction() {
  if (openWrites > 0) throw new GitInsideWriteTransactionError();
}
export function setImmediateTransactionGate(db, gate) {
  writeGates.set(db, gate);
}
/**
 * Runs `operation` once the immediate transaction open on this connection commits, or now when none is open. When that
 * transaction rolls back instead, `abandoned` runs (to let go of what `operation` would have settled).
 */
export function runAfterImmediateTransaction(db, operation, abandoned) {
  const operations = afterCommitOperations.get(db);
  if (!immediateTransactions.has(db) || !operations) {
    operation();
    return;
  }
  operations.push({ committed: operation, abandoned });
}
/** Why the engine rolled the open transaction back (its first reason). */
const lostTransactions = new WeakMap();
function assertTransactionKept(db) {
  if (lostTransactions.has(db)) throw lostTransactions.get(db);
  if (!db.isTransaction) throw new Error("The database rolled this transaction back.");
}
/**
 * A nested write leaves nothing behind when it throws, so a caller may go on with its next item. When the engine rolled
 * the whole transaction back, a new one opens that can only be rolled back: whatever the caller still writes goes with
 * it, and the outer transaction throws the reason. A caller that catches such an error itself, outside any nested
 * write, is not seen here; its transaction then fails without the reason.
 */
function runNested(db, operation) {
  assertTransactionKept(db);
  const registered = afterCommitOperations.get(db);
  const mark = registered.length;
  db.exec("SAVEPOINT nested_write");
  try {
    const result = operation();
    assertTransactionKept(db);
    db.exec("RELEASE nested_write");
    return result;
  } catch (error) {
    if (!lostTransactions.has(db)) {
      if (db.isTransaction) {
        db.exec("ROLLBACK TO nested_write");
        db.exec("RELEASE nested_write");
      } else {
        lostTransactions.set(db, error);
        db.exec("BEGIN");
      }
    }
    abandon(registered.splice(mark));
    throw error;
  }
}
function abandon(operations) {
  for (const { abandoned } of operations) {
    try {
      abandoned?.();
    } catch {
      // Keep the original error.
    }
  }
}
export function runImmediateTransaction(db, operation) {
  // A guarded MCP write already owns the immediate transaction; inner services share that atomic boundary.
  if (immediateTransactions.has(db)) return runNested(db, operation);
  db.exec("BEGIN IMMEDIATE");
  immediateTransactions.add(db);
  openWrites += 1;
  const afterCommit = [];
  afterCommitOperations.set(db, afterCommit);
  let result;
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
 * Runs `operation` in one read transaction, so every statement of it sees the database at one moment. Inside any
 * transaction already open on this connection it runs in that one.
 */
export function runReadTransaction(db, operation) {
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
