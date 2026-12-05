// Planner statistics states for the reads that must plan the same whatever `sqlite_stat1` holds, and the per-statement
// record (plan, rows, VM steps) that compares them (docs/architecture.md, "查詢計畫不依賴統計").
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

function mixedStats(old: StatRow[], fresh: StatRow[], inverse: boolean): StatRow[] {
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

export type ObservedRead = { sql: string; plan: string; rows: number; vmSteps?: number };

type Counted = StatementSync & { stat?: (name: "vmStep") => number; resetStats?: () => void };

/**
 * Runs `action` and returns what each statement it executed did, in order: the statement, its plan for the values it
 * was bound to, the rows it returned and, where Node counts them (`StatementSync.stat`), its VM steps.
 */
export function observeReads<T>(db: DatabaseSync, action: () => T): { result: T; reads: ObservedRead[] } {
  const reads: ObservedRead[] = [];
  const prototype = StatementSync.prototype as unknown as Record<"all" | "get", (...values: unknown[]) => unknown>;
  const original = { all: prototype.all, get: prototype.get };
  const explainOf = (sql: string, values: unknown[]) =>
    (original.all.call(db.prepare(`EXPLAIN QUERY PLAN ${sql}`), ...values) as Array<{ detail: string }>)
      .map((row) => row.detail)
      .join("\n");
  for (const method of ["all", "get"] as const) {
    prototype[method] = function (this: Counted, ...values: unknown[]) {
      const sql = this.sourceSQL;
      if (/^\s*(EXPLAIN|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql)) {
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
  try {
    return { result: action(), reads };
  } finally {
    prototype.all = original.all;
    prototype.get = original.get;
  }
}
