import type { DatabaseSync } from "node:sqlite";
import {
  backupBeforeWrite,
  backupFromSeparateReader,
  discardStaged,
  stageBackup,
  type BackupRetentionOptions,
  type PendingBackup,
  type PreWriteBackupKind,
  type StagedSnapshot,
} from "./backup.js";
import { type ChangeRevisions, readChangeRevisions } from "./change-revisions.js";
import { assertWriteLock } from "./database-open.js";
import { duringLongWrite } from "./long-write.js";
import { databaseUnavailableReason } from "./sqlite-errors.js";
import { assertWriteGate, runAfterImmediateTransaction, runImmediateTransaction } from "./sqlite-transaction.js";

export interface PreWriteBackup {
  readonly kind: PreWriteBackupKind;
  readonly options: BackupRetentionOptions;
  /** What a failed backup is answered with; a database that cannot be used (busy, disk full) goes up as it is. */
  readonly failed: (error: unknown) => Error;
  /** False when the write is not expected to change anything: no copy is made before it asks for one. */
  readonly expected?: boolean;
}

/** `C`: copies made outside the lock before one is made under it. */
const OUTSIDE_COPIES = 3;

/** The staged copy no longer holds the state under the lock; the transaction, which has changed nothing, rolls back. */
class StaleCopyError extends Error {}

/** What a failed write's backup is compared with: the revisions and the journal mode right before it was taken. */
interface BeforeWrite {
  readonly revisions: ChangeRevisions;
  readonly writeAheadLog: boolean;
}

function usesWriteAheadLog(db: DatabaseSync): boolean {
  const row = db.prepare("PRAGMA journal_mode").get() as { journal_mode?: string } | undefined;
  return row?.journal_mode?.toLowerCase() === "wal";
}

/**
 * Whether a write that did not commit left the file as its backup copied it, as an upgrade's is judged
 * (`unchangedSinceBackup` in database-initialization.ts): no transaction is open, the failure came before COMMIT in WAL
 * (an error from COMMIT there does not say whether the commit frame reached the disk), and a read on this connection
 * finds the revisions from before (the read plays back a hot journal first, and fails when it cannot).
 */
function unchangedSince(db: DatabaseSync, before: BeforeWrite, reachedCommit: boolean): boolean {
  if (db.isTransaction || (reachedCommit && before.writeAheadLog)) return false;
  try {
    return sameFacts(readChangeRevisions(db), before.revisions);
  } catch {
    return false;
  }
}

/**
 * The copy and the file hold the same facts. The audit of Agent reads is not compared: every read adds to it, so a busy
 * Agent would make each copy stale and put the last one under the lock. The price is that a backup may miss the reads
 * recorded while it was made.
 */
function sameFacts(left: ChangeRevisions, right: ChangeRevisions): boolean {
  return left.databaseId === right.databaseId && left.dataRevision === right.dataRevision;
}

/** Older snapshots are pruned once the write has committed (#659 M-r1); a failure to prune leaves one more copy. */
function keep(backup: PendingBackup): void {
  try {
    backup.keep();
  } catch {
    // The new snapshot is written; an old one left over is pruned after the next write of its group.
  }
}

/** A snapshot shown to copy the file as it still is goes; one that cannot be removed (a scanner holding it) stays. */
function discard(backup: PendingBackup): void {
  try {
    backup.discard();
  } catch {
    // It only duplicates the file.
  }
}

function stage(databasePath: string, backup: PreWriteBackup): StagedSnapshot {
  try {
    return backupFromSeparateReader(databasePath, (source) => stageBackup(source, databasePath, backup.options));
  } catch (error) {
    throw databaseUnavailableReason(error) ? error : backup.failed(error);
  }
}

/**
 * The copy to try the write with, made without a lock. The gate is asked before it, so that a write it refuses costs no
 * copy, and after a failure, which another process's upgrade meanwhile can be the reason of.
 */
function stageOutsideLock(db: DatabaseSync, databasePath: string, backup: PreWriteBackup): StagedSnapshot {
  assertWriteGate(db);
  try {
    return stage(databasePath, backup);
  } catch (error) {
    assertWriteGate(db);
    throw error;
  }
}

