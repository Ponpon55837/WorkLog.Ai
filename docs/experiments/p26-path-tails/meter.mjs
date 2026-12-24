// VM steps of everything a piece of code runs on any connection: each statement's own SQLite counter, after minus
// before. Trigger programs are inside the statement that fires them. FTS5's internal statements are not visible.
import { performance } from "node:perf_hooks";
import { DatabaseSync, StatementSync } from "node:sqlite";

let touched;
const texts = new WeakMap();
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql, ...rest) {
  const statement = prepare.call(this, sql, ...rest);
  texts.set(statement, sql);
  return statement;
};
const steps = (statement) => statement.stat("vmStep");
for (const name of ["run", "get", "all", "iterate"]) {
  const original = StatementSync.prototype[name];
  StatementSync.prototype[name] = function (...parameters) {
    const into = touched;
    if (into && !into.has(this)) into.set(this, { before: steps(this), after: 0 });
    const result = original.apply(this, parameters);
    // Read at once: the connection may be closed before the measured code returns. An iterator is read at the end.
    if (into) into.get(this).after = name === "iterate" ? undefined : steps(this);
    return result;
  };
}

export function measure(run) {
  const outer = touched;
  touched = new Map();
  const started = performance.now();
  try {
    const value = run();
    const ms = performance.now() - started;
    let total = 0;
    const bySql = new Map();
    for (const [statement, { before, after }] of touched) {
      const own = (after ?? steps(statement)) - before;
      const sql = texts.get(statement);
      total += own;
      bySql.set(sql, (bySql.get(sql) ?? 0) + own);
    }
    return { value, steps: total, ms, bySql };
  } finally {
    touched = outer;
  }
}
