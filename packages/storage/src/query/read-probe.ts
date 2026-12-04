import { DatabaseSync, StatementSync } from "node:sqlite";

export interface ReadProbeSqlTotals {
  executions: number;
  rows: number;
  /**
   * Of `rows`: the rows a sort before the LIMIT read beyond the ones it returned. Only a budget path's allowed sorts
   * (UNBOUNDED_PLAN_ALLOWANCES) may run there, so on a passing path this measures those and nothing else; any other full
   * sort is a plan failure first, whatever it counts.
   */
  sortedRows: number;
  bytes: number;
  ms: number;
  /** Plan steps of this read that no index bounds (see `classifyPlan`); empty when every step is bounded. */
  unboundedSteps: string[];
  /** SQLite virtual-machine steps of every execution, triggers included; undefined where Node has no `stat` (see `vmStepsAvailable`). */
  vmSteps?: number;
}

export interface ReadProbeTotals {
  statements: number;
  executions: number;
  /** Rows returned, plus the rows a sorted page read had to read and sort to find its page (`sortedRows`). */
  rows: number;
  sortedRows: number;
  bytes: number;
  /**
   * SQLite virtual-machine steps of every execution, the steps of the triggers a write fired included. It sees work the
   * returned rows hide: rows a read examined and dropped, a per-row trigger. Undefined (never 0) where Node has no
   * `StatementSync.stat` (before Node 26.8).
   */
  vmSteps?: number;
  /**
   * Rows the probed connections wrote (SQLite's total_changes), the writes FTS5 makes to its shadow tables through its
   * own statements included. Those statements are invisible to `executions` and `vmSteps`; their row count is the
   * countable trace of FTS5's segment flushes and merges.
   */
  changes: number;
  /** Reads whose plan has a step no index bounds, with those steps: the rows they return can hide the rows they read. */
  unbounded: Array<{ sql: string; steps: string[] }>;
  bySql: Map<string, ReadProbeSqlTotals>;
  /**
   * Work the probe ran but could not count: SQL passed to `exec` (no statement, so no counters) other than transaction
   * control, and, under the process probe, a statement prepared before the probe began. A probe with any of these
   * throws when it ends (`ReadProbeUncountedError`), so uncounted work can never pass a gate as zero.
   */
  uncounted: string[];
}

/** Thrown when a probe ends with work it could not count (`ReadProbeTotals.uncounted`). */
export class ReadProbeUncountedError extends Error {
  public constructor(public readonly uncounted: readonly string[]) {
    super(
      `The read probe could not count ${uncounted.length} statement(s); run them with prepare() so their work is counted:\n${uncounted.join("\n")}`,
    );
    this.name = "ReadProbeUncountedError";
  }
}

/** `exec` SQL a probe lets pass uncounted: one transaction-control statement, which does no read or write work. */
const TRANSACTION_CONTROL =
  /^\s*(?:BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?|COMMIT|END|ROLLBACK(?:\s+TO(?:\s+SAVEPOINT)?\s+\w+)?|SAVEPOINT\s+\w+|RELEASE(?:\s+SAVEPOINT)?\s+\w+)\s*;?\s*$/i;

/** Statements a probe counts or runs itself; under the process probe any other statement it sees is uncounted. */
const probeStatements = new WeakSet<StatementSync>();

