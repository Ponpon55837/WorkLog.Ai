import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { readChangeRevisions } from "./change-revisions.js";
import { openDatabaseConnection } from "./database-connection.js";

/**
 * What a restore was confirmed against: `source` is the backup's bytes, `current` the database it would replace.
 * Without `current`, that database does not count its writes and later changes to it are not checked.
 */
export interface RestoreExpectation {
  readonly source: string;
  readonly current?: string;
}

const CHUNK_BYTES = 1 << 20;

/** Reads the open file from its start, one chunk in memory at a time. */
export function hashOpenFile(hash: ReturnType<typeof createHash>, file: number): void {
  const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
  for (let position = 0, read; (read = readSync(file, chunk, 0, CHUNK_BYTES, position)) > 0; position += read)
    hash.update(chunk.subarray(0, read));
}

function hashFile(hash: ReturnType<typeof createHash>, path: string): void {
  const file = openSync(path, "r");
  try {
    hashOpenFile(hash, file);
  } finally {
    closeSync(file);
  }
}

/** The bytes SQLite reads a backup from. An empty `-wal` holds nothing and is what a read-only open may leave. */
export function sourceKey(path: string): string {
  const hash = createHash("sha256");
  hashFile(hash, path);
  if (statSync(`${path}-wal`, { throwIfNoEntry: false })?.size) {
    hash.update("-wal");
    hashFile(hash, `${path}-wal`);
  }
  return hash.digest("hex");
}

/**
 * Which database a reader has open and how many project-data writes it has had. Never the file's bytes (stopping the
 * service folds the WAL in) and never `audit_revision` (an Agent's read raises it).
 */
export function currentKeyOf(reader: DatabaseSync): string | undefined {
  const { databaseId, dataRevision } = readChangeRevisions(reader);
  // A key must change with every write; with no revision to count them there is none.
  if (databaseId === "") return undefined;
  // Bounded, so a key from a damaged file still fits the message that carries it.
  return `${databaseId.slice(0, 64)}:${dataRevision}`;
}

/** The key of the database at `path`; a missing or unreadable file has one too, so its rescue is bound alike. */
export function currentKey(path: string): string | undefined {
  if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) return "absent";
  let reader: DatabaseSync | undefined;
  try {
    reader = openDatabaseConnection(path, { readOnly: true });
    return currentKeyOf(reader);
  } catch {
    return "unreadable";
  } finally {
    reader?.close();
  }
}
