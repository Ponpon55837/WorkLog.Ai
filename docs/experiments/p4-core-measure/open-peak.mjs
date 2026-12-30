/*
 * Where the open (the upgrade itself) of a 1.7 file takes its memory: node open-peak.mjs <built root> <copy of file> [cache KiB]
 * Prints each rise of the process's peak of 2 MiB or more with the SQL call it happened in, then the peak.
 */
import console from "node:console";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { DatabaseSync, StatementSync } from "node:sqlite";

// A cache size replaces the one the store sets: whether the peak follows the page cache.
const [root, database, cacheKib] = process.argv.slice(2);
const sqlOf = new WeakMap();
const peak = () => process.resourceUsage().maxRSS / 1024;
let last = peak();

/** Reports a rise of the peak since the last report: during a call, or in the JavaScript before it. */
function note(when, text) {
  const now = peak();
  if (now - last < 2) return;
  console.log(`${now.toFixed(0)} MiB (+${(now - last).toFixed(0)}) ${when}: ${text}`);
  last = now;
}

function watch(prototype, method, text) {
  const original = prototype[method];
  prototype[method] = function (...args) {
    note(`before ${method}`, text(this, args));
    try {
      return original.apply(this, args);
    } finally {
      note(method, text(this, args));
    }
  };
}

const short = (sql) => sql.replace(/\s+/g, " ").trim().slice(0, 160);
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql, ...args) {
  const used = cacheKib && sql.startsWith("PRAGMA cache_size") ? `PRAGMA cache_size = -${Number(cacheKib)}` : sql;
  const statement = prepare.call(this, used, ...args);
  sqlOf.set(statement, sql);
  return statement;
};
watch(DatabaseSync.prototype, "exec", (_, args) => short(args[0]));
for (const method of ["run", "get", "all", "iterate"])
  watch(StatementSync.prototype, method, (statement) => short(sqlOf.get(statement) ?? ""));

const { WorkIntelligenceStore } = await import(pathToFileURL(join(root, "packages/storage/dist/index.js")).href);
console.log(`loaded ${peak().toFixed(0)} MiB`);
const store = new WorkIntelligenceStore(database, { backup: { directory: `${database}.backups` } });
console.log(`open peak ${peak().toFixed(0)} MiB`);
store.close();
