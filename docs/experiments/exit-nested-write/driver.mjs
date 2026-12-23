// Runs a tree through a `sqlite-transaction` module on a real node:sqlite connection and says what a caller saw.
import { DatabaseSync } from "node:sqlite";
import { DEFERRED } from "./model.mjs";

const SCHEMA = `
  CREATE TABLE kept (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE parent (id INTEGER PRIMARY KEY);
  CREATE TABLE child (id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
  CREATE TABLE aborts (x);
  CREATE TRIGGER aborts_insert AFTER INSERT ON aborts BEGIN SELECT RAISE(ABORT, 'refused'); END;
  CREATE TABLE rolls_back (x);
  CREATE TRIGGER rolls_back_insert AFTER INSERT ON rolls_back BEGIN SELECT RAISE(ROLLBACK, 'refused'); END;
  CREATE TABLE one (x UNIQUE);
  INSERT INTO one VALUES (1);
  CREATE TABLE big (data BLOB NOT NULL CHECK (length(data) > 0));
  INSERT INTO kept VALUES ('k0', 'before');`;

export function openWorld(file = ":memory:") {
  const db = new DatabaseSync(file);
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF");
  db.exec(SCHEMA);
  return db;
}

/** A disk with no page left: the file may not grow while `sql` runs. */
function whenFull(db, sql) {
  const { page_count: pages } = db.prepare("PRAGMA page_count").get();
  db.exec(`PRAGMA max_page_count = ${pages}`);
  try {
    db.exec(sql);
  } finally {
    db.exec("PRAGMA max_page_count = 1073741823");
  }
}

export const FAILURES = {
  throw: () => {
    throw new Error("the body's own error");
  },
  abort: (db) => db.exec("INSERT INTO aborts VALUES (1)"),
  rollback: (db) => db.exec("INSERT INTO rolls_back VALUES (1)"),
  "or-rollback": (db) => db.exec("INSERT OR ROLLBACK INTO one VALUES (1)"),
  "full-one": (db) => whenFull(db, "INSERT INTO big VALUES (zeroblob(400000))"),
  "full-many": (db) => whenFull(db, "INSERT INTO big SELECT zeroblob(400000) FROM (SELECT 1 UNION ALL SELECT 2)"),
};

export function rowsOf(db) {
  const rows = Object.fromEntries(
    db
      .prepare("SELECT key, value FROM kept")
      .all()
      .map((row) => [row.key, row.value]),
  );
  if (db.prepare("SELECT 1 FROM child").get()) rows[DEFERRED] = "yes";
  if (db.prepare("SELECT 1 FROM big").get()) rows.big = "yes";
  return rows;
}

export function execute({ runImmediateTransaction, runAfterImmediateTransaction }, tree, file) {
  const db = openWorld(file);
  const names = new Map();
  const nameOf = (error) =>
    names.get(error) ??
    (/no such savepoint/.test(error.message)
      ? "own savepoint gone"
      : /FOREIGN KEY/.test(error.message)
        ? "commit"
        : error.message);
  const trace = [];
  const registered = [];
  const write = db.prepare("INSERT INTO kept VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");

  const attempt = (step, work) => {
    try {
      work();
    } catch (error) {
      trace.push(`${step.op}@${step.id} threw ${nameOf(error)}`);
      if (!step.caught) throw error;
      return;
    }
    trace.push(`${step.op}@${step.id} returned`);
  };
  const inSavepoint = (step) => {
    db.exec(`SAVEPOINT own_${step.id}`);
    try {
      run(step.steps);
      db.exec(`RELEASE own_${step.id}`);
    } catch (error) {
      try {
        if (db.isTransaction) db.exec(`ROLLBACK TO own_${step.id}; RELEASE own_${step.id}`);
      } catch {
        // The savepoint went with its transaction; the first error stands.
      }
      throw error;
    }
  };
  const run = (steps) => {
    for (const step of steps) {
      if (step.op === "write") write.run(step.key, `v${step.id}`);
      else if (step.op === "defer") db.exec("INSERT INTO child VALUES (404)");
      else if (step.op === "act") {
        registered.push(step.id);
        runAfterImmediateTransaction(
          db,
          () => trace.push(`committed ${step.id}`),
          () => {
            trace.push(`abandoned ${step.id}`);
            if (step.throws) throw new Error("an abandoned action failed");
          },
        );
      } else if (step.op === "fail") {
        try {
          FAILURES[step.kind](db);
        } catch (error) {
          names.set(error, `${step.kind}@${step.id}`);
          if (!step.caught) throw error;
        }
      } else if (step.op === "nest") attempt(step, () => runImmediateTransaction(db, () => run(step.steps)));
      else attempt(step, () => inSavepoint(step));
    }
  };

  try {
    let error = null;
    try {
      runImmediateTransaction(db, () => run(tree));
    } catch (thrown) {
      error = nameOf(thrown);
    }
    const open = db.isTransaction;
    if (open) db.exec("ROLLBACK");
    return { rows: rowsOf(db), error, trace, registered, next: !open && nextCall(db) };
  } finally {
    db.close();
  }

  /** One plain call with a nested write in it: it returns, and both rows are there. */
  function nextCall() {
    try {
      runImmediateTransaction(db, () => {
        write.run("next", "outer");
        runImmediateTransaction(db, () => write.run("nested", "inner"));
      });
      const rows = rowsOf(db);
      return !db.isTransaction && rows.next === "outer" && rows.nested === "inner";
    } catch {
      return false;
    } finally {
      if (db.isTransaction) db.exec("ROLLBACK");
      db.exec("DELETE FROM kept WHERE key IN ('next', 'nested')");
    }
  }
}
