import type { DatabaseSync, SQLInputValue } from "node:sqlite";

/** What a write step fails with: its own statement refused, a full disk, or a lock held by another connection. */
export const FAULTS = ["statement", "full", "busy"] as const;
export type Fault = (typeof FAULTS)[number];

const ERRORS: Record<Fault, { errcode: number; message: string }> = {
  statement: { errcode: 1, message: "synthetic statement failure" },
  full: { errcode: 13, message: "database or disk is full" },
  busy: { errcode: 5, message: "database is locked" },
};
const RUNS = new Set<PropertyKey>(["run", "get", "all", "iterate"]);
const WRITES_ROWS = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|WITH\b[\s\S]*\b(?:INSERT|UPDATE|DELETE)\b)/i;
const NESTS = /^\s*(?:SAVEPOINT|RELEASE)\b/i;

export interface WatchedWrites {
  /** The write steps reached so far: BEGIN IMMEDIATE, every statement that writes rows, each savepoint, and COMMIT. */
  readonly steps: readonly string[];
  readonly fired: boolean;
  /** Rows changed by statements not counted as a step; anything but 0 means a write the sweep cannot reach. */
  uncounted(): number;
}

/**
 * Counts the write steps of `db`, and makes the `failAt`-th (from 1) throw `fault` in place of running. A full disk
 * makes the engine roll the open transaction back before it answers; the other two leave the transaction open.
 * `ran` is told the number of each step once its statement has run.
 */
export function watchWrites(
  db: DatabaseSync,
  failAt = Infinity,
  fault: Fault = "statement",
  ran?: (step: number) => void,
): WatchedWrites {
  const prepare = db.prepare.bind(db);
  const exec = db.exec.bind(db);
  const changes = prepare("SELECT total_changes() AS n");
  const totalChanges = () => Number((changes.get() as { n: number }).n);
  const steps: string[] = [];
  let fired = false;
  let writing = false;
  let uncounted = 0;

  const isStep = (sql: string): boolean => {
    if (/^\s*BEGIN IMMEDIATE/i.test(sql)) return (writing = true);
    if (/^\s*(?:COMMIT|ROLLBACK\s*;?\s*$)/i.test(sql) && writing) {
      writing = false;
      return /COMMIT/i.test(sql);
    }
    return WRITES_ROWS.test(sql) || NESTS.test(sql);
  };
  const run = <T>(sql: string, statement: () => T): T => {
    if (!isStep(sql)) {
      const before = totalChanges();
      const result = statement();
      uncounted += totalChanges() - before;
      return result;
    }
    const step = steps.push(sql.replace(/\s+/g, " ").trim());
    if (step !== failAt) {
      const result = statement();
      ran?.(step);
      return result;
    }
    fired = true;
    if (fault === "full" && db.isTransaction) exec("ROLLBACK");
    else writing = db.isTransaction;
    throw Object.assign(new Error(ERRORS[fault].message), { code: "ERR_SQLITE_ERROR", ...ERRORS[fault] });
  };

  db.exec = (sql) => run(sql, () => exec(sql));
  db.prepare = (sql) =>
    new Proxy(prepare(sql), {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== "function") return value;
        const method = value.bind(target) as (...values: SQLInputValue[]) => unknown;
        return RUNS.has(key) ? (...values: SQLInputValue[]) => run(sql, () => method(...values)) : method;
      },
    });
  return {
    steps,
    get fired() {
      return fired;
    },
    uncounted: () => uncounted,
  };
}
