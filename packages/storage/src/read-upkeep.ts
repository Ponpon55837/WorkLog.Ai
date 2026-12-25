import { isDatabaseSchemaChangedError } from "./schema-write-gate.js";
import { databaseUnavailableReason } from "./sqlite-errors.js";

/**
 * Upkeep on a read path: what a read tidies or applies before it answers. The read does not depend on it, so it is
 * given up when this process cannot write now: another process migrated the database, the write lock is taken, the disk
 * is full, or the file is read-only. Every other error is a defect and is thrown.
 */
export function runReadUpkeep(operation: () => void): void {
  try {
    operation();
  } catch (error) {
    if (!isDatabaseSchemaChangedError(error) && !databaseUnavailableReason(error)) throw error;
  }
}
