import { accessSync, constants, existsSync, statfsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/*
 * The disk space an upgrade writes, from the file's own page counts (B32 round 4, MF-A). The upgrade is one write
 * transaction, so what it writes next to the database is bounded by how many pages the database has when it commits:
 * SQLite writes each changed page once into the transaction's WAL (a page the same transaction wrote before is
 * overwritten in place), the WAL index holds one entry per frame, and the checkpoint grows the main file by the pages
 * added. That page count is capped for the transaction (`PRAGMA max_page_count`), so a migration that would grow the file
 * past the room there is fails with SQLITE_FULL, and rolls back whole, before the disk is full.
 *
 * Checked twice, each volume by itself, with H the headroom, B the backup copy (the committed pages), T SQLite's
 * temporary files and J the WAL of rewriting every page the file has, each on its own folder's volume:
 *   before anything is written   free ≥ H + max(B, B·[the copy is sure to stay] + T + J)
 *   the copy made and compared   free ≥ H + T + J, and the page cap from what is left
 * The copy is sure to stay when the folder has no pre-upgrade backup it could be the same as. The second check sees the
 * copy itself where it stays, so neither one has to guess whether it will.
 *
 * SQLite also writes outside the database's folder, to its temporary folder, where `max_page_count` does not reach
 * (B32 round 5, MF-C). The upgrade's UPDATEs write no statement journal there (each runs where it cannot abort halfway:
 * migration 57 writes one row at a time as OR ROLLBACK, B32 round 6, S-h), but SQLite keeps one for every CREATE INDEX and DROP INDEX
 * (build.c: "we call sqlite3MayAbort() for all CREATE INDEX statements"), holding the old content of the free pages the
 * new index reuses, and a CREATE INDEX on a table larger than the cache sorts its keys through temporary files. The
 * journal file lasts to the end of the transaction at the size of the largest one statement wrote; a sort's files go
 * when its statement ends. Both are at most the size of the index, so no more than the largest b-tree the file has:
 * twice that is counted on the temporary folder's volume, added to the others when it is one of them.
 */

/** Free space each volume keeps after the upgrade's writes: a policy for the system and other programs, not an estimate. */
export const UPGRADE_HEADROOM_BYTES = 64 * 1024 * 1024;
const WAL_HEADER_BYTES = 32;
const WAL_FRAME_HEADER_BYTES = 24;
// The WAL index (-shm) is made of 32 KiB blocks; the first maps 4062 frames, each later one 4096 (wal.c).
const WAL_INDEX_BLOCK_BYTES = 32 * 1024;
const WAL_INDEX_FIRST_BLOCK_FRAMES = 4062;
const WAL_INDEX_BLOCK_FRAMES = 4096;

/** The disk as an upgrade sees it; tests stand in for it. */
export interface UpgradeDisk {
  /** Free bytes on a folder's volume, undefined when the volume cannot say. */
  free(directory: string): number | undefined;
  /** An id of a folder's volume, so two folders on one volume are counted together; undefined when unknown. */
  volume(directory: string): string | undefined;
  /** The folder SQLite writes its temporary files to. */
  temporaryDirectory(): string;
}

interface UpgradeSpaceShortfall {
  readonly neededBytes: number;
  readonly freeBytes: number;
  /** The size of the backup copy, when it is still to be written to this volume. */
  readonly backupBytes: number;
  /** SQLite's temporary files' share of `neededBytes`, when its temporary folder is on this volume. */
  readonly temporaryBytes: number;
  /** The folder whose volume is short: the database's, else the backup folder's, else the temporary folder's. */
  readonly volume: "database" | "backup" | "temporary";
  readonly directory: string;
}

export type UpgradeSpacePlan =
  | { readonly fits: true; readonly backupBytes: number; readonly maxPageCount: number | undefined }
  | { readonly fits: false; readonly shortfall: UpgradeSpaceShortfall };

function nearestExisting(directory: string): string {
  let current = resolve(directory);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
  return current;
}

/**
 * The folder SQLite's own lookup picks for temporary files (os_unix.c `unixTempFileDir`: `SQLITE_TMPDIR`, `TMPDIR`,
 * /var/tmp, /usr/tmp, /tmp, the first that is a folder it can write to; os_win.c: Windows' temporary path, from `TMP`,
 * `TEMP`, `USERPROFILE`).
 */
function sqliteTemporaryDirectory(): string {
  if (process.platform === "win32") {
    return process.env.TMP || process.env.TEMP || process.env.USERPROFILE || tmpdir();
  }
  for (const directory of [process.env.SQLITE_TMPDIR, process.env.TMPDIR, "/var/tmp", "/usr/tmp", "/tmp"]) {
    if (!directory) continue;
    try {
      if (!statSync(directory).isDirectory()) continue;
      accessSync(directory, constants.W_OK | constants.X_OK);
      return directory;
    } catch {
      // Not there, or not writable: SQLite tries the next.
    }
  }
  return ".";
}

/** @internal test-only (exported) */
export const SYSTEM_DISK: UpgradeDisk = {
  free(directory) {
    try {
      const { bavail, bsize } = statfsSync(nearestExisting(directory));
      return Number(bavail) * Number(bsize);
    } catch {
      return undefined;
    }
  },
  volume(directory) {
    try {
      return String(statSync(nearestExisting(directory)).dev);
    } catch {
      return undefined;
    }
  },
  temporaryDirectory: sqliteTemporaryDirectory,
};

function pragmaNumber(db: DatabaseSync, pragma: string): number {
  return Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get() ?? {})[0] ?? 0);
}

