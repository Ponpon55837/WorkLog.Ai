import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { SQLITE_SIDE_FILE_SUFFIXES } from "@work-intelligence/shared/database-path";
import { inEachLanguage } from "@work-intelligence/shared/language-error";
import { cleanupOrphanedStagingDirectories, publishDatabaseFile, stagingDirectoryName } from "./backup.js";
import { assertNothingLeftAt, DatabaseInitializationError, openDatabaseConnection } from "./database-connection.js";
import { type DatabaseInitializationOptions, initializeWorkIntelligenceDatabase } from "./database-initialization.js";
import { databaseName, DEFAULT_BUSY_TIMEOUT_MS, holdDatabaseName } from "./database-open.js";
import { databaseUnavailableMessage } from "./sqlite-errors.js";
import { truncateWal } from "./sqlite-transaction.js";

const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;

function enforcesPosixModes(databasePath: string): boolean {
  return process.platform !== "win32" && databasePath !== ":memory:";
}

/**
 * Creates a new database where none is, so that no other process ever sees it half made. The file is built in a private
 * staging directory beside the target (same volume): created private, schema migrated, switched to WAL and checkpointed
 * empty, then closed, so it has no "-journal", "-wal" or "-shm" left. Only then does it take the database's name: holding
 * the name (X, `holdDatabaseName`, rule M), it looks again for anything at the name and for files left there, and
 * publishes without ever replacing a file (`publishDatabaseFile`), so no restore or removal can move or delete files at
 * the name between that look and the publish. The hold waits for a restore at work up to one deadline, 5 s on the
 * monotonic clock for opening the lock file, its setting and the wait together; past it, `DATABASE_BUSY`; a failure that
 * is not busy (permissions, a full disk) goes up as it is. A process that loses the race to another creator discards its
 * copy and opens the winner's. The target is the name the path stands for, `T(p)` (`databaseName`): a link at the path,
 * even one to nothing, stays a link, and the file is made where it points. A failure, or a kill, before the publish leaves nothing at the database's
 * name: only the staging directory is ever removed, never a file at the target, and a staging directory left by a killed
 * process is removed by the next creation in that folder (`cleanupOrphanedStagingDirectories`). Files left at the name
 * without the database stop it with `DATABASE_NEEDS_RECOVERY` (`assertNothingLeftAt`); that check does not look at
 * staging directories: they are never the database and never become its side files. `backupDirectory` only names the
 * backups folder in that message. Returns true when this call published the file, false when something was already at
 * the name. SQLite never makes a database file: the file is made here (`wx`) and opened as an existing one.
 */
export function createDatabaseFile(
  databasePath: string,
  options: DatabaseInitializationOptions = {},
  backupDirectory?: string,
): boolean {
  const name = databaseName(databasePath);
  if (lstatSync(name, { throwIfNoEntry: false })) return false;
  // Early, so a refused creation leaves the folder byte for byte as it was (no lock file either); the rule is the same
  // check under the hold.
  assertNothingLeftAt(name, backupDirectory);
  const directory = dirname(name);
  // Gives each level it creates this mode and leaves existing parents (home, shared dirs) alone; Windows ignores it.
  mkdirSync(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  cleanupOrphanedStagingDirectories(directory);
  const staging = join(directory, stagingDirectoryName());
  mkdirSync(staging, { mode: PRIVATE_DIRECTORY_MODE });
  try {
    const file = join(staging, basename(name));
    closeSync(openSync(file, "wx", PRIVATE_FILE_MODE));
    const db = openDatabaseConnection(file);
    try {
      initializeWorkIntelligenceDatabase(db, file, {}, options);
      truncateWal(db);
    } finally {
      db.close();
    }
    const published = holdDatabaseName(name, options.lockTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS, (held) => {
      if (lstatSync(held, { throwIfNoEntry: false })) return false;
      assertNothingLeftAt(held, backupDirectory);
      return publishDatabaseFile(file, held);
    });
    if (!published) {
      const busy = inEachLanguage((language) => databaseUnavailableMessage("busy", undefined, language));
      throw new DatabaseInitializationError("DATABASE_BUSY", busy);
    }
    return published.done;
  } finally {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {
      // A staging directory is never read as a database; the next creation here removes it once its process is gone.
    }
  }
}

/** A refusal is ignored: a failed tighten must never stop the database from opening (the doctor reports wide modes). */
export function tightenDatabaseFiles(databasePath: string): void {
  if (!enforcesPosixModes(databasePath) || typeof process.getuid !== "function") return;
  const uid = process.getuid();
  for (const suffix of ["", ...SQLITE_SIDE_FILE_SUFFIXES]) {
    const path = databasePath + suffix;
    try {
      // lstat: never follow a planted symlink to chmod some other file this user owns.
      const stats = lstatSync(path, { throwIfNoEntry: false });
      if (!stats?.isFile() || stats.uid !== uid || (stats.mode & 0o077) === 0) continue;
      chmodSync(path, PRIVATE_FILE_MODE);
    } catch {
      // EPERM/ENOENT races: leave the file as it is.
    }
  }
}
