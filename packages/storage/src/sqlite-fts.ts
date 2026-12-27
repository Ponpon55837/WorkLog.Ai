import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { compareSqliteVersions, parseSqliteVersion } from "@work-intelligence/shared/sqlite-version";
import { readsOnlyCommitted } from "./sqlite-transaction.js";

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
 * The numbers of a record of SQLite varints: seven bits a byte, highest first, the last byte of each below 0x80.
 * Undefined when the bytes end inside one or one is no exact number here.
 */
function varints(bytes: Uint8Array): number[] | undefined {
  const values: number[] = [];
  let value = 0;
  for (const byte of bytes) {
    value = value * 128 + (byte & 0x7f);
    if (!Number.isSafeInteger(value)) return undefined;
    if (byte < 0x80) {
      values.push(value);
      value = 0;
    }
  }
  return (bytes.at(-1) ?? 0) < 0x80 ? values : undefined;
}

/** The first SQLite whose contentless-delete tables take a deleted row off the averages record (fts5_storage.c). */
const ROW_COUNT_KEPT_SINCE = { major: 3, minor: 54, patch: 0 };

/**
 * Whether the row count FTS5 keeps can be believed under this SQLite; not under one whose version is unknown.
 * @internal test-only outside this module
 */
export function keepsRowCount(sqlite: string | undefined): boolean {
  const version = parseSqliteVersion(sqlite ?? "");
  return version !== null && compareSqliteVersions(version, ROW_COUNT_KEPT_SINCE) >= 0;
}

/**
 * How many rows a full-text table has. FTS5 keeps the number, and ranks by it, in its averages record: the rows, then
 * the tokens of each column; empty in a table without rows (https://www.sqlite.org/fts5.html, "The %_data Table"). It
 * writes the record at the COMMIT, so a connection that is writing counts the rows, as does any under an SQLite that
 * miscounts (`keepsRowCount`) or when the record is not of that form.
 */
export function fullTextRowCount(db: DatabaseSync, table: string, columns = 1): number {
  if (keepsRowCount(process.versions.sqlite) && readsOnlyCommitted(db)) {
    const record = db.prepare(`SELECT block FROM ${table}_data WHERE id = 1`).get() as { block: unknown } | undefined;
    const numbers = record?.block instanceof Uint8Array ? varints(record.block) : undefined;
    if (numbers?.length === 0) return 0;
    if (numbers?.length === columns + 1) return numbers[0]!;
  }
  // The narrowest B-tree with one row each.
  return (db.prepare(`SELECT COUNT(*) AS rows FROM ${table}_docsize`).get() as { rows: number }).rows;
}

/** The full-text table among a projection's tables, if it has one. */
export function fullTextTable(tables: readonly string[]): string | undefined {
  return tables.find((table) => table.endsWith("_fts"));
}

/*
 * A delete only marks a full-text row as gone, in a tombstone page of each segment that holds the row's words. The words
 * leave with the segment, when a merge has written a new one without them, and its tombstone pages leave with it. So
 * with S = the segments with tombstone pages when a deletion commits:
 *
 *   a segment holds words of a deleted row  ⟹  it is in S and has tombstone pages still
 *
 * and once every segment of S has lost them, no word is left. A segment that later takes the id of one in S can only
 * make this true later. (SQLite's fts5_index.c: a page's id is the segment above 37 bits, 2^16 more for a tombstone's.)
 */
const SEGMENT_SHIFT = 37;
const FIRST_TOMBSTONE_PAGE = "9007199254740992";
/** Pages one merge statement writes at most, so that a slice can stop between two. */
const MERGE_PAGES = 64;

/** The segments of a contentless-delete table that have tombstone pages, one range of the primary key. */
export function tombstonedSegments(db: DatabaseSync, table: string): number[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT id >> ${SEGMENT_SHIFT} AS segment FROM ${table}_data WHERE id >= ${FIRST_TOMBSTONE_PAGE} ORDER BY 1`,
    )
    .all() as Array<{ segment: number }>;
  return rows.map(({ segment }) => segment);
}

/** What `automerge` is when the table's configuration does not say (https://www.sqlite.org/fts5.html). */
const DEFAULT_AUTOMERGE = 4;

/**
 * Runs deletions with no merge at their COMMIT: SQLite merges segments there by itself, more of them the more rows were
 * deleted, while the transaction holds the write lock. Setting the value back writes out what `operation` left in memory
 * first, so nothing is left to merge at the COMMIT, and the writes after it merge as before.
 */
export function withoutAutomerge(db: DatabaseSync, table: string, operation: () => void): void {
  const setting = db.prepare(`SELECT v FROM ${table}_config WHERE k = 'automerge'`).get() as { v: number } | undefined;
  // Cast: a number is bound as a REAL, which this setting refuses.
  const set = db.prepare(`INSERT INTO ${table}(${table}, rank) VALUES ('automerge', CAST(? AS INTEGER))`);
  withFtsWrites(db, () => {
    runFtsWrite(set, 0);
    try {
      operation();
    } finally {
      runFtsWrite(set, setting?.v ?? DEFAULT_AUTOMERGE);
    }
  });
}

/**
 * One bounded step of merging a full-text table into one segment. A positive count goes on with a merge in progress; when
 * that has nothing to do, a negative one begins to merge every segment there is. False when neither changed anything.
 */
export function mergeFtsStep(db: DatabaseSync, table: string): boolean {
  const merge = db.prepare(`INSERT INTO ${table}(${table}, rank) VALUES ('merge', ?)`);
  const changes = db.prepare("SELECT total_changes() AS n");
  const total = () => (changes.get() as { n: number }).n;
  // The statement itself counts as one change (https://www.sqlite.org/fts5.html#the_merge_command).
  const moves = (pages: number): boolean => {
    const before = total();
    runFtsWrite(merge, pages);
    return total() - before >= 2;
  };
  let moved = false;
  withFtsWrites(db, () => {
    moved = moves(MERGE_PAGES) || moves(-MERGE_PAGES);
  });
  return moved;
}
