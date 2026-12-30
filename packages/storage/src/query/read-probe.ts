import type { DatabaseSync, StatementSync } from "node:sqlite";
import { openDatabaseConnection } from "../database-connection.js";
import { PAGE_ANCHORS } from "./page-anchors.js";

export interface ReadProbeSqlTotals {
  executions: number;
  /** `executions` by the connection each ran on. */
  on: Map<DatabaseSync, number>;
  rows: number;
  /**
   * Of `rows`: the rows a sort before the LIMIT read beyond the ones it returned. Only a budget path's allowed sorts
   * (UNBOUNDED_PLAN_ALLOWANCES) may run there, so on a passing path this measures those and nothing else; any other full
   * sort is a plan failure first, whatever it counts.
   */
  sortedRows: number;
  /**
   * The rows an exact `COUNT(*)` of the outer query aggregated into its result (see `aggregatedCountColumn`), apart from
   * `rows`: the result is one row, or one per group, whatever the number of rows counted, so the work hides behind it.
   */
  aggregatedRows: number;
  bytes: number;
  ms: number;
  /** Plan steps of this read that no index bounds (see `classifyPlan`); empty when every step is bounded. */
  unboundedSteps: string[];
  /** SQLite virtual-machine steps of every execution, triggers included; undefined where Node has no `stat` (see `vmStepsAvailable`). */
  vmSteps?: number;
  /** This statement's share of `ReadProbeTotals.writeLock`; undefined where none of its executions ran under the lock. */
  lockExecutions?: number;
  lockVmSteps?: number;
}

/**
 * @internal test-only. Work under the write lock (#680). A segment opens when a `BEGIN IMMEDIATE` or `BEGIN EXCLUSIVE` passed to `exec`
 * succeeds and closes when its connection is no longer in a transaction (COMMIT, END, ROLLBACK but not ROLLBACK TO, a
 * statement SQLite rolled back, or a close). An execution counts when a segment was open at any point of it.
 */
export interface ReadProbeWriteLock {
  /** Write transactions opened. */
  transactions: number;
  executions: number;
  /** Undefined where `ReadProbeTotals.vmSteps` is. */
  vmSteps?: number;
}

