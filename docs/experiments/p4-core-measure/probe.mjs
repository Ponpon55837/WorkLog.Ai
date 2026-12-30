/* Counts statements, VM steps (Node 26) and rows written through node:sqlite, per SQL text. */
import { performance } from "node:perf_hooks";
import { DatabaseSync, StatementSync } from "node:sqlite";

export function installProbe() {
  const statements = new Map(); // statement -> { sql, executions, ms }
  const databases = new Set();
  const closedChanges = [];
  const execs = new Map();
  const prepare = DatabaseSync.prototype.prepare;
  const exec = DatabaseSync.prototype.exec;
  const close = DatabaseSync.prototype.close;
  const key = (sql) => sql.replace(/\s+/g, " ").trim();
  // Read after each execution: a statement of a closed database answers no more.
  const readSteps = (statement, entry) => {
    if (typeof statement.stat === "function") entry.steps = statement.stat("vmStep");
  };
  const totalChanges = (db) => prepare.call(db, "SELECT total_changes() AS n").get().n;
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    databases.add(this);
    const statement = prepare.call(this, sql, ...args);
    statements.set(statement, { sql: key(sql), executions: 0, ms: 0, steps: 0, stepsBefore: 0 });
    return statement;
  };
  DatabaseSync.prototype.exec = function (sql) {
    databases.add(this);
    const begun = performance.now();
    try {
      return exec.call(this, sql);
    } finally {
      const name = key(sql).slice(0, 200);
      const total = execs.get(name) ?? { executions: 0, ms: 0 };
      total.executions += 1;
      total.ms += performance.now() - begun;
      execs.set(name, total);
    }
  };
  DatabaseSync.prototype.close = function () {
    if (databases.delete(this) && this.isOpen) closedChanges.push(totalChanges(this) - (this.changesBefore ?? 0));
    return close.call(this);
  };
  for (const method of ["run", "get", "all"]) {
    const original = StatementSync.prototype[method];
    StatementSync.prototype[method] = function (...args) {
      const begun = performance.now();
      try {
        return original.apply(this, args);
      } finally {
        const entry = statements.get(this);
        if (entry) {
          entry.executions += 1;
          entry.ms += performance.now() - begun;
          readSteps(this, entry);
        }
      }
    };
  }
  const iterate = StatementSync.prototype.iterate;
  StatementSync.prototype.iterate = function (...args) {
    const entry = statements.get(this);
    if (entry) entry.executions += 1;
    const iterator = iterate.apply(this, args);
    const next = iterator.next.bind(iterator);
    iterator.next = () => {
      const begun = performance.now();
      let step;
      try {
        step = next();
        return step;
      } finally {
        if (entry) {
          entry.ms += performance.now() - begun;
          if (step?.done) readSteps(this, entry);
        }
      }
    };
    return iterator;
  };
  return {
    start() {
      for (const entry of statements.values()) {
        entry.executions = 0;
        entry.ms = 0;
        entry.stepsBefore = entry.steps;
      }
      execs.clear();
      closedChanges.length = 0;
      for (const db of databases) if (db.isOpen) db.changesBefore = totalChanges(db);
    },
    report() {
      const bySql = new Map();
      for (const entry of statements.values()) {
        if (!entry.executions) continue;
        const total = bySql.get(entry.sql) ?? { executions: 0, vmSteps: 0, ms: 0 };
        total.executions += entry.executions;
        total.ms += entry.ms;
        total.vmSteps += entry.steps - entry.stepsBefore;
        bySql.set(entry.sql, total);
      }
      const rows = [...bySql].map(([sql, t]) => ({ sql, ...t }));
      const open = [...databases].filter((db) => db.isOpen);
      return {
        statements: rows.reduce((n, r) => n + r.executions, 0),
        vmSteps: rows.reduce((n, r) => n + r.vmSteps, 0),
        changes:
          closedChanges.reduce((n, c) => n + c, 0) +
          open.reduce((n, db) => n + totalChanges(db) - (db.changesBefore ?? 0), 0),
        execCalls: [...execs.values()].reduce((n, e) => n + e.executions, 0),
        sql: rows,
        exec: [...execs].map(([sql, e]) => ({ sql, ...e })),
      };
    },
  };
}
