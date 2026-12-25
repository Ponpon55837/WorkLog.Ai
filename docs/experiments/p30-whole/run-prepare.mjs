// node run-prepare.mjs: every statement the prototype prepares in four random histories, and those of whole.mjs, prepared
// on an empty database of the start. What fails there names a table, column or index the start does not have.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import process from "node:process";
import { base, wired } from "./copy.mjs";

const seen = new Set();
const { prepare } = DatabaseSync.prototype;
DatabaseSync.prototype.prepare = function (sql, ...rest) {
  seen.add(sql);
  return prepare.call(this, sql, ...rest);
};
const { World } = await import("./history.mjs");
for (const seed of [1, 2, 3, 4]) {
  const world = new World(seed);
  for (let n = 0; n < 60; n += 1) {
    world.step();
    for (const side of [world.a, world.b]) {
      world.advance(side);
      world.compare(side, {});
    }
  }
  world.close();
}
for (const part of Object.values(await wired("p30-whole.js"))) {
  const sql = typeof part === "function" && part.length === 0 ? part() : part;
  if (typeof sql === "string" && /^\s*(SELECT|WITH)\b/.test(sql)) seen.add(sql);
}
const { WorkIntelligenceStore } = await base();
const store = new WorkIntelligenceStore(join(mkdtempSync(join(tmpdir(), "p30-prepare-")), "work.db"));
const failed = {};
for (const sql of seen) {
  try {
    prepare.call(store.db, sql);
  } catch (error) {
    (failed[error.message] ??= []).push(sql.replace(/\s+/g, " ").trim().slice(0, 110));
  }
}
console.log(`${seen.size} statements`);
for (const [message, all] of Object.entries(failed)) console.log(`${String(all.length).padStart(4)} ${message} | ${all[0]}`);
process.exit(0);
