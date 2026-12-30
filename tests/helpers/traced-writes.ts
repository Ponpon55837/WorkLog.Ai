import { DatabaseSync, StatementSync } from "node:sqlite";

type Run = (...values: unknown[]) => unknown;

/**
 * The statements of `db` that change rows while `call` runs, taken from the prototypes, so that a statement prepared
 * before the watch of `watchWrites` is seen as well; `untraced` is what changed outside them.
 */
export async function traceWrites(db: DatabaseSync, call: () => unknown): Promise<{ sql: string[]; untraced: number }> {
  const changes = db.prepare("SELECT total_changes() AS n");
  // Bound before the prototypes are replaced, so that reading the count is not traced itself.
  const get = changes.get.bind(changes);
  const totalChanges = () => Number(get()?.n);
  const sql: string[] = [];
  let traced = 0;
  const originals: Array<[object, string, unknown]> = [];
  const trace = (prototype: object, method: string, textOf: (self: unknown, values: unknown[]) => string) => {
    const original = Reflect.get(prototype, method) as Run;
    originals.push([prototype, method, original]);
    Reflect.set(prototype, method, function (this: unknown, ...values: unknown[]) {
      const before = totalChanges();
      try {
        return original.apply(this, values);
      } finally {
        const changed = totalChanges() - before;
        traced += changed;
        if (changed > 0) sql.push(textOf(this, values).replace(/\s+/g, " ").trim());
      }
    });
  };
  const before = totalChanges();
  for (const method of ["run", "get", "all"])
    trace(StatementSync.prototype, method, (self) => (self as StatementSync).sourceSQL);
  trace(DatabaseSync.prototype, "exec", (_self, values) => String(values[0]));
  try {
    await call();
  } finally {
    for (const [prototype, method, original] of originals) Reflect.set(prototype, method, original);
  }
  return { sql, untraced: totalChanges() - before - traced };
}
