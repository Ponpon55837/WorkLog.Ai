/*
 * What is derived from the facts for a projection (#659) and can therefore be forgotten whole: the change queue, the
 * framework's bookkeeping and every projection's own tables and aggregates.
 */
import type { DatabaseSync } from "node:sqlite";
import { emptyDerivedTables } from "../sqlite-fts.js";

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
  "session_path_sets",
  "session_paths",
  "path_stats",
  "graph_file_totals",
  "knowledge_applies",
  "knowledge_waiting",
  "search_documents",
  "search_raw_chunks",
  "search_paths",
  "search_path_refs",
  "search_fts",
  "session_texts",
  "session_text_fts",
  "knowledge_page_state",
  "knowledge_page_sources",
  "knowledge_page_projects",
  "knowledge_page_waiting",
  "knowledge_page_counts",
] as const;

/**
 * Forgets everything derived, in the caller's transaction, so every projection builds again from the facts: no state row
 * means "to be built". Every step that changes facts without the change triggers calls this in the transaction that
 * changes them, whatever this build runs, so it follows the tables that exist (none before migration 76). Every caller
 * keeps other processes out, and may hold text that is no longer among the facts, so the freed pages are zeroed. Cost:
 * one DELETE per table, O(rows).
 */
export function clearDerived(db: DatabaseSync): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  emptyDerivedTables(
    db,
    DERIVED_TABLES.filter((table) => exists.get(table)),
    { zeroed: true },
  );
}

/**
 * Forgets everything derived in a database that still owes a purge (`owed_segments`), whichever build keeps its indexes,
 * and rewrites it: with no other process to wait for the merges, building the projections again is the shorter way.
 * `db`: open for writing, and no one else's.
 */
export function clearOwedDerived(db: DatabaseSync): void {
  // Not in a schema before migration 79.
  const column = "SELECT 1 FROM pragma_table_info('projection_state') WHERE name = 'owed_segments'";
  if (!db.prepare(column).get()) return;
  if (!db.prepare("SELECT 1 FROM projection_state WHERE owed_segments IS NOT NULL").get()) return;
  db.exec("BEGIN");
  clearDerived(db);
  db.exec("COMMIT; VACUUM");
}
