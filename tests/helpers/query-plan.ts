// Captures the statements an action runs against one table and explains them, for the cursor plan tests.
import type { DatabaseSync } from "node:sqlite";

export type Captured = { sql: string; parameters: unknown[] };

/** Runs `action` and returns every statement matching `table` it executed, with the values it was bound to. */
export function capture(db: DatabaseSync, table: RegExp, action: () => void): Captured[] {
  const calls: Captured[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (!table.test(sql) || /^\s*EXPLAIN/.test(sql)) return statement;
    for (const method of ["all", "get", "iterate"] as const) {
      const original = statement[method].bind(statement) as (...values: never[]) => unknown;
      (statement as unknown as Record<string, unknown>)[method] = (...values: never[]) => {
        calls.push({ sql, parameters: values });
        return original(...values);
      };
    }
    return statement;
  }) as typeof db.prepare;
  try {
    action();
  } finally {
    db.prepare = prepare;
  }
  return calls;
}

export function explain(db: DatabaseSync, call: Captured): string {
  return (
    db.prepare(`EXPLAIN QUERY PLAN ${call.sql}`).all(...(call.parameters as never[])) as Array<{ detail: string }>
  )
    .map((row) => row.detail)
    .join("\n");
}
