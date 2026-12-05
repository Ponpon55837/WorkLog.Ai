import type { DatabaseSync, StatementSync } from "node:sqlite";

export interface ReadProbeSqlTotals {
  executions: number;
  rows: number;
  /**
   * Of `rows`: the rows a sort before the LIMIT read beyond the ones it returned. Only a budget path's allowed sorts
   * (UNBOUNDED_PLAN_ALLOWANCES) may run there, so on a passing path this measures those and nothing else; any other full
   * sort is a plan failure first, whatever it counts.
   */
  sortedRows: number;
  /**
   * Of `rows`: the rows an exact `COUNT(*)` of the outer query aggregated into its result (see `aggregatedCountColumn`).
   * The result is one row, or one per group, whatever the number of rows counted, so the work hides behind it.
   */
  aggregatedRows: number;
  bytes: number;
  ms: number;
  /** Plan steps of this read that no index bounds (see `unboundedStepsOf`); empty when every step is bounded. */
  unboundedSteps: string[];
}

export interface ReadProbeTotals {
  statements: number;
  executions: number;
  /**
   * Rows returned, plus the rows a sorted page read had to read and sort to find its page (`sortedRows`), plus the rows
   * an exact `COUNT(*)` aggregated (`aggregatedRows`).
   */
  rows: number;
  sortedRows: number;
  aggregatedRows: number;
  bytes: number;
  /** Reads whose plan has a step no index bounds, with those steps: the rows they return can hide the rows they read. */
  unbounded: Array<{ sql: string; steps: string[] }>;
  bySql: Map<string, ReadProbeSqlTotals>;
}

/** A trailing `LIMIT ?` or `LIMIT n`, with an optional `OFFSET`: how a page read ends. */
const PAGE_CLAUSE = /\sLIMIT\s+(\?\d*|\d+)(?:\s+OFFSET\s+(\?\d*|\d+))?\s*;?\s*$/i;
/**
 * A sort of every match in a temporary B-tree. A sort of only the rows that tie on an index-ordered prefix reads
 * "RIGHT PART OF" or "LAST n TERMS OF" and still stops at the LIMIT, so it is not counted.
 */
const FULL_SORT = /^USE TEMP B-TREE FOR ORDER BY$/;
/** A temporary B-tree over every row a step produced: GROUP BY, DISTINCT or a full ORDER BY (not the tie sorts). */
const UNBOUNDED_TREE = /^USE TEMP B-TREE FOR (?:GROUP BY|DISTINCT|ORDER BY)$/;
/** A scan step and what it walks: `SCAN t`, `SCAN t USING [COVERING] INDEX i`, `SCAN j VIRTUAL TABLE ...`. */
const SCAN_STEP = /^SCAN (\S+)(?: AS \S+)?(?: (USING|VIRTUAL TABLE))?/;
/** Intermediate results a plan names before it scans them (a materialized CTE or subquery, a co-routine). */
const INTERMEDIATE = /^(?:MATERIALIZE|CO-ROUTINE) (\S+)$/;
/**
 * A result column that is exactly `COUNT(*)` or `COUNT(1)` (the same count), with or without an alias, bare or quoted in
 * any of SQLite's four ways. Not `COUNT(x)`, `COUNT(DISTINCT x)`, a window, or a count inside an expression.
 */
