// A reader that looks in the middle of a write. As `node --import watch.mjs …` with WI_WATCH_LOG set, every connection
// of the product gets the SQL function `wi_look()`: it reads the whole file through a connection of its own, while the
// connection that called it is still inside its transaction, and appends what it saw to the log. Nothing is timed: the
// triggers of `installLooks` call it at every row of every write, and the write waits for it.
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

export const FAULT = "wi_fault";
/** Not records: the search index and its shadow tables, and the counter of injected faults. */
const isRecord = (name) => !/^(sqlite_|search_fts)/.test(name) && name !== FAULT;
export const recordTables = (db) =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map(({ name }) => name)
    .filter(isRecord);

/** One hash of every row a new read transaction sees. Two are equal exactly when the file's records are. */
export function digester(file) {
  const db = new DatabaseSync(file, { timeout: 5_000, readOnly: true });
  const reads = recordTables(db).map((table) => db.prepare(`SELECT * FROM "${table}"`));
  return {
    digest() {
      const hash = createHash("sha256");
      db.exec("BEGIN");
      for (const read of reads) hash.update(JSON.stringify(read.all()));
      db.exec("COMMIT");
      return hash.digest("hex");
    },
    close: () => db.close(),
  };
}

/** Calls `wi_look()` after every row that is written. */
export function installLooks(file) {
  const db = new DatabaseSync(file, { timeout: 5_000 });
  for (const table of recordTables(db))
    for (const operation of ["INSERT", "UPDATE", "DELETE"])
      db.exec(`CREATE TRIGGER "wi_look_${table}_${operation}" AFTER ${operation} ON "${table}" BEGIN
        SELECT wi_look();
      END`);
  db.close();
}

const log = process.env.WI_WATCH_LOG;
if (log) {
  const known = new WeakSet();
  let reader;
  let own = false;
  const look = () => {
    own = true;
    reader ??= digester(process.env.WORK_INTELLIGENCE_DB);
    appendFileSync(log, `${reader.digest()}\n`);
    own = false;
    return 0;
  };
  for (const method of ["exec", "prepare"]) {
    const original = DatabaseSync.prototype[method];
    DatabaseSync.prototype[method] = function (...given) {
      if (!own && !known.has(this)) {
        known.add(this);
        this.function("wi_look", look);
      }
      return original.apply(this, given);
    };
  }
}
