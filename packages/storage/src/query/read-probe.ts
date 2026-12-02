import type { DatabaseSync, StatementSync } from "node:sqlite";

export interface ReadProbeSqlTotals {
  executions: number;
  rows: number;
  /** Of `rows`: the rows a sort before the LIMIT read beyond the ones it returned. */
  sortedRows: number;
  bytes: number;
  ms: number;
}

export interface ReadProbeTotals {
  statements: number;
  executions: number;
  /** Rows returned, plus the rows a sorted page read had to read and sort to find its page (`sortedRows`). */
  rows: number;
  sortedRows: number;
  bytes: number;
  bySql: Map<string, ReadProbeSqlTotals>;
}

/** A trailing `LIMIT ?` or `LIMIT n`, with an optional `OFFSET`: how a page read ends. */
const PAGE_CLAUSE = /\sLIMIT\s+(\?\d*|\d+)(?:\s+OFFSET\s+(\?\d*|\d+))?\s*;?\s*$/i;
/**
 * A sort of every match in a temporary B-tree. A sort of only the rows that tie on an index-ordered prefix reads
 * "RIGHT PART OF" or "LAST n TERMS OF" and still stops at the LIMIT, so it is not counted.
 */
const FULL_SORT = /^USE TEMP B-TREE FOR ORDER BY$/;

let probeActive = false;

function valueBytes(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "string") return Buffer.byteLength(value, "utf8");
  if (typeof value === "number" || typeof value === "bigint") return 8;
  if (value instanceof Uint8Array) return value.byteLength;
  return 0;
}

function rowBytes(row: unknown): number {
  if (row === null || typeof row !== "object") return 0;
  let total = 0;
  for (const value of Object.values(row)) total += valueBytes(value);
  return total;
}

/**
 * For a page read whose plan sorts every match before its LIMIT applies, the statement that counts those matches and
 * how many trailing positional arguments the LIMIT and OFFSET took; undefined for any other statement. SQLite reports no
 * per-statement work counters to Node, so the matches are counted by running the read again without its LIMIT.
 */
function sortedPageCounter(
  prepare: (sql: string) => StatementSync,
  sql: string,
): { counter: StatementSync; limitArguments: number } | undefined {
  const limit = PAGE_CLAUSE.exec(sql);
  if (!limit) return undefined;
  const plan = prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>;
  if (!plan.some((step) => FULL_SORT.test(step.detail))) return undefined;
  const body = sql.slice(0, limit.index);
  return {
    counter: prepare(`SELECT COUNT(*) AS matches FROM (${body})`),
    limitArguments: [limit[1], limit[2]].filter((part) => part?.startsWith("?")).length,
  };
}

function wrapStatement(
  statement: StatementSync,
  sql: string,
  totals: ReadProbeTotals,
  live: () => boolean,
  prepare: (sql: string) => StatementSync,
): StatementSync {
  const key = sql.replace(/\s+/g, " ").trim();
  let sorted: ReturnType<typeof sortedPageCounter> | null = null;
  const entry = (): ReadProbeSqlTotals | undefined => {
    if (!live()) return undefined;
    let found = totals.bySql.get(key);
    if (!found) {
      found = { executions: 0, rows: 0, sortedRows: 0, bytes: 0, ms: 0 };
      totals.bySql.set(key, found);
    }
    return found;
  };
  const sortedBeyond = (args: readonly unknown[], returned: number): number => {
    sorted ??= sortedPageCounter(prepare, sql);
    if (!sorted) return 0;
    const counted = args.slice(0, args.length - sorted.limitArguments) as never[];
    const { matches } = sorted.counter.get(...counted) as { matches: number };
    return Math.max(0, matches - returned);
  };
  const record = (rows: readonly unknown[], started: number, args: readonly unknown[]): void => {
    const sqlTotals = entry();
    if (!sqlTotals) return;
    let bytes = 0;
    for (const row of rows) bytes += rowBytes(row);
    const ms = performance.now() - started;
    const beyond = sortedBeyond(args, rows.length);
    totals.executions += 1;
    totals.rows += rows.length + beyond;
    totals.sortedRows += beyond;
    totals.bytes += bytes;
    sqlTotals.executions += 1;
    sqlTotals.rows += rows.length + beyond;
    sqlTotals.sortedRows += beyond;
    sqlTotals.bytes += bytes;
    sqlTotals.ms += ms;
  };
  return new Proxy(statement, {
    get(target, property) {
      if (property === "all") {
        return (...args: never[]) => {
          const started = performance.now();
          const rows = target.all(...args);
          record(rows, started, args);
          return rows;
        };
      }
      if (property === "get") {
        return (...args: never[]) => {
          const started = performance.now();
          const row = target.get(...args);
          record(row === undefined ? [] : [row], started, args);
          return row;
        };
      }
      if (property === "iterate") {
        return function* (...args: never[]) {
          const started = performance.now();
          const pulled: unknown[] = [];
          try {
            for (const row of target.iterate(...args)) {
              pulled.push(row);
              yield row;
            }
          } finally {
            record(pulled, started, args);
          }
        };
      }
      if (property === "run") {
        return (...args: never[]) => {
          const started = performance.now();
          const result = target.run(...args);
          record([], started, []);
          return result;
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** @internal test-only */
export function withReadProbe<T>(db: DatabaseSync, run: () => T): { value: T; totals: ReadProbeTotals } {
  if (probeActive) throw new Error("Read probes cannot be nested.");
  probeActive = true;
  const totals: ReadProbeTotals = {
    statements: 0,
    executions: 0,
    rows: 0,
    sortedRows: 0,
    bytes: 0,
    bySql: new Map(),
  };
  const hadOwnPrepare = Object.prototype.hasOwnProperty.call(db, "prepare");
  const ownPrepare = hadOwnPrepare ? db.prepare : undefined;
  const original = db.prepare.bind(db);
  let live = true;
  db.prepare = ((sql: string) => {
    totals.statements += 1;
    return wrapStatement(original(sql), sql, totals, () => live, original);
  }) as DatabaseSync["prepare"];
  try {
    return { value: run(), totals };
  } finally {
    live = false;
    if (ownPrepare) db.prepare = ownPrepare;
    else delete (db as { prepare?: unknown }).prepare;
    probeActive = false;
  }
}