const COUNT_ALL_COLUMN =
  /^COUNT\s*\(\s*(?:\*|1)\s*\)(?:\s+(?:AS\s+)?(?:\w+|"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]))?$/i;
/** A compound select: its arms are separate queries, so no single result column counts all of them. */
const COMPOUND = /\b(?:UNION|INTERSECT|EXCEPT)\b/i;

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
 * Two copies of the SQL text at the same offsets: `text` with its comments blanked to spaces, and `outer` with every
 * quoted literal or name and everything inside parentheses blanked too, keeping the parentheses: the outer query alone.
 */
function outerQuery(sql: string): { text: string; outer: string } {
  const text = sql.split("");
  const masked = sql.split("");
  let depth = 0;
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]!;
    const closer =
      char === "'" || char === '"' || char === "`"
        ? char
        : char === "["
          ? "]"
          : sql.startsWith("--", index)
            ? "\n"
            : sql.startsWith("/*", index)
              ? "*/"
              : undefined;
    if (closer !== undefined) {
      const found = sql.indexOf(closer, index + 1 + (closer === "*/" ? 1 : 0));
      const last = found === -1 ? sql.length - 1 : found + closer.length - 1;
      for (let blank = index; blank <= last; blank += 1) {
        masked[blank] = " ";
        if (closer === "\n" || closer === "*/") text[blank] = " ";
      }
      index = last;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (depth > 0 && !(char === "(" && depth === 1)) masked[index] = " ";
  }
  return { text: text.join(""), outer: masked.join("") };
}

/**
 * The position of the outer query's first result column that is exactly `COUNT(*)`, or undefined. That column holds
 * the number of rows the query's FROM and WHERE produced and the aggregate read (per group with GROUP BY; the groups a
 * HAVING drops are not seen). A count in a subquery, a CTE or a compound arm is not the outer query's and is not used.
 */
function aggregatedCountColumn(sql: string): number | undefined {
  const { text, outer } = outerQuery(sql);
  if (COMPOUND.test(outer)) return undefined;
  const select = /\bSELECT\b/i.exec(outer);
  if (!select) return undefined;
  const listStart = select.index + select[0].length;
  const from = /\bFROM\b/i.exec(outer.slice(listStart));
  if (!from) return undefined;
  let start = listStart;
  const columns: string[] = [];
  const listEnd = listStart + from.index;
  for (let index = listStart; index <= listEnd; index += 1) {
    if (index === listEnd || outer[index] === ",") {
      columns.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  const position = columns.findIndex((column) => COUNT_ALL_COLUMN.test(column));
  return position === -1 ? undefined : position;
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

/**
 * The plan steps of a read that no index bounds, read once per statement text. A step is bounded when it is a SEARCH
 * (an index seek), or a SCAN in a statement that ends in LIMIT with no full sort, so the walk stops at the page. Every
 * other SCAN is unbounded, with or without an index (an index walk without a LIMIT still reads every entry), as is a
 * temporary B-tree for GROUP BY, DISTINCT or a full ORDER BY. Not listed: a scan of a virtual table such as `json_each`
 * (its rows are the bound argument), of an intermediate result the plan built (its rows were counted where they were
 * read), and of a constant row. A read's returned rows say nothing about such a step, so it is listed by plan.
 */
function unboundedStepsOf(prepare: (sql: string) => StatementSync, sql: string): string[] {
  const details = (prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((step) => step.detail);
  const intermediate = new Set(details.flatMap((detail) => INTERMEDIATE.exec(detail)?.[1] ?? []));
  const paged = PAGE_CLAUSE.test(sql) && !details.some((detail) => FULL_SORT.test(detail));
  return details.filter((detail) => {
    if (UNBOUNDED_TREE.test(detail)) return true;
    const scan = SCAN_STEP.exec(detail);
    if (!scan) return false;
    const [, name, kind] = scan;
    if (kind === "VIRTUAL TABLE" || name === "CONSTANT" || name!.startsWith("(") || intermediate.has(name!))
      return false;
    return !paged;
  });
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
  let counted: { position: number; name: string | undefined } | null | undefined = null;
  let planRead = false;
  const entry = (): ReadProbeSqlTotals | undefined => {
    if (!live()) return undefined;
    let found = totals.bySql.get(key);
    if (!found) {
      found = { executions: 0, rows: 0, sortedRows: 0, aggregatedRows: 0, bytes: 0, ms: 0, unboundedSteps: [] };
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
  const aggregated = (rows: readonly unknown[], args: readonly unknown[]): number => {
    if (counted === null) {
      const position = aggregatedCountColumn(sql);
      if (position === undefined) counted = undefined;
      else {
        const names = statement.columns().map((column) => column.name);
        const name = names[position]!;
        counted = { position, name: names.indexOf(name) === names.lastIndexOf(name) ? name : undefined };
      }
    }
    if (!counted || rows.length === 0) return 0;
    const { position, name } = counted;
    let values: unknown[];
    if (Array.isArray(rows[0])) values = (rows as unknown[][]).map((row) => row[position]);
    else if (name !== undefined) values = rows.map((row) => (row as Record<string, unknown>)[name]);
    else {
      // An object row keeps one value per column name, so a count whose name another result column shares is read by
      // position, from the same read run once more in array mode.
      const byPosition = prepare(sql);
      byPosition.setReturnArrays(true);
      const arrays = byPosition.all(...(args as never[])) as unknown as unknown[][];
      values = arrays.slice(0, rows.length).map((row) => row[position]);
    }
    let total = 0;
    for (const value of values) {
      const count = Number(value);
      if (!Number.isSafeInteger(count) || count < 0)
        throw new Error(`The read probe read ${String(value)} as the COUNT(*) of: ${key}`);
      total += count;
    }
    return total;
  };
  const record = (rows: readonly unknown[], started: number, args: readonly unknown[], read = true): void => {
    const sqlTotals = entry();
    if (!sqlTotals) return;
    if (read && !planRead) {
      planRead = true;
      const steps = unboundedStepsOf(prepare, sql);
      if (steps.length > 0 && sqlTotals.unboundedSteps.length === 0) {
        sqlTotals.unboundedSteps = steps;
        totals.unbounded.push({ sql: key, steps });
      }
    }
    let bytes = 0;
    for (const row of rows) bytes += rowBytes(row);
    const ms = performance.now() - started;
    const beyond = sortedBeyond(args, rows.length);
    const countedRows = read ? aggregated(rows, args) : 0;
    totals.executions += 1;
    totals.rows += rows.length + beyond + countedRows;
    totals.sortedRows += beyond;
    totals.aggregatedRows += countedRows;
    totals.bytes += bytes;
    sqlTotals.executions += 1;
    sqlTotals.rows += rows.length + beyond + countedRows;
    sqlTotals.sortedRows += beyond;
    sqlTotals.aggregatedRows += countedRows;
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
          record([], started, [], false);
          return result;
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/**
 * The rows the exact total of a page-number list counted: the aggregated rows of the one statement whose `COUNT(*)`
 * equals the `total` the list returned, or 0 when no statement counted it. A budget holds the page to the rows it read
 * without that one count, so any other count a path runs, however it grows, stays in the page's rows.
 */
export function exactTotalRows(totals: ReadProbeTotals, total: number): number {
  for (const sqlTotals of totals.bySql.values()) {
    if (sqlTotals.executions === 1 && sqlTotals.aggregatedRows === total) return total;
  }
  return 0;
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
    aggregatedRows: 0,
    bytes: 0,
    unbounded: [],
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
