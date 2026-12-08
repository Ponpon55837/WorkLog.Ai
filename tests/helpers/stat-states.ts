// Planner statistics states for the reads that must plan the same whatever `sqlite_stat1` holds, and the per-statement
// record (plan, rows, VM steps) that compares them (docs/architecture.md, "查詢計畫不依賴統計"). SQLite here is built
// without SQLITE_ENABLE_STAT4, so `sqlite_stat1` is the only statistics table the planner reads.
import { StatementSync, type DatabaseSync } from "node:sqlite";

export type StatRow = { tbl: string; idx: string | null; stat: string };

/**
 * - `none`: no statistics, as a database that never ran `ANALYZE`.
 * - `analyzed`: a fresh `ANALYZE` of the data as it is.
 * - `stale`: statistics taken while the tables were small, kept after they grew.
 * - `mixed` and `mixed-inverse`: within one table, every other index carries the old statistics and the rest fresh
 *   ones, as an `ANALYZE` of only some indexes leaves it; the two variants swap which ones.
 */
export const STAT_STATES = ["none", "analyzed", "stale", "mixed", "mixed-inverse"] as const;
export type StatState = (typeof STAT_STATES)[number];

/** The statistics a fresh `ANALYZE` writes for the data as it is now; the table is left empty again. */
export function takeStats(db: DatabaseSync): StatRow[] {
  db.exec("ANALYZE");
  const rows = db.prepare("SELECT tbl, idx, stat FROM sqlite_stat1 ORDER BY tbl, idx").all() as StatRow[];
  db.exec("DELETE FROM sqlite_stat1");
  db.exec("ANALYZE sqlite_schema");
  return rows;
}

/** Within each table, every other index keeps its row from `old` and the rest take theirs from `fresh`. */
export function mixedStats(old: StatRow[], fresh: StatRow[], inverse: boolean): StatRow[] {
  const oldOf = new Map(old.map((row) => [`${row.tbl}\u0000${row.idx ?? ""}`, row]));
  const byTable = new Map<string, StatRow[]>();
  for (const row of fresh) byTable.set(row.tbl, [...(byTable.get(row.tbl) ?? []), row]);
  return [...byTable.values()].flatMap((rows) =>
    rows.map((row, index) =>
      index % 2 === (inverse ? 1 : 0) ? row : (oldOf.get(`${row.tbl}\u0000${row.idx ?? ""}`) ?? row),
    ),
  );
}

/** Replaces the planner statistics with those of `state` and makes the connection load them. */
export function enterStatState(db: DatabaseSync, state: StatState, old: StatRow[], fresh: StatRow[]): void {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'").get()) db.exec("ANALYZE sqlite_schema");
  db.exec("DELETE FROM sqlite_stat1");
  const rows = {
    none: [],
    analyzed: fresh,
    stale: old,
    mixed: mixedStats(old, fresh, false),
    "mixed-inverse": mixedStats(old, fresh, true),
  }[state];
  const insert = db.prepare("INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES (?, ?, ?)");
  for (const row of rows) insert.run(row.tbl, row.idx, row.stat);
  db.exec("ANALYZE sqlite_schema");
}

/** Every number of a `sqlite_stat1` row, flags dropped. */
function statNumbers(stat: string): string[] {
  return stat.split(" ").filter((part) => /^\d+$/.test(part));
}

const claim = (stat: string, rows: string, perKey: (position: number) => string) =>
  [
    rows,
    ...statNumbers(stat)
      .slice(1)
      .map((_, position) => perKey(position)),
  ].join(" ");

/**
 * Statistics no `ANALYZE` of the data writes but a file can hold, each made from the fresh rows: hand edits, a tool
 * that wrote its own, or statistics taken under a schema whose indexes have since changed. They widen the states a
 * read is checked in; passing them does not prove a plan holds in every statistics a file could hold.
 * - `one-row`: every table and every index prefix claims one row.
 * - `garbage`: numbers SQLite reads as zero or not at all.
 * - `unique-all`: a billion rows, every index prefix unique.
 * - `useless-all`: a billion rows, no index narrows anything.
 * - `only-knowledge`: only `knowledge` has statistics, claiming one row; every other table has none.
 * - `knowledge-skew`: `knowledge`'s primary-key index claims to narrow nothing, its other indexes to find one row.
 * - `review-items-skew`: on `agent_review_request_items`, the item index claims one row per item, the effective and
 *   project indexes nothing.
 * - `flags`: the fresh numbers with `noskipscan` and a row size on alternate indexes. Not `unordered`: that keyword
 *   forbids every use of the index's order, which no statement can override, and only a hand edit writes it (an
 *   `ANALYZE`, as Database maintenance runs, replaces the row).
 */
