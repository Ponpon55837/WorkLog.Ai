import { statSync } from "node:fs";

/** Null when the files cannot be read: nothing is claimed about them then. */
export function databaseFingerprint(path: string): string | null {
  try {
    const main = statSync(path);
    // In WAL mode a committed write can sit in `-wal` with the main file untouched; an empty one holds nothing.
    const wal = statSync(`${path}-wal`, { throwIfNoEntry: false });
    return `${main.ino}:${main.size}:${main.mtimeMs}:${wal?.size ? `${wal.size}:${wal.mtimeMs}` : ""}`;
  } catch {
    return null;
  }
}
