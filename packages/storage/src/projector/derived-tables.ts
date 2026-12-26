/*
 * What is derived from the facts for a projection (#659) and can therefore be forgotten whole: the change queue, the
 * framework's bookkeeping and every projection's own tables and aggregates.
 */
import type { DatabaseSync } from "node:sqlite";
import { emptyDerivedTableSql, withFtsWrites } from "../sqlite-fts.js";

/**
 * A new table of a projection joins here: the coverage test keeps this list equal to the derived tables of the schema.
 *
 * @internal test-only: the product reads it through `clearDerived`.
 */
export const DERIVED_TABLES = [
  "record_changes",
  "projection_state",
  "projection_skips",
  "projection_walks",
  "session_paths",
  "path_stats",
  "search_chunks",
  "search_paths",
  "search_fts",
  "session_texts",
  "session_text_fts",
  "pending_items",
  "pending_sessions",
  "pending_paths",
  "pending_path_sessions",
  "pending_text_fts",
] as const;

/**
 * Forgets everything derived, in the caller's transaction, so every projection builds again from the facts: no state row
 * means "to be built". Every step that changes facts without the change triggers calls this in the transaction that
 * changes them, whatever this build runs, so it follows the tables that exist (none before migration 76). Cost: one
 * DELETE per table, O(rows).
 */
export function clearDerived(db: DatabaseSync): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  withFtsWrites(db, () => {
    for (const table of DERIVED_TABLES) if (exists.get(table)) db.exec(emptyDerivedTableSql(table));
  });
}