/**
 * The most the upgrade's transaction can add next to the database if the database has `pages` pages when it commits:
 * its WAL (every page once, plus the commit frame), the WAL index, and the main file's growth past `currentPages`.
 * The index blocks are counted from frame 0. When a reader keeps frames of an earlier transaction in the WAL, the new
 * frames follow them and the index can take one 32 KiB block more than this; the 64 MiB headroom covers it (B32 round
 * 5, N-1).
 * @internal test-only (exported)
 */
export function journalBytesFor(pages: number, currentPages: number, pageSize: number): number {
  const frames = pages + 1;
  const walBytes = WAL_HEADER_BYTES + frames * (pageSize + WAL_FRAME_HEADER_BYTES);
  const indexBlocks = 1 + Math.ceil(Math.max(0, frames - WAL_INDEX_FIRST_BLOCK_FRAMES) / WAL_INDEX_BLOCK_FRAMES);
  return walBytes + indexBlocks * WAL_INDEX_BLOCK_BYTES + Math.max(0, pages - currentPages) * pageSize;
}

/**
 * The most SQLite's temporary files hold at once during the upgrade: the statement journal of the CREATE INDEX that
 * reused the most free pages, and one index's sort, each at most the largest b-tree (table or index) the file has.
 * Read from `dbstat`, every page once; without it, the whole file stands in for that b-tree.
 * @internal test-only (exported)
 */
export function temporaryBytesFor(db: DatabaseSync): number {
  try {
    const { largest } = db
      .prepare("SELECT COALESCE(MAX(pgsize), 0) AS largest FROM dbstat WHERE aggregate = 1")
      .get() as { largest: number };
    return 2 * Number(largest);
  } catch {
    return 2 * pragmaNumber(db, "page_count") * pragmaNumber(db, "page_size");
  }
}

/**
 * What becomes of the backup copy still to be written: "kept" beside the upgrade's own writes, "compared" with the
 * backups already there and perhaps gone before those writes, or "none" to write any more.
 */
export type BackupCopy = "kept" | "compared" | "none";

