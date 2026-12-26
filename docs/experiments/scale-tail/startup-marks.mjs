/* Preloaded into the server: writes when it first ran SQL, when it asked to listen, and what the sweep's look took. */
import { setTimeout } from "node:timers";
import { appendFileSync } from "node:fs";
import net from "node:net";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync, StatementSync } from "node:sqlite";

const marks = { preload: performance.now(), sqlMs: 0 };
const timed = (prototype, method, look) => {
  const original = prototype[method];
  prototype[method] = function (...values) {
    const begun = performance.now();
    marks.firstSql ??= begun;
    try {
      return original.apply(this, values);
    } finally {
      const took = performance.now() - begun;
      if (marks.listen === undefined) marks.sqlMs += took;
      look?.(this, begun, took);
    }
  };
};
timed(DatabaseSync.prototype, "exec");
timed(DatabaseSync.prototype, "prepare");
timed(StatementSync.prototype, "get");
timed(StatementSync.prototype, "run");
timed(StatementSync.prototype, "all", (statement, begun, took) => {
  if (!statement.sourceSQL.includes("FROM projection_state") && !statement.sourceSQL.includes("FROM projection_walks")) return;
  marks.projectionAt ??= begun;
  marks.projectionMs = (marks.projectionMs ?? 0) + took;
});
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...values) {
  marks.listen ??= performance.now();
  this.once("listening", () => {
    marks.listening = performance.now();
    setTimeout(() => appendFileSync(process.env.WI_MARKS_OUT, `${JSON.stringify(marks)}\n`), 60);
  });
  return listen.apply(this, values);
};
