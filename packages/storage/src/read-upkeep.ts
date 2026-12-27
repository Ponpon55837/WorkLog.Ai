import { isDatabaseSchemaChangedError } from "./schema-write-gate.js";
import { databaseUnavailableReason } from "./sqlite-errors.js";

/** The error a piece of upkeep was given up on; undefined when it ran to its end. */
export type GaveUp = Error | undefined;

/**
 * Upkeep on a read path: what a read tidies or applies before it answers. The read does not depend on it, so it is
 * given up when this process cannot write now: another process migrated the database, the write lock is taken, the disk
 * is full, or the file is read-only. Every other error is a defect and is thrown.
 */
export function runReadUpkeep(operation: () => void): GaveUp {
  try {
    operation();
    return undefined;
  } catch (error) {
    const cannotWrite = isDatabaseSchemaChangedError(error) || databaseUnavailableReason(error) !== undefined;
    if (error instanceof Error && cannotWrite) return error;
    throw error;
  }
}
