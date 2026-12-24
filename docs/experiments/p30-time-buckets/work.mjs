// How work is counted: executions, returned rows and VM steps by the statements themselves, the rows a statement
// visits by the same ranges counted, and 4 KiB pages by what a cold connection reads from the file.
import { readFileSync, statSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { Meter } from "./readers.mjs";

const PAGE = 4096;
const FRAME = PAGE + 24;
const WAL_HEADER = 32;

/**
 * The statement with its select list counted instead: how many Sessions, buckets or intervals its ranges hold. For the
 * tree it is the intervals found. A page stops at its limit, so its rows are not counted this way.
 */
function visited(database, [sql, parameters]) {
  if (sql.includes("p30_longest l")) return 0;
  const from = sql.slice(sql.search(/ FROM (json_each|\()/)).replace(/GROUP BY day\.key.*$/s, "");
  return database
    .prepare(`SELECT COUNT(*) AS n ${from.replace("(s.started_at <", "(1 OR s.started_at <")}`)
    .get(...parameters).n;
}

const bytesRead = () => Number(/rchar: (\d+)/.exec(readFileSync("/proc/self/io", "utf8"))[1]);

/** Pages a new connection with an empty cache reads for the same statements; undefined where /proc is not there. */
function coldPages(file, statements) {
  if (process.platform !== "linux") return undefined;
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    database.exec("PRAGMA cache_size = -2000000; PRAGMA mmap_size = 0");
    const prepared = statements.map(([sql, parameters]) => [database.prepare(sql), parameters]);
    const before = bytesRead();
    for (const [statement, parameters] of prepared) statement.all(...parameters);
    return Math.floor((bytesRead() - before) / PAGE);
  } finally {
    database.close();
  }
}

export function measureRead(database, file, read) {
  const meter = new Meter(database);
  read(meter);
  meter.reset();
  const started = performance.now();
  read(meter);
  const ms = Number((performance.now() - started).toFixed(2));
  const { executions, returned, steps, statements } = meter;
  const paged = statements.some(([sql]) => sql.startsWith("SELECT s.id"));
  const rows = paged ? undefined : statements.reduce((sum, statement) => sum + visited(database, statement), 0);
  return { executions, returned, visited: rows, steps, pages: coldPages(file, statements), ms };
}

const changes = (database) => database.prepare("SELECT total_changes() AS n").get().n;

/** One committed write: its VM steps with every trigger, the rows it changed, the WAL frames of its commit. */
export function measureWrite(database, file, write) {
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const before = changes(database);
  let steps = 0;
  const run = (sql, ...parameters) => {
    const statement = database.prepare(sql);
    statement.run(...parameters);
    steps += statement.stat("vmStep");
  };
  database.exec("BEGIN IMMEDIATE");
  write(run);
  database.exec("COMMIT");
  const pages = Math.round((statSync(`${file}-wal`).size - WAL_HEADER) / FRAME);
  return { steps, rows: changes(database) - before, pages };
}

/** Rows and pages of every table and index a design keeps. */
export function sizeOf(database, tables) {
  const pages = database.prepare(
    `SELECT COALESCE(SUM(pageno IS NOT NULL), 0) AS n FROM dbstat
     WHERE name IN (SELECT name FROM sqlite_schema WHERE name = ?1 OR tbl_name = ?1)`,
  );
  return tables.reduce((sum, table) => sum + pages.get(table).n, 0);
}
