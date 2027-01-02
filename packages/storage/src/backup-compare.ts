import { statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { pathsReferToSameFile } from "@work-intelligence/shared/file-identity";
import { RestoreDatabaseError } from "./backup.js";
import { openDatabaseConnection } from "./database-connection.js";
import { readDatabaseLineageId } from "./database-lineage.js";
import { rowVerificationSql } from "./query/session-index-sql.js";
import { currentKeyOf, sourceKey, type RestoreExpectation } from "./restore-keys.js";
import { getAppliedSchemaVersions, LATEST_SCHEMA_VERSION } from "./schema-migrations.js";

export type BackupNotComparableReason = "no-current" | "current-unreadable" | "other-schema" | "different-lineage";

/** `expected` is what `restoreDatabase` checks; it stays with the caller and is never shown or logged. */
export type BackupComparison = { readonly expected: RestoreExpectation } & (
  | {
      readonly status: "compared";
      readonly onlyCurrent: number;
      readonly onlyBackup: number;
      readonly stateChanged: number;
    }
  | { readonly status: "not-comparable"; readonly reason: BackupNotComparableReason }
);

// The states the lists filter by. A second void keeps the first one's state.
const STATES_SQL = `SELECT s.id, ${rowVerificationSql("s.verification_json")} AS verification, s.voided_at IS NOT NULL AS voided
  FROM sessions s`;

interface StateRow {
  id: string;
  verification: unknown;
  voided: unknown;
}

function* statesOf(reader: DatabaseSync): Generator<[id: string, state: string]> {
  for (const row of reader.prepare(STATES_SQL).iterate() as Iterable<StateRow>) {
    yield [row.id, `${String(row.verification)}|${String(row.voided)}`];
  }
}

function versionOf(reader: DatabaseSync): number {
  return Math.max(0, ...getAppliedSchemaVersions(reader));
}

/**
 * What restoring `source` over the database would replace, read-only: the three counts over every Session of every
 * project, or why they cannot be told. The source is hashed before it is read here and the restore hashes it after it
 * copied it, so equal hashes put both reads between them. The current side is one snapshot: its revisions, schema,
 * lineage and states. Sessions are paired by ID in a map, never by order (SQLite sorts UTF-8, JavaScript UTF-16).
 * A source that cannot be read, or that is the database itself, throws; O(current + backup) time, O(current) memory.
 */
export function compareBackup(source: string, databasePath: string): BackupComparison {
  // Before the source is opened: closing another handle of the live file drops this process's locks on it.
  if (pathsReferToSameFile(source, databasePath)) {
    throw new RestoreDatabaseError("RESTORE_SAME_FILE", "The file to compare is the current database.");
  }
  const key = sourceKey(source);
  const backup = openDatabaseConnection(source, { readOnly: true });
  try {
    const backupVersion = versionOf(backup);
    const backupLineage = readDatabaseLineageId(backup);
    const present = statSync(databasePath, { throwIfNoEntry: false })?.isFile() === true;
    let currentKey: string | undefined = present ? "unreadable" : "absent";
    let states: Map<string, string> | undefined;
    let reason: BackupNotComparableReason = present ? "current-unreadable" : "no-current";
    if (present) {
      let current: DatabaseSync | undefined;
      try {
        current = openDatabaseConnection(databasePath, { readOnly: true });
        current.exec("BEGIN");
        currentKey = currentKeyOf(current);
        const lineage = readDatabaseLineageId(current);
        // Lineage first: another database is the graver news, whatever format either side has.
        if (lineage === null || lineage !== backupLineage) {
          reason = "different-lineage";
        } else if (versionOf(current) !== LATEST_SCHEMA_VERSION || backupVersion !== LATEST_SCHEMA_VERSION) {
          reason = "other-schema";
        } else {
          states = new Map(statesOf(current));
        }
      } catch {
        // The key read so far still says which file this was.
      } finally {
        current?.close();
      }
    }
    const expected: RestoreExpectation = { source: key, ...(currentKey === undefined ? {} : { current: currentKey }) };
    if (!states) return { status: "not-comparable", reason, expected };
    let onlyBackup = 0;
    let stateChanged = 0;
    for (const [id, state] of statesOf(backup)) {
      const seen = states.get(id);
      if (seen === undefined) onlyBackup += 1;
      else {
        states.delete(id);
        if (seen !== state) stateChanged += 1;
      }
    }
    return { status: "compared", onlyCurrent: states.size, onlyBackup, stateChanged, expected };
  } finally {
    backup.close();
  }
}
