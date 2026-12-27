/*
 * The rewrite that takes what a permanent deletion removed out of the database file, and the debt of it (#659):
 *
 *   owed <=> change_revisions.rewrite_owed_revision is not NULL
 *
 * It is written in the deletion's own transaction and cleared only after a rewrite that began at that revision or a later
 * one, so whatever ends the process between the two leaves it for the next payer (`finishDeletion`).
 */
import type { DatabaseSync } from "node:sqlite";
import { readChangeRevisions } from "./change-revisions.js";
import { DEFAULT_BUSY_TIMEOUT_MS } from "./database-open.js";
import { pause, runImmediateTransaction, withoutBusyWait } from "./sqlite-transaction.js";

/** How far apart the WAL is tried again. */
const WAL_RETRY_MS = 50;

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

/**
 * `emptyWal`, tried again for as long as a connection waits for a writer. Between the tries nothing is held, so what
 * holds the WAL up can end.
 */
function emptyWalInTime(db: DatabaseSync): boolean {
  const deadline = performance.now() + DEFAULT_BUSY_TIMEOUT_MS;
  while (!emptyWal(db)) {
    if (performance.now() >= deadline) return false;
    pause(WAL_RETRY_MS);
  }
  return true;
}

/** False for a file before migration 88, which only a maintenance command that does not upgrade writes to. */
function recordsDebt(db: DatabaseSync): boolean {
  const column = "SELECT 1 FROM pragma_table_info('change_revisions') WHERE name = 'rewrite_owed_revision'";
  return db.prepare(column).get() !== undefined;
}

/** In the transaction of a permanent deletion or masking, after its last write to a record. */
export function oweFileRewrite(db: DatabaseSync): void {
  if (!recordsDebt(db)) return;
  db.prepare("UPDATE change_revisions SET rewrite_owed_revision = data_revision WHERE singleton = 1").run();
}

export function owesFileRewrite(db: DatabaseSync): boolean {
  if (!recordsDebt(db)) return false;
  const owed = "SELECT 1 FROM change_revisions WHERE singleton = 1 AND rewrite_owed_revision IS NOT NULL";
  return db.prepare(owed).get() !== undefined;
}

/** What is owed up to `revision`; a deletion after it keeps its own debt. */
export function clearFileRewriteDebt(db: DatabaseSync, revision = Number.MAX_SAFE_INTEGER): void {
  if (!owesFileRewrite(db)) return;
  runImmediateTransaction(db, () =>
    db
      .prepare(
        "UPDATE change_revisions SET rewrite_owed_revision = NULL WHERE singleton = 1 AND rewrite_owed_revision <= ?",
      )
      .run(revision),
  );
}

/**
 * Rewrites the database file after a committed deletion or masking, so that what it removed is not left in the file or
 * its `-wal`. VACUUM waits for another writer as the connection does. True only when it and the emptying of the WAL
 * after it finished, and then the debt is cleared; a failure is an answer, never thrown. O(size of the file), with up to
 * twice that in free disk space.
 *
 * The WAL is emptied first or nothing is rewritten: a reader that stays keeps every frame, so each try would add a copy
 * of the whole file to the WAL, and a VACUUM that fills the disk leaves no room to give those pages back.
 */
export function rewriteFile(db: DatabaseSync): boolean {
  const { dataRevision } = readChangeRevisions(db);
  if (!emptyWalInTime(db)) return false;
  try {
    db.exec("VACUUM");
  } catch {
    // The WAL it filled gives its space back.
    emptyWal(db);
    return false;
  }
  if (!emptyWalInTime(db)) return false;
  try {
    clearFileRewriteDebt(db, dataRevision);
  } catch {
    // The file is rewritten; the debt left makes a later payer rewrite it once more.
  }
  emptyWal(db);
  return true;
}
