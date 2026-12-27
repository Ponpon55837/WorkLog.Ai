import type { DatabaseSync } from "node:sqlite";
import { pause, withoutBusyWait } from "./sqlite-transaction.js";

/** How often, and how far apart, the WAL is tried again after a VACUUM. */
const WAL_RETRIES = 10;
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
