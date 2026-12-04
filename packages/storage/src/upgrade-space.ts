import { existsSync, statfsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/*
 * The upgrade is one transaction, so a disk that fills during it rolls it back whole (SQLITE_FULL) and the file stays as
 * it was: free space is a matter of failing early, not of correctness. Only what the upgrade certainly writes is checked
 * before it starts, the pre-migration backup, because a guess that refused an upgrade which would have fit is worse than
 * a full disk found during the transaction (B32 round 3, MF-1/S-6).
 */
const BACKUP_MARGIN_BYTES = 64 * 1024 * 1024;

export type FreeBytes = (directory: string) => number | undefined;

export interface UpgradeSpaceShortfall {
  readonly neededBytes: number;
  readonly freeBytes: number;
}

function nearestExisting(directory: string): string {
  let current = resolve(directory);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
  return current;
}

const freeBytesOnVolume: FreeBytes = (directory) => {
  try {
    const { bavail, bsize } = statfsSync(directory);
    return Number(bavail) * Number(bsize);
  } catch {
    return undefined;
  }
};

/**
 * The bytes the pre-migration backup (`VACUUM INTO`) writes at most: the committed pages in use. Read on the connection,
 * so a write-ahead log left by an interrupted transaction, whose frames never committed and which the upgrade reuses,
 * counts for nothing.
 */
function backupBytes(db: DatabaseSync): number {
  const read = (pragma: string) => Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get() ?? {})[0] ?? 0);
  return Math.max(0, read("page_count") - read("freelist_count")) * read("page_size");
}

/**
 * The backup folder's volume when it has less free space than the backup copy plus a fixed margin, else undefined (also
 * when the volume cannot say: the upgrade then runs, and a full disk still rolls it back whole).
 */
export function backupSpaceShortfall(
  db: DatabaseSync,
  backupDirectory: string,
  freeBytes: FreeBytes = freeBytesOnVolume,
): UpgradeSpaceShortfall | undefined {
  const neededBytes = backupBytes(db) + BACKUP_MARGIN_BYTES;
  const free = freeBytes(nearestExisting(backupDirectory));
  return free !== undefined && free < neededBytes ? { neededBytes, freeBytes: free } : undefined;
}

/** The size of the transaction's journal next to the database once a write failed, when one is there. */
export function journalBytesAtFailure(databasePath: string): number | undefined {
  for (const suffix of ["-wal", "-journal"]) {
    try {
      const { size } = statSync(`${databasePath}${suffix}`);
      if (size > 0) return size;
    } catch {
      // No journal of this kind.
    }
  }
  return undefined;
}
