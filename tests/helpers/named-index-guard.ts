import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach } from "vitest";
import * as schema from "../../packages/storage/src/database-schema.js";

// What SQLite is asked, not what the source says: a statement product code prepares may name an index only through
// `NAMED_READ_INDEXES` (`throughIndex`), whatever case, spacing or string joining built its text. The source check in
// `session-list-plans.test.ts` reads the files; this one reads every statement a test makes the product prepare. SQL
// a test prepares itself is free to name any index.

// The issue-repro check runs this setup against the base build too, whose source may have no list: there it checks
// nothing, since the contract is this build's.
const NAMED_READ_INDEXES: Readonly<Record<string, unknown>> | undefined = (
  schema as { NAMED_READ_INDEXES?: Readonly<Record<string, unknown>> }
).NAMED_READ_INDEXES;
const HINT = /\bINDEXED\s+BY\s+["'`[]?(\w+)/gi;
const LISTED = new Set(Object.keys(NAMED_READ_INDEXES ?? {}).map((name) => name.toLowerCase()));
/** A stack frame in a package's or an app's source. */
const PRODUCT_FRAME = /[\\/](?:packages|apps)[\\/][^\\/]+[\\/]src[\\/]/;
const THIS_FILE = /named-index-guard/;
const unlisted: string[] = [];

/** Whether the code that called `prepare` or `close` is product code: the first stack frame outside this file. */
function preparedByProduct(): boolean {
  const caller = (new Error().stack ?? "")
    .split("\n")
    .slice(1)
    .find((frame) => !THIS_FILE.test(frame));
  return caller !== undefined && PRODUCT_FRAME.test(caller);
}

/**
 * The statements that write `sqlite_stat1` without counting in `total_changes()`: ANALYZE, and PRAGMA optimize, which
 * runs it (red team statfree 2, L-4). Every other write to the table is a row change and counts.
 */
const STATISTICS_WRITE = /\bANALYZE\b|\bPRAGMA\s+(?:\w+\s*\.\s*)?optimize\b/i;
/** The connections product code ran such a statement on. */
const statisticsWriters = new WeakSet<DatabaseSync>();

function noteStatisticsWrite(db: DatabaseSync, sql: unknown): void {
  if (typeof sql === "string" && STATISTICS_WRITE.test(sql) && preparedByProduct()) statisticsWriters.add(db);
}

const prepare = DatabaseSync.prototype.prepare;
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (this: DatabaseSync, ...args: Parameters<DatabaseSync["exec"]>) {
  noteStatisticsWrite(this, args[0]);
  return exec.apply(this, args);
};
DatabaseSync.prototype.prepare = function (this: DatabaseSync, ...args: Parameters<DatabaseSync["prepare"]>) {
  const [sql] = args;
  noteStatisticsWrite(this, sql);
  if (NAMED_READ_INDEXES && typeof sql === "string" && /\bINDEXED\s+BY\b/i.test(sql)) {
    const names = [...sql.matchAll(HINT)].map((match) => match[1]!);
    const outside = names.filter((name) => !LISTED.has(name.toLowerCase()));
    if (outside.length > 0 && preparedByProduct()) {
      const message = `Product code named an index outside NAMED_READ_INDEXES (${outside.join(", ")}): ${sql}`;
      unlisted.push(message);
      throw new Error(message);
    }
  }
  return prepare.apply(this, args);
};

// The database has no planner statistics (docs/architecture.md, "資料庫沒有規劃器統計"): a connection product code
// closes after writing to its file leaves `sqlite_stat1` absent or empty, whatever statements it ran (maintenance,
// triggers, SQL built at run time). Checked at close, so it covers every product connection of every test in the suite.
// A connection that wrote nothing (`total_changes()` 0 and no STATISTICS_WRITE statement: the hot-journal probe, a
// backup's verification, the inspection of a file to restore) leaves the file as it found it, before the connection
// that initializes it clears it. A connection a test closes itself is the test's and may hold any statistics.
const withStatistics: string[] = [];
const close = DatabaseSync.prototype.close;
// The statement methods as loaded, so a read probe that wraps them later does not count the guard's own reads.
const get = StatementSync.prototype.get as (this: StatementSync) => unknown;
const read = (db: DatabaseSync, sql: string): Record<string, unknown> | undefined =>
  get.call(prepare.call(db, sql)) as Record<string, unknown> | undefined;
DatabaseSync.prototype.close = function (this: DatabaseSync) {
  if (this.isOpen && preparedByProduct()) {
    let rows: number | undefined;
    try {
      // Never wait on another process's lock at close: a product connection closed while busy (a name lock it could not
      // take within its deadline) would otherwise wait its busy timeout again here, which the product does not do.
      read(this, "PRAGMA busy_timeout = 0");
      const wrote = statisticsWriters.has(this) || (read(this, "SELECT total_changes() AS n") as { n: number }).n > 0;
      rows =
        wrote && read(this, "SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'")
          ? (read(this, "SELECT count(*) AS n FROM sqlite_stat1") as { n: number }).n
          : 0;
    } catch {
      // A connection that cannot read its schema (a damaged or locked file) is closed without a verdict.
    }
    if (rows)
      withStatistics.push(`Product code closed ${this.location() ?? ":memory:"} with ${rows} sqlite_stat1 rows`);
  }
  return close.call(this);
};

/** @internal test-only: takes what the guard found so far, so a test of the guard itself can read it instead of failing. */
export function takeGuardFindings(): string[] {
  return [...unlisted.splice(0), ...withStatistics.splice(0)];
}

// Product code can catch the error and answer anyway; the test still fails.
afterEach(() => {
  const found = takeGuardFindings();
  if (found.length > 0) throw new Error(found.join("\n"));
});
