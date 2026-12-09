// The per-statement record (plan, rows, VM steps) of what an action read, for tests that compare reads.
import { StatementSync, type DatabaseSync } from "node:sqlite";

export type ObservedRead = { sql: string; values: unknown[]; plan: string; rows: number; vmSteps?: number };

type Counted = StatementSync & { stat?: (name: "vmStep") => number; resetStats?: () => void };

/**
 * Runs `action` and returns what each statement it executed did, in order: the statement, the values it was bound to,
 * its plan for them, the rows it returned and, where Node counts them (`StatementSync.stat`), its VM steps. A statement read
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
        values,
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
      reads.push({ sql, values, plan: explainOf(sql, values), rows, ...(vmSteps === undefined ? {} : { vmSteps }) });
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