export interface ReadProbeTotals {
  statements: number;
  executions: number;
  /** Rows returned, plus the rows a sorted page read had to read and sort to find its page (`sortedRows`). */
  rows: number;
  sortedRows: number;
  /**
   * The rows an exact `COUNT(*)` aggregated: a second kind of work, kept apart from `rows` so each has its own gate
   * (docs/testing.md, "門檻"). A budget adds it back, without its path's exact total (`budgetRows`, read-budget.ts).
   */
  aggregatedRows: number;
  bytes: number;
  /**
   * SQLite virtual-machine steps of every execution, the steps of the triggers a write fired included. It sees work the
   * returned rows hide: rows a read examined and dropped, a per-row trigger. Undefined (never 0) where Node has no
   * `StatementSync.stat` (before Node 26.8).
   */
  vmSteps?: number;
  /**
   * The part of the work above done while this process held a write transaction, on whichever connection; undefined
   * where none was opened.
   */
  writeLock?: ReadProbeWriteLock;
  /**
   * Rows the probed connections wrote (SQLite's total_changes), the writes FTS5 makes to its shadow tables through its
   * own statements included. Those statements are invisible to `executions` and `vmSteps`; their row count is the
   * countable trace of FTS5's segment flushes and merges.
   */
  changes: number;
  /** Reads whose plan has a step no index bounds, with those steps: the rows they return can hide the rows they read. */
  unbounded: Array<{ sql: string; steps: string[] }>;
  /** Per statement, keyed by its text with runs of whitespace collapsed (`probeSqlKey`). */
  bySql: Map<string, ReadProbeSqlTotals>;
  /** `bySql`'s entry for `sql` as its author wrote it: looked up by the same key a statement is counted under. */
  forSql(sql: string): ReadProbeSqlTotals | undefined;
  /**
   * Work the probe ran but could not count: SQL passed to `exec` (no statement, so no counters) other than transaction
   * control, on any connection; a statement this probe did not prepare (prepared before it began, in an earlier probe,
   * or, under `withReadProbe`, on another connection); and every other node:sqlite route to SQL (`uncountedRoutes`). A
   * probe with any of these throws when it ends (`ReadProbeUncountedError`), so uncounted work can never pass a gate as
   * zero.
   */
  uncounted: string[];
  /**
   * The connections whose writes `changes` counted, for measures of their state after the probe (the read-paths work
   * mode reads the FTS5 segment count of each). A connection closed inside the probe is listed but can no longer be read.
   */
  writers: DatabaseSync[];
  /** The connections the probe saw prepare a statement, each once (for `connectionMark`'s judgment of which are new). */
  used: DatabaseSync[];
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

/** `exec` SQL that takes the write lock as it starts. */
const WRITE_TRANSACTION = /^\s*BEGIN\s+(?:IMMEDIATE|EXCLUSIVE)\b/i;

/**
 * The live probe. Probes do not nest, so there is at most one. `owned` holds the statements this probe prepared or runs
 * itself: a statement from an earlier probe is not in it, so a statement cache cannot carry work from one probe into the
 * next unseen. `open` settles the iterations that were pulled but not finished when the probe ends.
 */
interface Probe {
  totals: ReadProbeTotals;
  owned: WeakSet<StatementSync>;
  open: Set<() => void>;
  /** Connections with a write transaction open, as far as the last look (`lockHeld`). */
  locked: Set<DatabaseSync>;
  live: boolean;
}

/** Whether any connection still holds the write transaction the probe saw it open. */
function lockHeld(probe: Probe): boolean {
  for (const db of probe.locked) if (!db.isOpen || !db.isTransaction) probe.locked.delete(db);
  return probe.locked.size > 0;
}

/** Whether the lock was held as an execution began, and how many transactions had been opened by then. */
interface LockMark {
  held: boolean;
  transactions: number;
}

function lockMark(probe: Probe): LockMark {
  return { held: lockHeld(probe), transactions: probe.totals.writeLock?.transactions ?? 0 };
}

function excerpt(sql: string): string {
  const flat = probeSqlKey(sql);
  return flat.length > 160 ? `${flat.slice(0, 157)}...` : flat;
}

/** What an uncounted call ran: its SQL text, or a tag store's template with `?` for each value. */
function describeCall(args: readonly unknown[]): string {
  const [first] = args;
  if (typeof first === "string") return excerpt(first);
  if (Array.isArray(first) && first.every((part) => typeof part === "string")) return excerpt(first.join("?"));
  return "";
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
 * Tables whose rows the read itself wrote, so a scan of one reads no more than the read put there: a page's anchor
 * list (`withPageAnchors`).
 */
const BOUNDED_SOURCES: ReadonlySet<string> = new Set([PAGE_ANCHORS]);
/**
 * A table a statement reads and the name its plan steps call it: `FROM t`, `JOIN t`, `, t` with an optional schema and
 * an optional alias. A comma also separates result columns; a column (`x.c` or a bare name) binds no name that a scan
 * step of a table shows, or binds one more table to a name, which only makes a scan of that name count as unbounded.
 */
const TABLE_BINDING = /(?:\bFROM|\bJOIN|,)\s*((?:(?:main|temp)\.)?\w+)\b(?!\s*[.(])(?:\s+(?:AS\s+)?(\w+))?/gi;
/** Words that follow a table in place of an alias. */
const NOT_ALIAS =
  /^(?:ON|USING|WHERE|GROUP|HAVING|ORDER|LIMIT|WINDOW|UNION|INTERSECT|EXCEPT|JOIN|CROSS|INNER|LEFT|RIGHT|FULL|OUTER|NATURAL|INDEXED|NOT|FROM|AS|SELECT|VALUES|SET|RETURNING|AND|OR)$/i;

/**
 * The tables each plan-step name can denote in `sql`. EXPLAIN QUERY PLAN names a table by its alias, and a subquery
 * may reuse an alias for another table, so a name maps to every table bound to it.
 */
function tablesByName(sql: string): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  for (const [, table, alias] of sql.matchAll(TABLE_BINDING)) {
    // Without an alias a step shows the name as written, with its schema, or without it.
    const names = alias && !NOT_ALIAS.test(alias) ? [alias] : [table!, table!.replace(/^(?:main|temp)\./i, "")];
    for (const name of new Set(names)) tables.set(name, (tables.get(name) ?? new Set()).add(table!.toLowerCase()));
  }
  return tables;
}
/**
 * A result column that is exactly `COUNT(*)` or `COUNT(1)` (the same count), with or without an alias, bare or quoted in
 * any of SQLite's four ways. Not `COUNT(x)`, `COUNT(DISTINCT x)`, a window, or a count inside an expression.
 */
const COUNT_ALL_COLUMN =
  /^COUNT\s*\(\s*(?:\*|1)\s*\)(?:\s+(?:AS\s+)?(?:\w+|"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]))?$/i;
/** A compound select: its arms are separate queries, so no single result column counts all of them. */
const COMPOUND = /\b(?:UNION|INTERSECT|EXCEPT)\b/i;
/** The outer statement's verb: the first of these outside parentheses (a CTE's body is inside them). */
const VERB = /\b(SELECT|VALUES|INSERT|REPLACE|UPDATE|DELETE)\b/i;

let activeProbe: Probe | undefined;

/** @internal test-only. One row of EXPLAIN QUERY PLAN. */
export type PlanStep = { id: number; parent: number; detail: string };

/**
 * Whether the plan sorts the statement's own matches before its LIMIT: a full sort outside any correlated subquery. A
 * correlated subquery runs once per outer row and ends at its own LIMIT, so its sort (for example the one decision of
 * an item, ordered when the index order cannot be used) is not a sort of the page's matches.
 */
function sortsEveryMatch(plan: readonly PlanStep[]): boolean {
  const byId = new Map(plan.map((step) => [step.id, step]));
  return plan.some((step) => {
    if (!FULL_SORT.test(step.detail)) return false;
    for (let up = byId.get(step.parent); up; up = byId.get(up.parent)) {
      if (up.detail.startsWith("CORRELATED ")) return false;
    }
    return true;
  });
}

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
 * The outer query's first result column that is exactly `COUNT(*)`: its position and the number of columns the select
 * list names, or undefined. That column holds the number of rows the query's FROM and WHERE produced and the aggregate
 * read (per group with GROUP BY; the groups a HAVING drops are not seen). A count in a subquery, a CTE or a compound arm
 * is not the outer query's and is not used, and a statement whose verb is not SELECT has none: the SELECT of an
 * `INSERT … SELECT` feeds a write, and a write must never run twice (`aggregated` may run a read again).
 */
function aggregatedCountColumn(sql: string): { position: number; listed: number } | undefined {
  const { text, outer } = outerQuery(sql);
  if (COMPOUND.test(outer)) return undefined;
  const select = VERB.exec(outer);
  if (select?.[1]!.toUpperCase() !== "SELECT") return undefined;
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
  return position === -1 ? undefined : { position, listed: columns.length };
}

/**
 * For a page read whose plan sorts every match before its LIMIT applies, the statement that counts those matches and
 * how many trailing positional arguments the LIMIT and OFFSET took; undefined for any other statement. SQLite reports no
 * per-statement work counters to Node, so the matches are counted by running the read again without its LIMIT.
 */
function sortedPageCounter(
  probe: Probe,
  prepare: (sql: string) => StatementSync,
  sql: string,
): { counter: StatementSync; limitArguments: number } | undefined {
  const limit = PAGE_CLAUSE.exec(sql);
  if (!limit) return undefined;
  if (!classifyPlan(sql, planSteps(probe, prepare, sql)).fullSort) return undefined;
  const body = sql.slice(0, limit.index);
  return {
    counter: own(probe, prepare(`SELECT COUNT(*) AS matches FROM (${body})`)),
    limitArguments: [limit[1], limit[2]].filter((part) => part?.startsWith("?")).length,
  };
}

/** How a plan reads, from its EXPLAIN QUERY PLAN rows (each step's detail and its parent). */
interface PlanClass {
  /**
   * A temporary B-tree sorts every match before the LIMIT (`sortsEveryMatch`: neither the "RIGHT PART OF" and "LAST n
   * TERMS OF" tie sorts nor a sort inside a correlated subquery count).
   */
  fullSort: boolean;
  /** Steps no index bounds; see `classifyPlan`. */
  unbounded: string[];
}

/**
 * @internal test-only. The one classification of plan steps shared by the probe and the plan tests
 * (tests/helpers/query-plan.ts). A step is bounded when it is a SEARCH (an index seek), or a SCAN in a statement that
 * ends in LIMIT with no full sort, so the walk stops at the page. Every other SCAN is unbounded, with or without an index
 * (an index walk without a LIMIT still reads every entry), as is a temporary B-tree for GROUP BY, DISTINCT or a full
 * ORDER BY. Not listed: a scan of a virtual table such as `json_each` (its rows are the bound argument) or of a table
 * whose rows the read wrote (`BOUNDED_SOURCES`, by the table a step's name denotes, not by the name: a name another
 * table also goes by in the statement counts as unbounded), of an intermediate result the plan built (its
 * rows were counted where they were read), and of a constant row. A read's
 * returned rows say nothing about such a step, so it is listed by plan.
 */
export function classifyPlan(sql: string, plan: readonly PlanStep[]): PlanClass {
  const details = plan.map((step) => step.detail);
  const intermediate = new Set(details.flatMap((detail) => INTERMEDIATE.exec(detail)?.[1] ?? []));
  const fullSort = sortsEveryMatch(plan);
  const paged = PAGE_CLAUSE.test(sql) && !fullSort;
  const tables = tablesByName(sql);
  // A scan reads a bounded source only when every table its name can denote is one (`BOUNDED_SOURCES`).
  const boundedSource = (name: string) => {
    const denoted = tables.get(name);
    return denoted !== undefined && [...denoted].every((table) => BOUNDED_SOURCES.has(table));
  };
  const unbounded = details.filter((detail) => {
    if (UNBOUNDED_TREE.test(detail)) return true;
    const scan = SCAN_STEP.exec(detail);
    if (!scan) return false;
    const [, name, kind] = scan;
    if (
      kind === "VIRTUAL TABLE" ||
      boundedSource(name!) ||
      name === "CONSTANT" ||
      name!.startsWith("(") ||
      intermediate.has(name!)
    )
      return false;
    return !paged;
  });
  return { fullSort, unbounded };
}

function own(probe: Probe, statement: StatementSync): StatementSync {
  probe.owned.add(statement);
  return statement;
}

function planSteps(probe: Probe, prepare: (sql: string) => StatementSync, sql: string): PlanStep[] {
  return own(probe, prepare(`EXPLAIN QUERY PLAN ${sql}`)).all() as PlanStep[];
}

type CountedStatement = StatementSync & { stat(name: "vmStep"): number; resetStats(): void };

/** @internal test-only. Whether this Node reports per-statement VM steps (`StatementSync.stat`, Node 26.8 and later). */
export function vmStepsAvailable(): boolean {
  return typeof (sqlitePrototypes().statement as Partial<CountedStatement>).stat === "function";
}

/** The key a statement is counted under (`ReadProbeTotals.bySql`): its text with runs of whitespace collapsed. */
function probeSqlKey(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

function countOn(executions: Map<DatabaseSync, number>, db: DatabaseSync): void {
  executions.set(db, (executions.get(db) ?? 0) + 1);
}

function wrapStatement(
  probe: Probe,
  db: DatabaseSync,
  statement: StatementSync,
  sql: string,
  prepare: (sql: string) => StatementSync,
): StatementSync {
  own(probe, statement);
  const { totals } = probe;
  const key = probeSqlKey(sql);
  const counted = vmStepsAvailable() ? (statement as CountedStatement) : undefined;
  let sorted: ReturnType<typeof sortedPageCounter> | null = null;
  let countColumn: { position: number; name: string | undefined } | null | undefined = null;
  let planRead = false;
  const entry = (): ReadProbeSqlTotals | undefined => {
    if (!probe.live) return undefined;
    let found = totals.bySql.get(key);
    if (!found) {
      found = {
        executions: 0,
        on: new Map(),
        rows: 0,
        sortedRows: 0,
        aggregatedRows: 0,
        bytes: 0,
        ms: 0,
        unboundedSteps: [],
      };
      if (counted) found.vmSteps = 0;
      totals.bySql.set(key, found);
    }
    return found;
  };
  const sortedBeyond = (args: readonly unknown[], returned: number): number => {
    sorted ??= sortedPageCounter(probe, prepare, sql);
    if (!sorted) return 0;
    const counted = args.slice(0, args.length - sorted.limitArguments) as never[];
    const { matches } = sorted.counter.get(...counted) as { matches: number };
    return Math.max(0, matches - returned);
  };
  const aggregated = (rows: readonly unknown[], args: readonly unknown[]): number => {
    if (countColumn === null) {
      const found = aggregatedCountColumn(sql);
      if (found === undefined) countColumn = undefined;
      else {
        const names = statement.columns().map((column) => column.name);
        // A `*` or `t.*` in the list expands to several result columns, so the count's place in the text is not its
        // place in the row: reading another integer column there would count the wrong number, silently.
        if (names.length !== found.listed)
          throw new Error(
            `The read probe cannot place the COUNT(*) among ${names.length} result columns (the select list names ${found.listed}; name the columns instead of *): ${key}`,
          );
        const name = names[found.position]!;
        countColumn = {
          position: found.position,
          name: names.indexOf(name) === names.lastIndexOf(name) ? name : undefined,
        };
      }
    }
    if (!countColumn || rows.length === 0) return 0;
    const { position, name } = countColumn;
    let values: unknown[];
    if (Array.isArray(rows[0])) values = (rows as unknown[][]).map((row) => row[position]);
    else if (name !== undefined) values = rows.map((row) => (row as Record<string, unknown>)[name]);
    else {
      // An object row keeps one value per column name, so a count whose name another result column shares is read by
      // position, from the same read run once more in array mode (a read: `aggregatedCountColumn` finds no count in a
      // write). The probe owns the copy, so it does not count as work it could not see.
      const byPosition = own(probe, prepare(sql));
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
  const record = (
    rows: readonly unknown[],
    started: number,
    mark: LockMark,
    args: readonly unknown[],
    read = true,
  ): void => {
    const sqlTotals = entry();
    if (!sqlTotals) return;
    if (read && !planRead) {
      planRead = true;
      const steps = classifyPlan(sql, planSteps(probe, prepare, sql)).unbounded;
      if (steps.length > 0 && sqlTotals.unboundedSteps.length === 0) {
        sqlTotals.unboundedSteps = steps;
        totals.unbounded.push({ sql: key, steps });
      }
    }
    // Held as it began, or a transaction opened while it ran (an iteration pulled across one).
    const underLock = mark.held || (totals.writeLock?.transactions ?? 0) > mark.transactions;
    const lock = underLock ? totals.writeLock : undefined;
    if (lock) {
      lock.executions += 1;
      sqlTotals.lockExecutions = (sqlTotals.lockExecutions ?? 0) + 1;
    }
    let bytes = 0;
    for (const row of rows) bytes += rowBytes(row);
    const ms = performance.now() - started;
    const beyond = sortedBeyond(args, rows.length);
    const countedRows = read ? aggregated(rows, args) : 0;
    totals.executions += 1;
    totals.rows += rows.length + beyond;
    totals.sortedRows += beyond;
    totals.aggregatedRows += countedRows;
    totals.bytes += bytes;
    sqlTotals.executions += 1;
    countOn(sqlTotals.on, db);
    sqlTotals.rows += rows.length + beyond;
    sqlTotals.sortedRows += beyond;
    sqlTotals.aggregatedRows += countedRows;
    sqlTotals.bytes += bytes;
    sqlTotals.ms += ms;
    if (counted) {
      const steps = counted.stat("vmStep");
      totals.vmSteps! += steps;
      sqlTotals.vmSteps! += steps;
      if (lock) {
        lock.vmSteps! += steps;
        sqlTotals.lockVmSteps = (sqlTotals.lockVmSteps ?? 0) + steps;
      }
    }
  };
  // An iteration of this statement that was pulled but not finished: a new execution resets the statement, so the
  // iteration is recorded first, with the rows and VM steps it got to.
  let unfinished: (() => void) | undefined;
  // Statement counters add up across executions; each execution starts from zero so `record` reads its own steps.
  const begin = (): void => {
    unfinished?.();
    counted?.resetStats();
  };
  return new Proxy(statement, {
    get(target, property) {
      if (property === "all") {
        return (...args: never[]) => {
          begin();
          const mark = lockMark(probe);
          const started = performance.now();
          const rows = target.all(...args);
          record(rows, started, mark, args);
          return rows;
        };
      }
      if (property === "get") {
        return (...args: never[]) => {
          begin();
          const mark = lockMark(probe);
          const started = performance.now();
          const row = target.get(...args);
          record(row === undefined ? [] : [row], started, mark, args);
          return row;
        };
      }
      if (property === "iterate") {
        // Recorded when the iteration ends, when the statement runs again, or when the probe ends, whichever comes
        // first: an iterator pulled by hand and never returned still counts what it ran.
        return function* (...args: never[]) {
          begin();
          const mark = lockMark(probe);
          const started = performance.now();
          const pulled: unknown[] = [];
          let settled = false;
          const settle = (): void => {
            if (settled) return;
            settled = true;
            probe.open.delete(settle);
            if (unfinished === settle) unfinished = undefined;
            record(pulled, started, mark, args);
          };
          unfinished = settle;
          probe.open.add(settle);
          try {
            for (const row of target.iterate(...args)) {
              pulled.push(row);
              yield row;
            }
          } finally {
            settle();
          }
        };
      }
      if (property === "run") {
        return (...args: never[]) => {
          begin();
          const mark = lockMark(probe);
          const started = performance.now();
          const result = target.run(...args);
          record([], started, mark, [], false);
          return result;
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

function emptyTotals(): ReadProbeTotals {
  const bySql = new Map<string, ReadProbeSqlTotals>();
  const totals: ReadProbeTotals = {
    statements: 0,
    executions: 0,
    rows: 0,
    sortedRows: 0,
    aggregatedRows: 0,
    bytes: 0,
    changes: 0,
    unbounded: [],
    bySql,
    forSql: (sql) => bySql.get(probeSqlKey(sql)),
    uncounted: [],
    writers: [],
    used: [],
  };
  if (vmStepsAvailable()) totals.vmSteps = 0;
  else if (process.env.WI_REQUIRE_VM_STEPS === "1")
    throw new Error(
      `WI_REQUIRE_VM_STEPS=1, but Node ${process.version} has no StatementSync.stat: VM steps need Node 26.8 or later.`,
    );
  return totals;
}

function beginProbe(): Probe {
  if (activeProbe) throw new Error("Read probes cannot be nested.");
  activeProbe = { totals: emptyTotals(), owned: new WeakSet(), open: new Set(), locked: new Set(), live: true };
  return activeProbe;
}

type Method = (...args: unknown[]) => unknown;

interface SqlitePrototypes {
  database: DatabaseSync;
  statement: StatementSync;
  /** Shared by every tag store (`createTagStore`); null where stores do not share one (Node 24 gives each its own). */
  tagStore: object | null;
  session: object;
}

let prototypes: SqlitePrototypes | undefined;

/**
 * The prototypes the probe wraps, taken from a `:memory:` connection the factory opens, so this module imports
 * node:sqlite only as a type (tests/storage/sqlite-connection-boundary.test.ts). A connection's prototype is its class's
 * (the storage tests' subclass, tests/helpers/sqlite-no-flush.ts, included), and a tag store's and a session's are
 * reached only from an instance. First read as a probe begins (`emptyTotals`), before any hook is live: the factory's
 * settings are statements of their own.
 */
function sqlitePrototypes(): SqlitePrototypes {
  if (prototypes) return prototypes;
  const db = openDatabaseConnection(":memory:");
  try {
    const tagStores = db as unknown as { createTagStore(): object };
    const [first, second] = [tagStores.createTagStore(), tagStores.createTagStore()].map(
      (store) => Object.getPrototypeOf(store) as object,
    );
    prototypes = {
      database: Object.getPrototypeOf(db) as DatabaseSync,
      statement: Object.getPrototypeOf(db.prepare("SELECT 1")) as StatementSync,
      tagStore: first === second ? first! : null,
      session: Object.getPrototypeOf(db.createSession()) as object,
    };
  } finally {
    db.close();
  }
  return prototypes;
}

/**
 * Every node:sqlite route to SQL work other than a statement the probe prepared, by prototype: called while a probe is
 * live, each is listed as uncounted. A tag store prepares and caches its own statements inside node:sqlite: one made
 * inside the probe is refused when it is made, and one made before it when it runs (Node 26; on Node 24 each store has
 * its own prototype, so a store made before the probe is not seen there, and the work gates run on Node 26). A
 * changeset is applied and a session's changeset read without a statement, and `serialize`/`deserialize` copy every
 * page.
 * tests/storage/read-probe-escapes.test.ts lists every method of node:sqlite's classes (Node 26's `Database` and
 * `Statement` are the same classes), so a method or class a new Node adds fails there until it is classified.
 * `DatabaseSync.exec` is guarded on its own (transaction control passes), and `backup()` is a module function the
 * recall evaluator needs (docs/testing.md, "讀取工作量").
 */
function uncountedRoutes(): Array<{ name: string; prototype: object | undefined; methods: string[] }> {
  const { database, tagStore, session } = sqlitePrototypes();
  return [
    {
      name: "DatabaseSync",
      prototype: database,
      methods: ["createTagStore", "applyChangeset", "serialize", "deserialize"],
    },
    { name: "tag store", prototype: tagStore ?? undefined, methods: ["all", "get", "iterate", "run"] },
    { name: "Session", prototype: session, methods: ["changeset", "patchset"] },
  ];
}

/**
 * Wraps `method` of `prototype` so a call while the probe is live may add to `uncounted`; returns the undo.
 */
function guardMethod(
  probe: Probe,
  prototype: object,
  method: string,
  uncounted: (self: unknown, args: unknown[]) => string | undefined,
): () => void {
  const target = prototype as Record<string, Method>;
  const original = target[method];
  if (typeof original !== "function") return () => undefined;
  target[method] = function (this: unknown, ...args: unknown[]) {
    if (probe.live) {
      const item = uncounted(this, args);
      if (item !== undefined) probe.totals.uncounted.push(item);
    }
    return original.apply(this, args);
  };
  return () => {
    target[method] = original;
  };
}

/*
 * Follows the write transactions of every connection through `exec`, the route all transaction control takes here (a
 * statement or `exec` script that is not one transaction-control statement is uncounted work and fails the probe). A
 * segment opens only once the BEGIN has succeeded, so one refused with SQLITE_BUSY opens none.
 */
function followWriteLock(probe: Probe): () => void {
  const prototype = sqlitePrototypes().database as unknown as Record<string, Method>;
  const original = prototype.exec!;
  prototype.exec = function (this: DatabaseSync, ...args: unknown[]) {
    if (!probe.live) return original.apply(this, args);
    // Before the statement: a transaction SQLite ended by itself must not pass for the one this call may open.
    lockHeld(probe);
    const result = original.apply(this, args);
    if (WRITE_TRANSACTION.test(String(args[0]))) {
      const lock = (probe.totals.writeLock ??= {
        transactions: 0,
        executions: 0,
        ...(probe.totals.vmSteps === undefined ? {} : { vmSteps: 0 }),
      });
      lock.transactions += 1;
      probe.locked.add(this);
    } else lockHeld(probe);
    return result;
  };
  return () => {
    prototype.exec = original;
  };
}

/*
 * Lists the work the probe cannot count while it is live: a statement this probe did not prepare (before the probe, in
 * an earlier probe, or on a connection `withReadProbe` does not watch; a statement has no handle on its database, so the
 * check is by statement), `exec` SQL other than transaction control on any connection, and the routes of
 * `uncountedRoutes`.
 */
function guardUncounted(probe: Probe): () => void {
  const undo: Array<() => void> = [];
  for (const method of ["all", "get", "iterate", "run"])
    undo.push(
      guardMethod(probe, sqlitePrototypes().statement, method, (self) =>
        probe.owned.has(self as StatementSync)
          ? undefined
          : `prepared outside the probe: ${excerpt((self as StatementSync).sourceSQL)}`,
      ),
    );
  undo.push(
    guardMethod(probe, sqlitePrototypes().database, "exec", (_self, [sql]) =>
      TRANSACTION_CONTROL.test(String(sql)) ? undefined : `exec: ${excerpt(String(sql))}`,
    ),
  );
  undo.push(followWriteLock(probe));
  for (const route of uncountedRoutes()) {
    if (!route.prototype) continue;
    for (const method of route.methods)
      undo.push(
        guardMethod(probe, route.prototype, method, (_self, args) => `${route.name}.${method}: ${describeCall(args)}`),
      );
  }
  return () => {
    for (const restore of undo.reverse()) restore();
  };
}

/*
 * `changes`: each connection's total_changes is read when the probe first prepares on it and again when the probe ends
 * or the connection closes (`close()` or `Symbol.dispose`, as `using` does), so a connection counts its writes once
 * whatever statement made them.
 */
function changeLedger(probe: Probe, prepareOn: (db: DatabaseSync, sql: string) => StatementSync) {
  const { totals } = probe;
  const started = new Map<DatabaseSync, number>();
  const read = (db: DatabaseSync): number =>
    (own(probe, prepareOn(db, "SELECT total_changes() AS changes")).get() as { changes: number }).changes;
  const settle = (db: DatabaseSync): void => {
    const start = started.get(db);
    if (start === undefined) return;
    started.delete(db);
    if (!db.isOpen) return;
    const written = read(db) - start;
    totals.changes += written;
    if (written > 0) totals.writers.push(db);
  };
  const prototype = sqlitePrototypes().database as unknown as Record<string | symbol, Method>;
  const closers = ["close", Symbol.dispose].filter((key) => typeof prototype[key] === "function");
  const originals = closers.map((key) => prototype[key]!);
  closers.forEach((key, index) => {
    prototype[key] = function (this: DatabaseSync, ...args: unknown[]) {
      settle(this);
      return originals[index]!.apply(this, args);
    };
  });
  return {
    see(db: DatabaseSync): void {
      if (started.has(db)) return;
      started.set(db, read(db));
      totals.used.push(db);
    },
    end(): void {
      closers.forEach((key, index) => {
        prototype[key] = originals[index]!;
      });
      for (const db of [...started.keys()]) settle(db);
    },
  };
}

/** Ends `probe`: records its unfinished iterations, settles its writes and undoes its hooks, live until the last. */
function finishProbe(probe: Probe, ledger: { end(): void }, restore: () => void): void {
  try {
    for (const settle of [...probe.open]) settle();
    ledger.end();
  } finally {
    probe.live = false;
    restore();
    activeProbe = undefined;
  }
}

function endProbe(totals: ReadProbeTotals): void {
  if (totals.uncounted.length > 0) throw new ReadProbeUncountedError(totals.uncounted);
}

/*
 * Which connections are new (each may read the identity once in the cold check, `bench/lib/work-baseline.mjs`). A
 * connection prepares a statement in the very call that opens it (`connect`'s settings), so the first prepare of a
 * connection dates its opening: once `trackConnections` is on, each connection is numbered by its first prepare, and
 * `connectionMark()` is the number so far. A connection first prepared on after a mark is one opened after it; one not
 * numbered at all (opened before tracking began) is old. Cost: one WeakMap lookup per prepare.
 */
const firstPrepared = new WeakMap<DatabaseSync, number>();
let connectionCount = 0;
let tracking = false;

/** @internal test-only. Starts numbering connections by their first prepare, for the rest of the process (idempotent). */
export function trackConnections(): void {
  if (tracking) return;
  tracking = true;
  const prototype = sqlitePrototypes().database;
  const original = prototype.prepare;
  prototype.prepare = function (this: DatabaseSync, sql: string) {
    if (!firstPrepared.has(this)) firstPrepared.set(this, (connectionCount += 1));
    return original.call(this, sql);
  } as DatabaseSync["prepare"];
}

/**
 * @internal test-only. A judgment of which connections are opened after this call: true for a connection whose first
 * prepare comes later (`trackConnections` must be on, or no connection is new).
 */
export function connectionMark(): (db: DatabaseSync) => boolean {
  const mark = connectionCount;
  return (db) => (firstPrepared.get(db) ?? 0) > mark;
}

/**
 * @internal test-only. Counts the work of every statement `run` prepares on `db`: executions, rows, bytes, unbounded
 * plan steps and, where Node reports them, VM steps. Any other SQL run inside the probe, on `db` or another connection,
 * is uncounted work and fails the probe (`ReadProbeTotals.uncounted`). `run` gets the totals as they add up, each
 * execution counted when it finishes, so it can read the work done between two points of its own.
 */
export function withReadProbe<T>(
  db: DatabaseSync,
  run: (totals: ReadProbeTotals) => T,
): { value: T; totals: ReadProbeTotals } {
  const probe = beginProbe();
  const { totals } = probe;
  const ownPrepare = Object.prototype.hasOwnProperty.call(db, "prepare") ? db.prepare : undefined;
  const original = db.prepare.bind(db);
  const restoreGuards = guardUncounted(probe);
  const ledger = changeLedger(probe, (_db, sql) => original(sql));
  db.prepare = ((sql: string) => {
    totals.statements += 1;
    ledger.see(db);
    return wrapStatement(probe, db, original(sql), sql, original);
  }) as DatabaseSync["prepare"];
  let value: T;
  try {
    value = run(totals);
  } finally {
    finishProbe(probe, ledger, () => {
      if (ownPrepare) db.prepare = ownPrepare;
      else delete (db as { prepare?: unknown }).prepare;
      restoreGuards();
    });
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
  const probe = beginProbe();
  const { totals } = probe;
  const prototype = sqlitePrototypes().database;
  const original = prototype.prepare;
  const restoreGuards = guardUncounted(probe);
  const ledger = changeLedger(probe, (db, sql) => original.call(db, sql));
  prototype.prepare = function (this: DatabaseSync, sql: string) {
    const prepare = (text: string): StatementSync => original.call(this, text);
    if (!probe.live || /^\s*EXPLAIN\b/i.test(sql)) return own(probe, prepare(sql));
    totals.statements += 1;
    ledger.see(this);
    return wrapStatement(probe, this, prepare(sql), sql, prepare);
  } as DatabaseSync["prepare"];
  let value: T;
  try {
    value = await run();
  } finally {
    finishProbe(probe, ledger, () => {
      prototype.prepare = original;
      restoreGuards();
    });
  }
  endProbe(totals);
  return { value, totals };
}