function excerpt(sql: string): string {
  const flat = sql.replace(/\s+/g, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 157)}...` : flat;
}

function recordExec(totals: ReadProbeTotals, sql: string): void {
  if (!TRANSACTION_CONTROL.test(sql)) totals.uncounted.push(`exec: ${excerpt(sql)}`);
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
  if (!classifyPlan(sql, planDetails(prepare, sql)).fullSort) return undefined;
  const body = sql.slice(0, limit.index);
  return {
    counter: own(prepare(`SELECT COUNT(*) AS matches FROM (${body})`)),
    limitArguments: [limit[1], limit[2]].filter((part) => part?.startsWith("?")).length,
  };
}

/** How a plan reads, from the `detail` column of its EXPLAIN QUERY PLAN rows. */
interface PlanClass {
  /** A temporary B-tree sorts every match before the LIMIT ("RIGHT PART OF" and "LAST n TERMS OF" tie sorts do not count). */
  fullSort: boolean;
  /** Steps no index bounds; see `classifyPlan`. */
  unbounded: string[];
}

/**
 * @internal test-only. The one classification of plan steps shared by the probe and the plan tests
 * (tests/helpers/query-plan.ts). A step is bounded when it is a SEARCH (an index seek), or a SCAN in a statement that
 * ends in LIMIT with no full sort, so the walk stops at the page. Every other SCAN is unbounded, with or without an index
 * (an index walk without a LIMIT still reads every entry), as is a temporary B-tree for GROUP BY, DISTINCT or a full
 * ORDER BY. Not listed: a scan of a virtual table such as `json_each` (its rows are the bound argument), of an
 * intermediate result the plan built (its rows were counted where they were read), and of a constant row. A read's
 * returned rows say nothing about such a step, so it is listed by plan.
 */
export function classifyPlan(sql: string, details: readonly string[]): PlanClass {
  const intermediate = new Set(details.flatMap((detail) => INTERMEDIATE.exec(detail)?.[1] ?? []));
  const fullSort = details.some((detail) => FULL_SORT.test(detail));
  const paged = PAGE_CLAUSE.test(sql) && !fullSort;
  const unbounded = details.filter((detail) => {
    if (UNBOUNDED_TREE.test(detail)) return true;
    const scan = SCAN_STEP.exec(detail);
    if (!scan) return false;
    const [, name, kind] = scan;
    if (kind === "VIRTUAL TABLE" || name === "CONSTANT" || name!.startsWith("(") || intermediate.has(name!))
      return false;
    return !paged;
  });
  return { fullSort, unbounded };
}

function own(statement: StatementSync): StatementSync {
  probeStatements.add(statement);
  return statement;
}

function planDetails(prepare: (sql: string) => StatementSync, sql: string): string[] {
  return (own(prepare(`EXPLAIN QUERY PLAN ${sql}`)).all() as Array<{ detail: string }>).map((step) => step.detail);
}

type CountedStatement = StatementSync & { stat(name: "vmStep"): number; resetStats(): void };

let vmStepsKnown: boolean | undefined;

/** @internal test-only. Whether this Node reports per-statement VM steps (`StatementSync.stat`, Node 26.8 and later). */
export function vmStepsAvailable(): boolean {
  vmStepsKnown ??= typeof (StatementSync.prototype as Partial<CountedStatement>).stat === "function";
  return vmStepsKnown;
}

function wrapStatement(
  statement: StatementSync,
  sql: string,
  totals: ReadProbeTotals,
  live: () => boolean,
  prepare: (sql: string) => StatementSync,
): StatementSync {
  own(statement);
  const key = sql.replace(/\s+/g, " ").trim();
  const counted = vmStepsAvailable() ? (statement as CountedStatement) : undefined;
  let sorted: ReturnType<typeof sortedPageCounter> | null = null;
  let planRead = false;
  const entry = (): ReadProbeSqlTotals | undefined => {
    if (!live()) return undefined;
    let found = totals.bySql.get(key);
    if (!found) {
      found = { executions: 0, rows: 0, sortedRows: 0, bytes: 0, ms: 0, unboundedSteps: [] };
      if (counted) found.vmSteps = 0;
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
  const record = (rows: readonly unknown[], started: number, args: readonly unknown[], read = true): void => {
    const sqlTotals = entry();
    if (!sqlTotals) return;
    if (read && !planRead) {
      planRead = true;
      const steps = classifyPlan(sql, planDetails(prepare, sql)).unbounded;
      if (steps.length > 0 && sqlTotals.unboundedSteps.length === 0) {
        sqlTotals.unboundedSteps = steps;
        totals.unbounded.push({ sql: key, steps });
      }
    }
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
    if (counted) {
      const steps = counted.stat("vmStep");
      totals.vmSteps! += steps;
      sqlTotals.vmSteps! += steps;
    }
  };
  // Statement counters add up across executions; each execution starts from zero so `record` reads its own steps.
  const begin = (): void => counted?.resetStats();
  return new Proxy(statement, {
    get(target, property) {
      if (property === "all") {
        return (...args: never[]) => {
          begin();
          const started = performance.now();
          const rows = target.all(...args);
          record(rows, started, args);
          return rows;
        };
      }
      if (property === "get") {
        return (...args: never[]) => {
          begin();
          const started = performance.now();
          const row = target.get(...args);
          record(row === undefined ? [] : [row], started, args);
          return row;
        };
      }
      if (property === "iterate") {
        return function* (...args: never[]) {
          begin();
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
          begin();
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

function emptyTotals(): ReadProbeTotals {
  const totals: ReadProbeTotals = {
    statements: 0,
    executions: 0,
    rows: 0,
    sortedRows: 0,
    bytes: 0,
    changes: 0,
    unbounded: [],
    bySql: new Map(),
    uncounted: [],
  };
  if (vmStepsAvailable()) totals.vmSteps = 0;
  else if (process.env.WI_REQUIRE_VM_STEPS === "1")
    throw new Error(
      `WI_REQUIRE_VM_STEPS=1, but Node ${process.version} has no StatementSync.stat: VM steps need Node 26.8 or later.`,
    );
  return totals;
}

function beginProbe(): ReadProbeTotals {
  if (probeActive) throw new Error("Read probes cannot be nested.");
  const totals = emptyTotals();
  probeActive = true;
  return totals;
}

/*
 * A statement prepared before the probe began runs without the probe's wrapper, so its work would go unseen: while the
 * probe is live, any statement the probe did not prepare is listed as uncounted. A statement has no handle on its
 * database, so under `withReadProbe` this also catches another connection's statement run inside the probe, which the
 * probe could not count either.
 */
function guardEarlyStatements(totals: ReadProbeTotals, live: () => boolean): () => void {
  const statementPrototype = StatementSync.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const methods = ["all", "get", "iterate", "run"] as const;
  const originals = methods.map((method) => statementPrototype[method]!);
  methods.forEach((method, index) => {
    statementPrototype[method] = function (this: StatementSync, ...args: unknown[]) {
      if (live() && !probeStatements.has(this)) {
        totals.uncounted.push(`prepared outside the probe: ${excerpt(this.sourceSQL)}`);
      }
      return originals[index]!.apply(this, args);
    };
  });
  return () => {
    methods.forEach((method, index) => {
      statementPrototype[method] = originals[index]!;
    });
  };
}

/*
 * `changes`: each connection's total_changes is read when the probe first prepares on it and again when the probe ends
 * or the connection closes, so a connection counts its writes once whatever statement made them.
 */
function changeLedger(totals: ReadProbeTotals, prepareOn: (db: DatabaseSync, sql: string) => StatementSync) {
  const started = new Map<DatabaseSync, number>();
  const read = (db: DatabaseSync): number =>
    (own(prepareOn(db, "SELECT total_changes() AS changes")).get() as { changes: number }).changes;
  const settle = (db: DatabaseSync): void => {
    const start = started.get(db);
    if (start === undefined) return;
    started.delete(db);
    if (db.isOpen) totals.changes += read(db) - start;
  };
  const prototype = DatabaseSync.prototype;
  const originalClose = prototype.close;
  prototype.close = function (this: DatabaseSync) {
    settle(this);
    return originalClose.call(this);
  };
  return {
    see(db: DatabaseSync): void {
      if (!started.has(db)) started.set(db, read(db));
    },
    end(): void {
      prototype.close = originalClose;
      for (const db of [...started.keys()]) settle(db);
    },
  };
}

function endProbe(totals: ReadProbeTotals): void {
  if (totals.uncounted.length > 0) throw new ReadProbeUncountedError(totals.uncounted);
}

/**
 * @internal test-only. Counts the work of every statement `run` prepares on `db`: executions, rows, bytes, unbounded
 * plan steps and, where Node reports them, VM steps. A statement prepared before the probe is not seen.
 */
export function withReadProbe<T>(db: DatabaseSync, run: () => T): { value: T; totals: ReadProbeTotals } {
  const totals = beginProbe();
  const ownPrepare = Object.prototype.hasOwnProperty.call(db, "prepare") ? db.prepare : undefined;
  const ownExec = Object.prototype.hasOwnProperty.call(db, "exec") ? db.exec : undefined;
  const original = db.prepare.bind(db);
  const originalExec = db.exec.bind(db);
  let live = true;
  const restoreStatements = guardEarlyStatements(totals, () => live);
  const ledger = changeLedger(totals, (_db, sql) => original(sql));
  db.prepare = ((sql: string) => {
    totals.statements += 1;
    ledger.see(db);
    return wrapStatement(original(sql), sql, totals, () => live, original);
  }) as DatabaseSync["prepare"];
  db.exec = ((sql: string) => {
    if (live) recordExec(totals, sql);
    return originalExec(sql);
  }) as DatabaseSync["exec"];
  let value: T;
  try {
    value = run();
  } finally {
    ledger.end();
    live = false;
    if (ownPrepare) db.prepare = ownPrepare;
    else delete (db as { prepare?: unknown }).prepare;
    if (ownExec) db.exec = ownExec;
    else delete (db as { exec?: unknown }).exec;
    restoreStatements();
    probeActive = false;
  }
  endProbe(totals);
  return { value, totals };
}

/**
 * @internal test-only. `withReadProbe` over every connection of the process, awaiting `run`: for a bench whose cases
 * span several stores. Work done in a worker or a child process is not seen.
 */
export async function withProcessReadProbe<T>(
  run: () => T | Promise<T>,
): Promise<{ value: T; totals: ReadProbeTotals }> {
  const totals = beginProbe();
  const prototype = DatabaseSync.prototype;
  const original = prototype.prepare;
  const originalExec = prototype.exec;
  let live = true;
  const restoreStatements = guardEarlyStatements(totals, () => live);
  const ledger = changeLedger(totals, (db, sql) => original.call(db, sql));
  prototype.prepare = function (this: DatabaseSync, sql: string) {
    const prepare = (text: string): StatementSync => original.call(this, text);
    if (!live || /^\s*EXPLAIN\b/i.test(sql)) return own(prepare(sql));
    totals.statements += 1;
    ledger.see(this);
    return wrapStatement(prepare(sql), sql, totals, () => live, prepare);
  } as DatabaseSync["prepare"];
  prototype.exec = function (this: DatabaseSync, sql: string) {
    if (live) recordExec(totals, sql);
    return originalExec.call(this, sql);
  };
  let value: T;
  try {
    value = await run();
  } finally {
    ledger.end();
    live = false;
    prototype.prepare = original;
    prototype.exec = originalExec;
    restoreStatements();
    probeActive = false;
  }
  endProbe(totals);
  return { value, totals };
}
