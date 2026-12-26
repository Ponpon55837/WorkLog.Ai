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
  table.endsWith("_fts") ? `INSERT INTO ${table}(${table}) VALUES ('delete-all')` : `DELETE FROM ${table}`;

/**
 * Every write to an FTS5 table goes through here: whether `operation` returns or throws (a delete that finds the disk
 * full has already written tombstones), the connection's last insert rowid is one that `run()` can report again.
 *
 * Prepared rather than exec'd so a read probe counts the work; `all()` because `run()` itself reports the out-of-range
 * rowid this replaces.
 */
export function withFtsWrites(db: DatabaseSync, operation: () => void): void {
  try {
    operation();
  } finally {
    db.prepare("CREATE TEMP TABLE IF NOT EXISTS work_intelligence_rowid_reset (id INTEGER PRIMARY KEY)").all();
    db.prepare("INSERT OR REPLACE INTO temp.work_intelligence_rowid_reset (id) VALUES (1)").all();
  }
}

/**
 * A delete only marks a full-text row as gone; its words stay until segments are merged. `optimize` merges them all, in
 * O(size of the index), on each permanent deletion (which already copies the whole database as its backup).
 */
export function mergeFtsSegments(db: DatabaseSync, table: "search_fts" | "session_text_fts"): void {
  withFtsWrites(db, () => runFtsWrite(db.prepare(`INSERT INTO ${table}(${table}) VALUES ('optimize')`)));
}