/**
 * One immediate transaction whose write is backed up first (#659 M-r1): a write the gate refuses leaves no backup and
 * removes none. The copy, O(size of the database), is made and verified before the lock is taken and has no name yet;
 * under the lock it is only compared and named:
 *
 *   facts(copy) = facts(db under the write lock) (`sameFacts`) => the copy holds the facts the write starts from
 *   not equal => another process wrote meanwhile: roll back, copy again, at most C times (`OUTSIDE_COPIES`)
 *   not equal C times => copied once more under the lock, where nothing can write
 *
 * so the lock is held for O(rows of the write), and for the O(size) of a copy only when others wrote during each of C
 * copies: with writes arriving at rate r and a copy taking T, (1 - e^(-rT))^C. `write` runs once, whatever the retries.
 * A write that touches no table with a revision trigger is not seen (`ChangeRevisions`): what a projection derived, and
 * the record of an import that changed nothing. All of it is one long write, announced from before the first copy. A
 * database in memory has no backup: `backUp()` answers `undefined`.
 */
export function runImmediateTransactionWithBackup<T>(
  db: DatabaseSync,
  databasePath: string,
  backup: PreWriteBackup,
  write: (backUp: () => string | undefined) => T,
): T {
  return duringLongWrite(db, () => copyThenWrite(db, databasePath, backup, write));
}

function copyThenWrite<T>(
  db: DatabaseSync,
  databasePath: string,
  backup: PreWriteBackup,
  write: (backUp: () => string | undefined) => T,
): T {
  if (databasePath === ":memory:") return runImmediateTransaction(db, () => write(() => undefined));
  // Inside a write already open there is no outside: its lock is held and its changes are not in the file yet.
  const outside = backup.expected === false || db.isTransaction ? 0 : OUTSIDE_COPIES;
  for (let left = outside; left > 0; left -= 1) {
    const staged = stageOutsideLock(db, databasePath, backup);
    try {
      return writeWithBackup(db, databasePath, backup, write, staged);
    } catch (error) {
      if (!(error instanceof StaleCopyError)) throw error;
    } finally {
      // Before the next copy, so that no two of them take room at once.
      discardStaged(staged);
    }
  }
  return writeWithBackup(db, databasePath, backup, write);
}

/**
 * `BEGIN IMMEDIATE` runs the write gate (`setImmediateTransactionGate`) under the write lock; `backUp()`, called by
 * `write` before its first change, shows that lock to be a write lock on `db` itself (rule W, `assertWriteLock`: a probe
 * that changes nothing, so the transaction may commit), then names the copy; the write follows in the same transaction.
 * Nothing can upgrade the file between the gate's verdict and COMMIT, so the order alone, not timing, keeps the rule.
 * The backup then follows the write as an upgrade's follows the upgrade: older snapshots of its group are pruned after
 * COMMIT; a write that did not commit removes it only when the file is shown unchanged and prunes nothing.
 */
function writeWithBackup<T>(
  db: DatabaseSync,
  databasePath: string,
  backup: PreWriteBackup,
  write: (backUp: () => string | undefined) => T,
  staged?: StagedSnapshot,
): T {
  let pending: { readonly backup: PendingBackup; readonly before: BeforeWrite } | undefined;
  let reachedCommit = false;
  const backUp = (): string => {
    if (pending) return pending.backup.fileName;
    // Rule W before the backup takes its name: `BEGIN IMMEDIATE` succeeds as a read transaction on a connection that
    // cannot write, and such a writer would publish a backup into its group while another writer's is in use (rule G).
    // Refused here with SQLITE_READONLY, as its first change would be, before anything is named or ranked out.
    assertWriteLock(db);
    const before = { revisions: readChangeRevisions(db), writeAheadLog: usesWriteAheadLog(db) };
    const copy = staged ?? stage(databasePath, backup);
    let written: PendingBackup;
    try {
      written = backupBeforeWrite(db, databasePath, backup.kind, { ...backup.options, staged: copy });
    } catch (error) {
      throw databaseUnavailableReason(error) ? error : backup.failed(error);
    }
    pending = { backup: written, before };
    // A transaction that rolls back (this one, or an outer one it runs in) lets go of what the backup ranked out.
    runAfterImmediateTransaction(
      db,
      () => keep(written),
      () => written.close(),
    );
    return written.fileName;
  };
  try {
    return runImmediateTransaction(db, () => {
      if (staged && !sameFacts(readChangeRevisions(db), staged.revisions)) throw new StaleCopyError();
      const result = write(backUp);
      reachedCommit = true;
      return result;
    });
  } catch (error) {
    if (pending && unchangedSince(db, pending.before, reachedCommit)) discard(pending.backup);
    throw error;
  }
}
