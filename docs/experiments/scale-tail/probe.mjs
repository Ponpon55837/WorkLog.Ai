/*
 * Preloaded into a server or an MCP process (`NODE_OPTIONS="--import <this file>"`, `WI_PROBE_OUT=<file>`): times every
 * SQL statement, and writes one line per HTTP request with the request's own time and its statements. SQL calls are
 * synchronous, so what is not SQL and not waiting is JavaScript. Changes nothing the product does.
 */
import { clearTimeout, setTimeout } from "node:timers";
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync } from "node:fs";
import http from "node:http";
import { performance } from "node:perf_hooks";
import process from "node:process";
import sqlite from "node:sqlite";

const out = process.env.WI_PROBE_OUT;
const scope = new AsyncLocalStorage();
export const everything = new Map();
let idle;
const SLOTS = new WeakMap();
function add(table, sql, ms, rows) {
  const entry = table.get(sql) ?? { calls: 0, ms: 0, rows: 0 };
  entry.calls += 1;
  entry.ms += ms;
  entry.rows += rows;
  table.set(sql, entry);
}
function record(sql, ms, rows) {
  add(everything, sql, ms, rows);
  if (process.env.WI_PROBE_IDLE) {
    // An MCP process has no requests to hang the statements on: what ran since the last idle moment is one line.
    clearTimeout(idle);
    idle = setTimeout(() => {
      const list = takeStatements();
      appendFileSync(
        process.env.WI_PROBE_IDLE,
        `${JSON.stringify({ at: performance.timeOrigin + performance.now(), sqlMs: list.reduce((sum, s) => sum + s.ms, 0), statements: list.filter((s) => s.ms >= 0.5).slice(0, 40) })}\n`,
      );
    }, 40);
    idle.unref();
  }
  const request = scope.getStore();
  if (request) add(request, sql, ms, rows);
}
const { DatabaseSync, StatementSync } = sqlite;
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql, ...rest) {
  const begun = performance.now();
  const statement = prepare.call(this, sql, ...rest);
  record(`(prepare)`, performance.now() - begun, 0);
  SLOTS.set(statement, sql);
  return statement;
};
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const begun = performance.now();
  try {
    return exec.call(this, sql);
  } finally {
    record(`exec: ${sql.slice(0, 200)}`, performance.now() - begun, 0);
  }
};
for (const method of ["run", "get", "all"]) {
  const original = StatementSync.prototype[method];
  StatementSync.prototype[method] = function (...values) {
    const begun = performance.now();
    let result;
    try {
      result = original.apply(this, values);
      return result;
    } finally {
      const rows = method === "all" ? (result?.length ?? 0) : method === "get" ? (result ? 1 : 0) : Number(result?.changes ?? 0);
      record(SLOTS.get(this) ?? "?", performance.now() - begun, rows);
    }
  };
}
const iterate = StatementSync.prototype.iterate;
StatementSync.prototype.iterate = function (...values) {
  const sql = SLOTS.get(this) ?? "?";
  const inner = iterate.apply(this, values);
  const next = inner.next.bind(inner);
  inner.next = () => {
    const begun = performance.now();
    const step = next();
    record(sql, performance.now() - begun, step.done ? 0 : 1);
    return step;
  };
  return inner;
};
const table = (statements) =>
  [...statements].map(([sql, entry]) => ({ sql, ...entry })).sort((left, right) => right.ms - left.ms);
if (out) {
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, request, response) {
    if (event !== "request") return emit.apply(this, arguments);
    const statements = new Map();
    const begun = performance.now();
    const cpu = process.cpuUsage();
    response.once("finish", () => {
      const used = process.cpuUsage(cpu);
      const list = table(statements);
      appendFileSync(
        out,
        `${JSON.stringify({
          path: request.url,
          from: begun,
          ms: performance.now() - begun,
          cpuMs: (used.user + used.system) / 1000,
          sqlMs: list.reduce((sum, entry) => sum + entry.ms, 0),
          statements: list.filter((entry) => entry.ms >= 0.5).slice(0, 25),
        })}\n`,
      );
    });
    return scope.run(statements, () => emit.apply(this, arguments));
  };
}
export const takeStatements = () => {
  const list = table(everything);
  everything.clear();
  return list;
};