/** The largest page count whose journal fits in `room` bytes (`journalBytesFor` grows with the pages). */
function largestPageCount(room: number, currentPages: number, pageSize: number): number {
  let low = currentPages;
  let high = currentPages + Math.ceil(room / pageSize) + 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (journalBytesFor(middle, currentPages, pageSize) <= room) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Which of the upgrade's folders are on one volume; one whose volume is unknown shares it with no other. */
function sharedVolumes(
  disk: UpgradeDisk,
  folders: Readonly<Record<UpgradeSpaceShortfall["volume"], string>>,
): { backupOnDatabase: boolean; temporaryOnDatabase: boolean; temporaryOnBackup: boolean } {
  const database = disk.volume(folders.database);
  const backup = disk.volume(folders.backup);
  const temporary = disk.volume(folders.temporary);
  const temporaryOnDatabase = database !== undefined && temporary === database;
  return {
    backupOnDatabase: database !== undefined && backup === database,
    temporaryOnDatabase,
    temporaryOnBackup: !temporaryOnDatabase && backup !== undefined && temporary === backup,
  };
}

/**
 * Whether the upgrade of the file `db` holds fits, and the page count its transaction may reach. Read on the connection,
 * so a WAL left by an interrupted transaction (frames never committed, which the upgrade reuses) counts for nothing; its
 * bytes on disk are already outside the free space. Three folders are checked, each volume once with what lands on it:
 * the backup folder's, SQLite's temporary folder's, then the database's, whose room left caps the page count.
 */
export function planUpgradeSpace(
  db: DatabaseSync,
  databasePath: string,
  backupDirectory: string,
  disk: UpgradeDisk = SYSTEM_DISK,
  copy: BackupCopy = "kept",
  temporaryBytes = temporaryBytesFor(db),
): UpgradeSpacePlan {
  const pageSize = pragmaNumber(db, "page_size");
  const pages = pragmaNumber(db, "page_count");
  const backupBytes = copy === "none" ? 0 : Math.max(0, pages - pragmaNumber(db, "freelist_count")) * pageSize;
  const databaseDirectory = dirname(resolve(databasePath));
  const temporaryDirectory = resolve(disk.temporaryDirectory());
  const { backupOnDatabase, temporaryOnDatabase, temporaryOnBackup } = sharedVolumes(disk, {
    database: databaseDirectory,
    backup: backupDirectory,
    temporary: temporaryDirectory,
  });
  const short = (
    volume: UpgradeSpaceShortfall["volume"],
    directory: string,
    shares: { backup: number; temporary: number; journal: number },
  ): UpgradeSpaceShortfall | undefined => {
    const freeBytes = disk.free(directory);
    const beside = copy === "kept" ? shares.backup : 0;
    const neededBytes = UPGRADE_HEADROOM_BYTES + Math.max(shares.backup, beside + shares.temporary + shares.journal);
    return freeBytes !== undefined && freeBytes < neededBytes
      ? { neededBytes, freeBytes, backupBytes: shares.backup, temporaryBytes: shares.temporary, volume, directory }
      : undefined;
  };
  const elsewhere = [
    backupOnDatabase
      ? undefined
      : short("backup", backupDirectory, {
          backup: backupBytes,
          temporary: temporaryOnBackup ? temporaryBytes : 0,
          journal: 0,
        }),
    temporaryOnDatabase || temporaryOnBackup
      ? undefined
      : short("temporary", temporaryDirectory, { backup: 0, temporary: temporaryBytes, journal: 0 }),
  ].find((shortfall) => shortfall !== undefined);
  if (elsewhere) return { fits: false, shortfall: elsewhere };
  const databaseFree = disk.free(databaseDirectory);
  if (databaseFree === undefined) return { fits: true, backupBytes, maxPageCount: undefined };
  const shares = {
    backup: backupOnDatabase ? backupBytes : 0,
    temporary: temporaryOnDatabase ? temporaryBytes : 0,
    journal: journalBytesFor(pages, pages, pageSize),
  };
  const shortfall = short("database", databaseDirectory, shares);
  if (shortfall) return { fits: false, shortfall };
  const room = databaseFree - (copy === "kept" ? shares.backup : 0) - shares.temporary - UPGRADE_HEADROOM_BYTES;
  return { fits: true, backupBytes, maxPageCount: largestPageCount(room, pages, pageSize) };
}

/** A volume the upgrade writes to: the folders it writes on it and the volume's free bytes now. */
export interface UpgradeVolume {
  readonly folders: ReadonlyArray<{ readonly name: "database" | "backup" | "temporary"; readonly directory: string }>;
  readonly freeBytes: number | undefined;
}

/**
 * The volumes the upgrade writes to, told apart as `planUpgradeSpace` does: the database's folder, the backup folder
 * and SQLite's temporary folder, one entry per volume (a folder whose volume is unknown is its own). A disk that filled
 * during the upgrade is one of these; SQLite's SQLITE_FULL does not say which (B32 round 6, S-i).
 */
export function upgradeVolumes(
  databasePath: string,
  backupDirectory: string,
  disk: UpgradeDisk = SYSTEM_DISK,
): UpgradeVolume[] {
  const folders = [
    { name: "database", directory: dirname(resolve(databasePath)) },
    { name: "backup", directory: resolve(backupDirectory) },
    { name: "temporary", directory: resolve(disk.temporaryDirectory()) },
  ] as const;
  const volumes = new Map<string, Array<UpgradeVolume["folders"][number]>>();
  for (const folder of folders) {
    const id = disk.volume(folder.directory) ?? `unknown:${folder.directory}`;
    volumes.set(id, [...(volumes.get(id) ?? []), folder]);
  }
  return [...volumes.values()].map((on) => ({ folders: on, freeBytes: disk.free(on[0]!.directory) }));
}

/**
 * The size of the transaction's journal next to the database, when one is there. Only the two kinds of journal count:
 * `-shm` is an index of the WAL, not a journal, so this is a subset of the side files on purpose.
 */
export function journalBytesOnDisk(databasePath: string, suffixes = ["-wal", "-journal"]): number {
  for (const suffix of suffixes) {
    try {
      const { size } = statSync(`${databasePath}${suffix}`);
      if (size > 0) return size;
    } catch {
      // No journal of this kind.
    }
  }
  return 0;
}
