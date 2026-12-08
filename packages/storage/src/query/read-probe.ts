import type { DatabaseSync, StatementSync } from "node:sqlite";
import { openDatabaseConnection } from "../database-connection.js";
import { PAGE_ANCHORS } from "./page-anchors.js";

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

/**
 * The live probe. Probes do not nest, so there is at most one. `owned` holds the statements this probe prepared or runs
 * itself: a statement from an earlier probe is not in it, so a statement cache cannot carry work from one probe into the
 * next unseen. `open` settles the iterations that were pulled but not finished when the probe ends.
 */
interface Probe {
  totals: ReadProbeTotals;
  owned: WeakSet<StatementSync>;
  open: Set<() => void>;
  live: boolean;
}

function excerpt(sql: string): string {
  const flat = sql.replace(/\s+/g, " ").trim();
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
/** The alias a statement reads a page's anchor list under (`withPageAnchors`). */
const ANCHOR_LIST = new RegExp(`\\b${PAGE_ANCHORS.replace(".", "\\.")}\\s+(?:AS\\s+)?(\\w+)`, "i");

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
 * ORDER BY. Not listed: a scan of a virtual table such as `json_each` (its rows are the bound argument) or of a page's
 * anchor list (its rows are the list the read wrote, `withPageAnchors`), of an intermediate result the plan built (its
 * rows were counted where they were read), and of a constant row. A read's
 * returned rows say nothing about such a step, so it is listed by plan.
 */
export function classifyPlan(sql: string, plan: readonly PlanStep[]): PlanClass {
  const details = plan.map((step) => step.detail);
  const intermediate = new Set(details.flatMap((detail) => INTERMEDIATE.exec(detail)?.[1] ?? []));
  const fullSort = sortsEveryMatch(plan);
  const paged = PAGE_CLAUSE.test(sql) && !fullSort;
  const anchors = ANCHOR_LIST.exec(sql)?.[1];
  const unbounded = details.filter((detail) => {
    if (UNBOUNDED_TREE.test(detail)) return true;
    const scan = SCAN_STEP.exec(detail);
    if (!scan) return false;
    const [, name, kind] = scan;
    if (
      kind === "VIRTUAL TABLE" ||
      name === anchors ||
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

function wrapStatement(
  probe: Probe,
  statement: StatementSync,
  sql: string,
  prepare: (sql: string) => StatementSync,
): StatementSync {
  own(probe, statement);
  const { totals } = probe;
  const key = sql.replace(/\s+/g, " ").trim();
  const counted = vmStepsAvailable() ? (statement as CountedStatement) : undefined;
  let sorted: ReturnType<typeof sortedPageCounter> | null = null;
  let planRead = false;
  const entry = (): ReadProbeSqlTotals | undefined => {
    if (!probe.live) return undefined;
    let found = totals.bySql.get(key);
    if (!found) {
      found = { executions: 0, rows: 0, sortedRows: 0, bytes: 0, ms: 0, unboundedSteps: [] };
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
  const record = (rows: readonly unknown[], started: number, args: readonly unknown[], read = true): void => {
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
        // Recorded when the iteration ends, when the statement runs again, or when the probe ends, whichever comes
        // first: an iterator pulled by hand and never returned still counts what it ran.
        return function* (...args: never[]) {
          begin();
          const started = performance.now();
          const pulled: unknown[] = [];
          let settled = false;
          const settle = (): void => {
            if (settled) return;
            settled = true;
            probe.open.delete(settle);
            if (unfinished === settle) unfinished = undefined;
            record(pulled, started, args);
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
    writers: [],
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
  activeProbe = { totals: emptyTotals(), owned: new WeakSet(), open: new Set(), live: true };
  return activeProbe;
}

type Method = (...args: unknown[]) => unknown;

interface SqlitePrototypes {
  database: DatabaseSync;
  statement: StatementSync;
  /** Shared by every tag store (`createTagStore`); null where stores do not share one (Node 24 gives each its own). */
  tagStore: object | null;
  session: object | undefined;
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
    const create = (db as unknown as { createTagStore?: () => object }).createTagStore;
    const [first, second] = create
      ? [create.call(db), create.call(db)].map((store) => Object.getPrototypeOf(store) as object)
      : [];
    prototypes = {
      database: Object.getPrototypeOf(db) as DatabaseSync,
      statement: Object.getPrototypeOf(db.prepare("SELECT 1")) as StatementSync,
      tagStore: first !== undefined && first === second ? first : null,
      session:
        typeof db.createSession === "function" ? (Object.getPrototypeOf(db.createSession()) as object) : undefined,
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
      if (!started.has(db)) started.set(db, read(db));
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

/**
 * @internal test-only. Counts the work of every statement `run` prepares on `db`: executions, rows, bytes, unbounded
 * plan steps and, where Node reports them, VM steps. Any other SQL run inside the probe, on `db` or another connection,
 * is uncounted work and fails the probe (`ReadProbeTotals.uncounted`).
 */
export function withReadProbe<T>(db: DatabaseSync, run: () => T): { value: T; totals: ReadProbeTotals } {
  const probe = beginProbe();
  const { totals } = probe;
  const ownPrepare = Object.prototype.hasOwnProperty.call(db, "prepare") ? db.prepare : undefined;
  const original = db.prepare.bind(db);
  const restoreGuards = guardUncounted(probe);
  const ledger = changeLedger(probe, (_db, sql) => original(sql));
  db.prepare = ((sql: string) => {
    totals.statements += 1;
    ledger.see(db);
    return wrapStatement(probe, original(sql), sql, original);
  }) as DatabaseSync["prepare"];
  let value: T;
  try {
    value = run();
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
    return wrapStatement(probe, prepare(sql), sql, prepare);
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
