import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, openSync, readSync, writeSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

/*
 * What state a pre-upgrade backup copies (#676): I(S) = SHA-256 of the database's pages. The connection that makes the
 * copy reads them, through SQLite (`serialize`), under the upgrade's write lock and before its first write, so I(S) and
 * the copy are of one state whatever is still in the WAL, whatever file the name leads to, and wherever the lock-byte
 * page is (SQLite answers it as zeros). Opening the file here instead would be a fault: on POSIX, closing any descriptor
 * of a file drops every lock the process holds on it (fcntl(2)), the write lock included.
 *
 * The backup carries I(S) in a seal after its last page, with the SHA-256 of its own pages. SQLite reads the page count
 * in the header, so what follows the pages is never read, a restore (`VACUUM INTO`) drops it, and an older version sees
 * an ordinary backup. One file, published whole by one link: no list beside it can be lost, name a file that is gone,
 * or be written by two databases at once.
 */

const CHUNK_BYTES = 1 << 20;
const SEAL = /^wi-backup-source-1 ([0-9a-f]{64}) ([0-9a-f]{64})\n$/;
const SEAL_BYTES = "wi-backup-source-1 ".length + 64 + 1 + 64 + 1;

/**
 * I(S), or `undefined` when it cannot be told (SQLite hands over at most 2 GiB, in memory): the caller then writes a new
 * backup. `db` is the connection the copy is made through.
 */
export function readBackupSource(db: DatabaseSync): string | undefined {
  try {
    return createHash("sha256").update(db.serialize()).digest("hex");
  } catch {
    return undefined;
  }
}

/** SHA-256 of the first `length` bytes behind `fd`. */
function hashFile(fd: number, length: number): string {
  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
  for (let position = 0; position < length;) {
    const read = readSync(fd, chunk, 0, Math.min(CHUNK_BYTES, length - position), position);
    if (read === 0) throw new Error("The file ended while it was read.");
    hash.update(chunk.subarray(0, read));
    position += read;
  }
  return hash.digest("hex");
}

/** Appends the seal to a finished copy that has not been published yet and that no connection has open. */
export function sealBackup(file: string, source: string): void {
  const fd = openSync(file, constants.O_RDWR);
  try {
    const { size } = fstatSync(fd);
    const seal = Buffer.from(`wi-backup-source-1 ${source} ${hashFile(fd, size)}\n`, "latin1");
    if (writeSync(fd, seal, 0, seal.length, size) !== seal.length) throw new Error("The seal was not written whole.");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The seal at the end of the file behind `fd`, and how many bytes come before it: all of them when there is none. */
function sealOf(fd: number): { source: string; pages: string; length: number } | { length: number } {
  const { size } = fstatSync(fd);
  const text = Buffer.alloc(SEAL_BYTES);
  if (size > SEAL_BYTES && readSync(fd, text, 0, SEAL_BYTES, size - SEAL_BYTES) === SEAL_BYTES) {
    const seal = SEAL.exec(text.toString("latin1"));
    if (seal) return { source: seal[1]!, pages: seal[2]!, length: size - SEAL_BYTES };
  }
  return { length: size };
}

/** Whether the file behind `fd` says it is a copy of `source` and its pages are still the ones that were sealed. */
export function isSealedCopyOf(fd: number, source: string): boolean {
  const seal = sealOf(fd);
  return "source" in seal && seal.source === source && seal.pages === hashFile(fd, seal.length);
}

/**
 * Whether two copies hold the same pages, sealed or not. `VACUUM INTO` writes the same pages for the same state, so a
 * finished copy shows this even where the state itself could not be named (`readBackupSource`).
 */
export function haveSamePages(left: number, right: number): boolean {
  const { length } = sealOf(left);
  return sealOf(right).length === length && hashFile(left, length) === hashFile(right, length);
}
