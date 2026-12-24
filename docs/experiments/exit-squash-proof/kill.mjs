// node kill.mjs <variant> <database> <part of the statements, 0 to 1, or "commit"> : upgrades the file and kills itself
// with SIGKILL before that statement of the write transaction (or right after its COMMIT). A small cache makes SQLite
// write uncommitted pages out early, so the kill leaves them in the WAL or a journal to roll back. With "count" it runs
// to the end and prints how many statements there were.
import console from "node:console";
import process from "node:process";
import { upgrade } from "./upgrade.mjs";

const [variant, path, at, total] = process.argv.slice(2);
const last = at === "count" || at === "commit" ? Infinity : Math.ceil(Number(at) * Number(total));
let count = 0;
await upgrade(variant, path, {
  prepare(db) {
    db.exec("PRAGMA cache_size = 8; PRAGMA cache_spill = 1");
    let inside = false;
    for (const name of ["exec", "prepare"]) {
      const original = db[name].bind(db);
      db[name] = (sql) => {
        if (/^\s*BEGIN IMMEDIATE/.test(sql)) inside = true;
        if (inside && (count += 1) >= last) process.kill(process.pid, "SIGKILL");
        const result = original(sql);
        if (inside && /^\s*COMMIT/.test(sql)) {
          if (at === "commit") process.kill(process.pid, "SIGKILL");
          inside = false;
        }
        return result;
      };
    }
    return () => ({});
  },
});
if (at === "count") console.log(count);
