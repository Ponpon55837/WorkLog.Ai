import type { DatabaseSync } from "node:sqlite";
import { quoteIdentifier } from "./stored-times.js";

/** The value of the data revision counter, as triggers read it. */
export const CURRENT_REVISION_SQL = "(SELECT data_revision FROM change_revisions WHERE singleton = 1)";

/**
 * Drops every trigger on `table` and returns their SQL in the order they were made, so that running it again gives the
 * same triggers, firing in the same order.
 */
function takeTableTriggers(db: DatabaseSync, table: string): string[] {
  const triggers = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? ORDER BY rowid")
    .all(table) as Array<{ name: string; sql: string }>;
  for (const trigger of triggers) db.exec(`DROP TRIGGER ${quoteIdentifier(trigger.name)}`);
  return triggers.map((trigger) => trigger.sql);
}

/** Runs `write` with no trigger on `table`: it moves no data revision, stamp or queue. Inside the caller's transaction. */
export function withoutTableTriggers(db: DatabaseSync, table: string, write: () => void): void {
  const triggers = takeTableTriggers(db, table);
  write();
  for (const sql of triggers) db.exec(sql);
}
