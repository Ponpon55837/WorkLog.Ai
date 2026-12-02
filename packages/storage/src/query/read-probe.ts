import type { DatabaseSync, StatementSync } from "node:sqlite";

export interface ReadProbeSqlTotals {
  executions: number;
  rows: number;
  bytes: number;
  ms: number;
}

export interface ReadProbeTotals {
  statements: number;
  executions: number;
  rows: number;
  bytes: number;
  bySql: Map<string, ReadProbeSqlTotals>;
}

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

function wrapStatement(
  statement: StatementSync,
  sql: string,
  totals: ReadProbeTotals,
  live: () => boolean,
): StatementSync {
  const key = sql.replace(/\s+/g, " ").trim();
  const entry = (): ReadProbeSqlTotals | undefined => {
    if (!live()) return undefined;
    let found = totals.bySql.get(key);
    if (!found) {
      found = { executions: 0, rows: 0, bytes: 0, ms: 0 };
      totals.bySql.set(key, found);
    }
    return found;
  };
  const record = (rows: readonly unknown[], started: number): void => {
    const sqlTotals = entry();
    if (!sqlTotals) return;
    let bytes = 0;
    for (const row of rows) bytes += rowBytes(row);
    const ms = performance.now() - started;
    totals.executions += 1;
    totals.rows += rows.length;
    totals.bytes += bytes;
    sqlTotals.executions += 1;
    sqlTotals.rows += rows.length;
    sqlTotals.bytes += bytes;
    sqlTotals.ms += ms;
  };
  return new Proxy(statement, {
    get(target, property) {
      if (property === "all") {
        return (...args: never[]) => {
          const started = performance.now();
          const rows = target.all(...args);
          record(rows, started);
          return rows;
        };
      }
      if (property === "get") {
        return (...args: never[]) => {
          const started = performance.now();
          const row = target.get(...args);
          record(row === undefined ? [] : [row], started);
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
            record(pulled, started);
          }
        };
      }
      if (property === "run") {
        return (...args: never[]) => {
          const started = performance.now();
          const result = target.run(...args);
          record([], started);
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
  const totals: ReadProbeTotals = { statements: 0, executions: 0, rows: 0, bytes: 0, bySql: new Map() };
  const hadOwnPrepare = Object.prototype.hasOwnProperty.call(db, "prepare");
  const ownPrepare = hadOwnPrepare ? db.prepare : undefined;
  const original = db.prepare.bind(db);
  let live = true;
  db.prepare = ((sql: string) => {
    totals.statements += 1;
    return wrapStatement(original(sql), sql, totals, () => live);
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
