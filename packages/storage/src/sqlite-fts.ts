import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";

/*
 * A contentless_delete FTS5 table writes tombstone rowids above 2^53, which become the connection's last insert rowid;
 * StatementSync.run() then rejects it with ERR_OUT_OF_RANGE until a normal insert replaces the value.
 */

export function runFtsWrite(statement: StatementSync, ...parameters: SQLInputValue[]): void {
  statement.all(...parameters);
}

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
 * Empties derived tables in the caller's transaction. `DELETE` keeps the averages an FTS5 table already holds, right or
 * wrong; `delete-all` forgets those with the rows. Whole tables are freed at once, and with `secure_delete` on every
 * freed page is written once more, zeroed, in this one transaction, so it is off for them. `zeroed` leaves it as the
 * connection has it: for tables that may hold what is no longer among the facts when no VACUUM follows for certain.
 */
export function emptyDerivedTables(
  db: DatabaseSync,
  tables: readonly string[],
  { zeroed = false }: { zeroed?: boolean } = {},
): void {
  const { secure_delete: setting } = db.prepare("PRAGMA secure_delete").get() as { secure_delete: number };
  if (!zeroed) db.exec("PRAGMA secure_delete = OFF");
  try {
    withFtsWrites(db, () => {
      for (const table of tables) {
        db.exec(
          table.endsWith("_fts") ? `INSERT INTO ${table}(${table}) VALUES ('delete-all')` : `DELETE FROM ${table}`,
        );
      }
    });
  } finally {
    db.exec(`PRAGMA secure_delete = ${setting}`);
  }
}

/**
 * A delete only marks a full-text row as gone; its words stay until segments are merged. `optimize` merges them all, in
 * O(size of the index), on each permanent deletion (which already copies the whole database as its backup).
 */
export function mergeFtsSegments(db: DatabaseSync, table: "search_fts" | "session_text_fts"): void {
  withFtsWrites(db, () => runFtsWrite(db.prepare(`INSERT INTO ${table}(${table}) VALUES ('optimize')`)));
}
