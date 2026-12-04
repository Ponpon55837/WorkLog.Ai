import { existsSync, statfsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/*
 * The disk space an upgrade writes, from the file's own page counts (B32 round 4, MF-A). The upgrade is one write
 * transaction, so what it writes next to the database is bounded by how many pages the database has when it commits:
 * SQLite writes each changed page once into the transaction's WAL (a page the same transaction wrote before is
 * overwritten in place), the WAL index holds one entry per frame, and the checkpoint grows the main file by the pages
 * added. That page count is capped for the transaction (`PRAGMA max_page_count`), so a migration that would grow the file
 * past the room there is fails with SQLITE_FULL, and rolls back whole, before the disk is full. Before the transaction,
 * the pre-migration backup (the committed pages) and the WAL of rewriting every page the file has must fit, on the
 * backup folder's volume and the database's volume, added up when they are one volume.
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
}

interface UpgradeSpaceShortfall {
  readonly neededBytes: number;
  readonly freeBytes: number;
  /** The backup copy's share of `neededBytes`, when the backup folder is on this volume. */
  readonly backupBytes: number;
  /** Whether this is the database's volume (else the backup folder's, on another volume). */
  readonly databaseVolume: boolean;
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
};

function pragmaNumber(db: DatabaseSync, pragma: string): number {
  return Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get() ?? {})[0] ?? 0);
}

/**
 * The most the upgrade's transaction can add next to the database if the database has `pages` pages when it commits:
 * its WAL (every page once, plus the commit frame), the WAL index, and the main file's growth past `currentPages`.
 * @internal test-only (exported)
 */
export function journalBytesFor(pages: number, currentPages: number, pageSize: number): number {
  const frames = pages + 1;
  const walBytes = WAL_HEADER_BYTES + frames * (pageSize + WAL_FRAME_HEADER_BYTES);
  const indexBlocks = 1 + Math.ceil(Math.max(0, frames - WAL_INDEX_FIRST_BLOCK_FRAMES) / WAL_INDEX_BLOCK_FRAMES);
  return walBytes + indexBlocks * WAL_INDEX_BLOCK_BYTES + Math.max(0, pages - currentPages) * pageSize;
}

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

/**
 * Whether the upgrade of the file `db` holds fits, and the page count its transaction may reach. Read on the connection,
 * so a WAL left by an interrupted transaction (frames never committed, which the upgrade reuses) counts for nothing; its
 * bytes on disk are already outside the free space.
 */
export function planUpgradeSpace(
  db: DatabaseSync,
  databasePath: string,
  backupDirectory: string,
  disk: UpgradeDisk = SYSTEM_DISK,
): UpgradeSpacePlan {
  const pageSize = pragmaNumber(db, "page_size");
  const pages = pragmaNumber(db, "page_count");
  const backupBytes = Math.max(0, pages - pragmaNumber(db, "freelist_count")) * pageSize;
  const databaseDirectory = dirname(resolve(databasePath));
  const databaseVolume = disk.volume(databaseDirectory);
  const sameVolume = databaseVolume !== undefined && databaseVolume === disk.volume(backupDirectory);
  const backupFree = sameVolume ? undefined : disk.free(backupDirectory);
  if (backupFree !== undefined && backupFree < backupBytes + UPGRADE_HEADROOM_BYTES) {
    return {
      fits: false,
      shortfall: {
        neededBytes: backupBytes + UPGRADE_HEADROOM_BYTES,
        freeBytes: backupFree,
        backupBytes,
        databaseVolume: false,
      },
    };
  }
  const databaseFree = disk.free(databaseDirectory);
  if (databaseFree === undefined) return { fits: true, backupBytes, maxPageCount: undefined };
  const backupShare = sameVolume ? backupBytes : 0;
  const neededBytes = backupShare + journalBytesFor(pages, pages, pageSize) + UPGRADE_HEADROOM_BYTES;
  if (databaseFree < neededBytes) {
    return {
      fits: false,
      shortfall: { neededBytes, freeBytes: databaseFree, backupBytes: backupShare, databaseVolume: true },
    };
  }
  const room = databaseFree - backupShare - UPGRADE_HEADROOM_BYTES;
  return { fits: true, backupBytes, maxPageCount: largestPageCount(room, pages, pageSize) };
}

/** The size of the transaction's journal next to the database, when one is there. */
export function journalBytesOnDisk(databasePath: string): number {
  for (const suffix of ["-wal", "-journal"]) {
    try {
      const { size } = statSync(`${databasePath}${suffix}`);
      if (size > 0) return size;
    } catch {
      // No journal of this kind.
    }
  }
  return 0;
}
