import { existsSync, statfsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * The upgrade's write-ahead log at COMMIT, as a share of the file it upgrades (database plus its WAL), from the B32
 * scale bench of a schema 46 file: variant W, every stored time respelled and every index copy following it, left
 * 0.94 of the file at tier L (2.04 GiB of 2.18 GiB) and 0.92 at tier S; variant T left 0.55 and 0.43. The log only grows
 * inside the one transaction, so the size at COMMIT is the peak. Rounded up to the whole file.
 */
export const UPGRADE_WAL_PEAK_FRACTION = 1;
export const UPGRADE_SPACE_MARGIN_MIN_BYTES = 64 * 1024 * 1024;
export const UPGRADE_SPACE_MARGIN_FRACTION = 0.1;

export interface UpgradeSpaceNeed {
  /** Free bytes the database's volume needs: the WAL peak, plus the backup when it is written to the same volume. */
  readonly databaseVolume: number;
  /** Free bytes the backup folder's volume needs when it is another volume; 0 on the same one. */
  readonly backupVolume: number;
}

export type FreeBytes = (directory: string) => number | undefined;

/**
 * What an upgrade writes before it commits: the pre-migration backup (a `VACUUM INTO` copy, at most the file) and the
 * WAL. A margin covers the rest SQLite writes on the way (index builds, the `-shm`).
 */
export function upgradeSpaceNeeded(fileBytes: number, backupOnSameVolume: boolean): UpgradeSpaceNeed {
  const margin = Math.max(UPGRADE_SPACE_MARGIN_MIN_BYTES, Math.ceil(fileBytes * UPGRADE_SPACE_MARGIN_FRACTION));
  const wal = Math.ceil(fileBytes * UPGRADE_WAL_PEAK_FRACTION) + margin;
  const backup = fileBytes + margin;
  return backupOnSameVolume
    ? { databaseVolume: wal + fileBytes, backupVolume: 0 }
    : { databaseVolume: wal, backupVolume: backup };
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

export const freeBytesOnVolume: FreeBytes = (directory) => {
  try {
    const { bavail, bsize } = statfsSync(directory);
    return Number(bavail) * Number(bsize);
  } catch {
    return undefined;
  }
};

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function deviceOf(path: string): number | bigint | undefined {
  try {
    return statSync(path).dev;
  } catch {
    return undefined;
  }
}

export interface UpgradeSpaceShortfall {
  readonly neededBytes: number;
  readonly freeBytes: number;
}

/**
 * The first volume that has less free space than the upgrade of `databasePath` needs, or undefined when both have
 * enough or a volume cannot say (the upgrade then runs, and a full disk still rolls it back whole).
 */
export function upgradeSpaceShortfall(
  databasePath: string,
  backupDirectory: string,
  freeBytes: FreeBytes = freeBytesOnVolume,
): UpgradeSpaceShortfall | undefined {
  const databaseFolder = dirname(resolve(databasePath));
  const backupFolder = nearestExisting(backupDirectory);
  const databaseDevice = deviceOf(databaseFolder);
  const sameVolume = databaseDevice !== undefined && databaseDevice === deviceOf(backupFolder);
  const need = upgradeSpaceNeeded(sizeOf(databasePath) + sizeOf(`${databasePath}-wal`), sameVolume);
  for (const [folder, needed] of [
    [databaseFolder, need.databaseVolume],
    [backupFolder, need.backupVolume],
  ] as const) {
    if (needed === 0) continue;
    const free = freeBytes(folder);
    if (free !== undefined && free < needed) return { neededBytes: needed, freeBytes: free };
  }
  return undefined;
}