export const HOSTILE_STAT_STATES = {
  "one-row": (fresh: StatRow[]) => fresh.map((row) => ({ ...row, stat: statNumbers(row.stat).fill("1").join(" ") })),
  garbage: (fresh: StatRow[]) =>
    fresh.map((row, index) => ({ ...row, stat: ["0", "x y z", "-5 -1", "0 0 0 0"][index % 4]! })),
  "unique-all": (fresh: StatRow[]) => fresh.map((row) => ({ ...row, stat: claim(row.stat, "1000000000", () => "1") })),
  "useless-all": (fresh: StatRow[]) =>
    fresh.map((row) => ({ ...row, stat: claim(row.stat, "1000000000", () => "1000000000") })),
  "only-knowledge": (fresh: StatRow[]) =>
    fresh
      .filter((row) => row.tbl === "knowledge")
      .map((row) => ({ ...row, stat: statNumbers(row.stat).fill("1").join(" ") })),
  "knowledge-skew": (fresh: StatRow[]) =>
    fresh.map((row) =>
      row.tbl !== "knowledge"
        ? row
        : {
            ...row,
            stat: claim(row.stat, "1000000", () => (row.idx?.startsWith("sqlite_autoindex") ? "1000000" : "1")),
          },
    ),
  "review-items-skew": (fresh: StatRow[]) =>
    fresh.map((row) =>
      row.tbl !== "agent_review_request_items"
        ? row
        : {
            ...row,
            stat: claim(row.stat, "1000000", () =>
              row.idx === "idx_agent_review_items_effective" ||
              row.idx === "idx_agent_review_items_project_kind_decided"
                ? "1000000"
                : "1",
            ),
          },
    ),
  flags: (fresh: StatRow[]) =>
    fresh.map((row, index) => ({
      ...row,
      stat: index % 2 === 0 ? `${row.stat} noskipscan sz=200` : `${row.stat} sz=12`,
    })),
} satisfies Record<string, (fresh: StatRow[]) => StatRow[]>;
export type HostileStatState = keyof typeof HOSTILE_STAT_STATES;

/** Replaces the planner statistics with `rows` and makes the connection load them. */
export function enterStats(db: DatabaseSync, rows: readonly StatRow[]): void {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'").get()) db.exec("ANALYZE sqlite_schema");
  db.exec("DELETE FROM sqlite_stat1");
  const insert = db.prepare("INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES (?, ?, ?)");
  for (const row of rows) insert.run(row.tbl, row.idx, row.stat);
  db.exec("ANALYZE sqlite_schema");
}

export type ObservedRead = { sql: string; plan: string; rows: number; vmSteps?: number };

type Counted = StatementSync & { stat?: (name: "vmStep") => number; resetStats?: () => void };

/**
 * Runs `action` and returns what each statement it executed did, in order: the statement, its plan for the values it
 * was bound to, the rows it returned and, where Node counts them (`StatementSync.stat`), its VM steps. A statement read
 * with `iterate` is recorded when its walk ends or is abandoned, with the rows it yielded.
 */
export function observeReads<T>(db: DatabaseSync, action: () => T): { result: T; reads: ObservedRead[] } {
  const reads: ObservedRead[] = [];
  const prototype = StatementSync.prototype as unknown as Record<
    "all" | "get" | "iterate",
    (...values: unknown[]) => unknown
  >;
  const original = { all: prototype.all, get: prototype.get, iterate: prototype.iterate };
  const explainOf = (sql: string, values: unknown[]) =>
    (original.all.call(db.prepare(`EXPLAIN QUERY PLAN ${sql}`), ...values) as Array<{ detail: string }>)
      .map((row) => row.detail)
      .join("\n");
  const skipped = (sql: string) => /^\s*(EXPLAIN|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql);
  for (const method of ["all", "get"] as const) {
    prototype[method] = function (this: Counted, ...values: unknown[]) {
      const sql = this.sourceSQL;
      if (skipped(sql)) {
        return original[method].apply(this, values);
      }
      this.resetStats?.();
      const out = original[method].apply(this, values);
      const vmSteps = this.stat?.("vmStep");
      reads.push({
        sql,
        plan: explainOf(sql, values),
        rows: method === "all" ? (out as unknown[]).length : out === undefined ? 0 : 1,
        ...(vmSteps === undefined ? {} : { vmSteps }),
      });
      return out;
    };
  }
  prototype.iterate = function (this: Counted, ...values: unknown[]) {
    const sql = this.sourceSQL;
    const inner = original.iterate.apply(this, values) as IterableIterator<unknown>;
    if (skipped(sql)) return inner;
    this.resetStats?.();
    let rows = 0;
    let recorded = false;
    const record = () => {
      if (recorded) return;
      recorded = true;
      const vmSteps = this.stat?.("vmStep");
      reads.push({ sql, plan: explainOf(sql, values), rows, ...(vmSteps === undefined ? {} : { vmSteps }) });
    };
    const walk: IterableIterator<unknown> = {
      [Symbol.iterator]: () => walk,
      next: () => {
        const step = inner.next();
        if (step.done) record();
        else rows += 1;
        return step;
      },
      return: (value?: unknown) => {
        record();
        return inner.return?.(value) ?? { done: true, value };
      },
    };
    return walk;
  };
  try {
    return { result: action(), reads };
  } finally {
    prototype.all = original.all;
    prototype.get = original.get;
    prototype.iterate = original.iterate;
  }
}
