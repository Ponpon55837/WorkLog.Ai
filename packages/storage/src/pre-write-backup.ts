import type { DatabaseSync } from "node:sqlite";
import {
  backupBeforeWrite,
  backupFromSeparateReader,
  sameChangeRevisions,
  type BackupRetentionOptions,
  type PendingBackup,
  type PreWriteBackupKind,
} from "./backup.js";
import { type ChangeRevisions, readChangeRevisions } from "./change-revisions.js";
import { assertWriteLock } from "./database-open.js";
import { databaseUnavailableReason } from "./sqlite-errors.js";
import { runAfterImmediateTransaction, runImmediateTransaction } from "./sqlite-transaction.js";

export interface PreWriteBackup {
  readonly kind: PreWriteBackupKind;
  readonly options: BackupRetentionOptions;
  /** What a failed backup is answered with; a database that cannot be used (busy, disk full) goes up as it is. */
  readonly failed: (error: unknown) => Error;
}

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
    return sameChangeRevisions(readChangeRevisions(db), before.revisions);
  } catch {
    return false;
  }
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

/**
 * One immediate transaction whose write is backed up first, under the same lock (#659 M-r1): a write the gate refuses
 * leaves no backup and removes none. `BEGIN IMMEDIATE` runs the write gate (`setImmediateTransactionGate`) under the
 * write lock; `backUp()`, called by `write` before its first change, shows that lock to be a write lock on `db` itself
 * (rule W, `assertWriteLock`: a probe that changes nothing, so the transaction may commit), then copies the file as it is from a separate read-only
 * connection (`backupFromSeparateReader`) and names it; the write follows in the same transaction. Nothing can upgrade
 * the file between the gate's verdict and COMMIT, so the order alone, not timing, keeps the rule. The backup then
 * follows the write as an upgrade's follows the upgrade: older snapshots of its group are pruned after COMMIT; a write
 * that did not commit removes it only when the file is shown unchanged and prunes nothing. The lock is held while the
 * backup is written, as during an upgrade.
 */
export function runImmediateTransactionWithBackup<T>(
  db: DatabaseSync,
  databasePath: string,
  backup: PreWriteBackup,
  write: (backUp: () => string) => T,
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
    let written: PendingBackup;
    try {
      written = backupFromSeparateReader(databasePath, (source) =>
        backupBeforeWrite(source, databasePath, backup.kind, backup.options),
      );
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
      const result = write(backUp);
      reachedCommit = true;
      return result;
    });
  } catch (error) {
    if (pending && unchangedSince(db, pending.before, reachedCommit)) discard(pending.backup);
    throw error;
  }
}
