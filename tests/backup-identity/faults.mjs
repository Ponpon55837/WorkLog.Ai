// Counts, fails or kills at the n-th SQL statement text or file call, whichever connection or module makes it.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";

const FILE_CALLS = [
  "openSync",
  "writeSync",
  "fsyncSync",
  "linkSync",
  "unlinkSync",
  "rmSync",
  "mkdirSync",
  "mkdtempSync",
];
export const fault = { count: 0, at: 0, only: undefined, fire: undefined, fired: undefined };

function step(what) {
  fault.count += 1;
  if (!fault.fire || fault.fired) return;
  if (fault.only ? fault.only(what) : fault.count === fault.at) {
    fault.fired = what.slice(0, 60);
    fault.fire(what);
  }
}
for (const name of FILE_CALLS) {
  const real = fs[name];
  fs[name] = (...args) => {
    step(`fs.${name}`);
    return real(...args);
  };
}
syncBuiltinESMExports();
for (const name of ["exec", "prepare"]) {
  const real = DatabaseSync.prototype[name];
  DatabaseSync.prototype[name] = function (sql, ...rest) {
    step(`sql.${sql}`);
    return real.call(this, sql, ...rest);
  };
}
export function arm(options) {
  Object.assign(fault, { count: 0, at: 0, only: undefined, fire: undefined, fired: undefined }, options);
}
export const ERRORS = [
  () => new Error("injected"),
  () => Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 10 }),
  () => Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 }),
  () => Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }),
  () => Object.assign(new Error("EROFS: read-only file system"), { code: "EROFS" }),
];
