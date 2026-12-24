import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";

/*
 * A contentless_delete FTS5 table writes tombstone rowids above 2^53, which become the connection's last insert rowid;
 * StatementSync.run() then rejects it with ERR_OUT_OF_RANGE until a normal insert replaces the value.
 */

export function runFtsWrite(statement: StatementSync, ...parameters: SQLInputValue[]): void {
  statement.all(...parameters);
}

/**
 * The statement that empties a derived table. `DELETE` keeps the averages an FTS5 table already holds, right or wrong;
 * `delete-all` forgets those with the rows.
 */
export const emptyDerivedTableSql = (table: string): string =>
  table === "search_fts" ? "INSERT INTO search_fts(search_fts) VALUES ('delete-all')" : `DELETE FROM ${table}`;

/** Call after FTS writes and again after their transaction commits, because merges at commit can write tombstones. */
/*
 * Prepared rather than exec'd so a read probe counts the work; `all()` because `run()` itself reports the out-of-range
 * rowid this replaces.
 */
export function resetLastInsertRowid(db: DatabaseSync): void {
  db.prepare("CREATE TEMP TABLE IF NOT EXISTS work_intelligence_rowid_reset (id INTEGER PRIMARY KEY)").all();
  db.prepare("INSERT OR REPLACE INTO temp.work_intelligence_rowid_reset (id) VALUES (1)").all();
}
