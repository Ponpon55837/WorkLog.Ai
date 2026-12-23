import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { observeHead } from "../../packages/storage/src/git-witness.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import {
  assertNoWriteTransaction,
  GitInsideWriteTransactionError,
  runAfterImmediateTransaction,
  runImmediateTransaction,
} from "../../packages/storage/src/sqlite-transaction.js";
import { carryTimeHashesOverRespelling } from "../../packages/storage/src/stored-time-hashes.js";
import { scopeOf } from "../helpers/git-scope.js";

describe("immediate transaction nesting", () => {
  it("runs deferred work after the outer commit and discards it on rollback", () => {
    const db = new DatabaseSync(":memory:");
    const callbacks: string[] = [];
    try {
      runImmediateTransaction(db, () => {
        runImmediateTransaction(db, () => {
          runAfterImmediateTransaction(db, () => {
            db.exec("BEGIN IMMEDIATE");
            db.exec("ROLLBACK");
            callbacks.push("committed");
          });
          expect(callbacks).toEqual([]);
        });
        expect(callbacks).toEqual([]);
      });
      expect(callbacks).toEqual(["committed"]);

      expect(() =>
        runImmediateTransaction(db, () => {
          runAfterImmediateTransaction(db, () => callbacks.push("rolled back"));
          throw new Error("synthetic rollback");
        }),
      ).toThrow("synthetic rollback");
      expect(callbacks).toEqual(["committed"]);
    } finally {
      db.close();
    }
  });

  it("shares one atomic write lock between nested calls", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE synthetic (value TEXT)");
      expect(() =>
        runImmediateTransaction(db, () => {
          db.prepare("INSERT INTO synthetic VALUES (?)").run("outer");
          runImmediateTransaction(db, () => db.prepare("INSERT INTO synthetic VALUES (?)").run("inner"));
          throw new Error("synthetic rollback");
        }),
      ).toThrow("synthetic rollback");
      expect(db.prepare("SELECT COUNT(*) AS count FROM synthetic").get()?.count).toBe(0);
      runImmediateTransaction(db, () =>
        runImmediateTransaction(db, () => db.prepare("INSERT INTO synthetic VALUES (?)").run("committed")),
      );
      expect(db.prepare("SELECT COUNT(*) AS count FROM synthetic").get()?.count).toBe(1);
    } finally {
      db.close();
    }
  });
});

/** `lose` and `loseAgain` make the engine roll the whole transaction back, `refuse` only its own statement. */
function world() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE note (value TEXT);
    CREATE TABLE refused (x);
    CREATE TABLE lost (x);
    CREATE TABLE lost_again (x);
    CREATE TRIGGER refused_insert BEFORE INSERT ON refused BEGIN SELECT RAISE(ABORT, 'refused'); END;
    CREATE TRIGGER lost_insert BEFORE INSERT ON lost BEGIN SELECT RAISE(ROLLBACK, 'lost'); END;
    CREATE TRIGGER lost_again_insert BEFORE INSERT ON lost_again BEGIN SELECT RAISE(ROLLBACK, 'lost again'); END`);
  const write = (value: string) => db.prepare("INSERT INTO note VALUES (?)").run(value);
  const rows = () =>
    db
      .prepare("SELECT value FROM note ORDER BY rowid")
      .all()
      .map((row) => row.value);
  const fail = (table: "refused" | "lost" | "lost_again") => db.exec(`INSERT INTO ${table} VALUES (1)`);
  /** A nested write whose error the caller catches, as a loop over items does. */
  const attempt = (operation: () => void) => {
    try {
      runImmediateTransaction(db, operation);
    } catch {
      // The caller goes on with its next item.
    }
  };
  return { db, write, rows, fail, attempt };
}

describe("a nested write that throws", () => {
  it("leaves nothing of its own, and the rest of the outer write stays", () => {
    const { db, write, rows, fail, attempt } = world();
    try {
      runImmediateTransaction(db, () => {
        write("before");
        attempt(() => {
          write("failed");
          runImmediateTransaction(db, () => write("inside the failed one"));
          fail("refused");
        });
        attempt(() => {
          write("thrown by itself");
          throw new Error("synthetic");
        });
        runImmediateTransaction(db, () => write("next item"));
        write("after");
      });

      expect(rows()).toEqual(["before", "next item", "after"]);
    } finally {
      db.close();
    }
  });

  it("abandons what it registered, once, and runs the rest in order after the commit", () => {
    const { db, fail, attempt } = world();
    const ran: string[] = [];
    const register = (name: string) =>
      runAfterImmediateTransaction(
        db,
        () => ran.push(`committed ${name}`),
        () => ran.push(`abandoned ${name}`),
      );
    try {
      runImmediateTransaction(db, () => {
        register("before");
        attempt(() => {
          register("failed");
          runImmediateTransaction(db, () => register("inner of the failed one"));
          fail("refused");
        });
        expect(ran).toEqual(["abandoned failed", "abandoned inner of the failed one"]);
        runImmediateTransaction(db, () => register("next item"));
        register("after");
      });

      expect(ran).toEqual([
        "abandoned failed",
        "abandoned inner of the failed one",
        "committed before",
        "committed next item",
        "committed after",
      ]);
    } finally {
      db.close();
    }
  });
});

describe("a transaction the engine rolled back", () => {
  it("runs no further nested write, keeps no later write, and throws the first reason", () => {
    const { db, write, rows, fail, attempt } = world();
    let ran = false;
    try {
      expect(() =>
        runImmediateTransaction(db, () => {
          write("before");
          attempt(() => fail("lost"));
          attempt(() => {
            ran = true;
          });
          write("direct");
          db.exec("SAVEPOINT own");
          attempt(() => write("nested in an own savepoint"));
          write("direct in an own savepoint");
          db.exec("RELEASE own");
        }),
      ).toThrow(/^lost$/);

      expect(ran).toBe(false);
      expect(rows()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("keeps no write after it is lost a second time", () => {
    const { db, write, rows, fail, attempt } = world();
    try {
      expect(() =>
        runImmediateTransaction(db, () => {
          attempt(() => {
            attempt(() => fail("lost"));
            fail("lost_again");
          });
          write("x");
        }),
      ).toThrow(/^lost$/);

      expect(rows()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("is not reported as committed when the caller caught the error outside any nested write", () => {
    const { db, fail } = world();
    try {
      expect(() =>
        runImmediateTransaction(db, () => {
          try {
            fail("lost");
          } catch {
            // Caught where the function cannot see it.
          }
        }),
      ).toThrow("The database rolled this transaction back.");
    } finally {
      db.close();
    }
  });

  it("does not leave its reason to the next transaction", () => {
    const { db, write, rows, fail, attempt } = world();
    try {
      expect(() => runImmediateTransaction(db, () => attempt(() => fail("lost")))).toThrow(/^lost$/);
      expect(() => runImmediateTransaction(db, () => runImmediateTransaction(db, () => fail("refused")))).toThrow(
        /^refused$/,
      );
      runImmediateTransaction(db, () => runImmediateTransaction(db, () => write("kept")));

      expect(rows()).toEqual(["kept"]);
    } finally {
      db.close();
    }
  });

  it("is what a nested write met halfway through a RETURNING statement comes to", () => {
    const { db, rows } = world();
    let ran = false;
    try {
      expect(() =>
        runImmediateTransaction(db, () => {
          for (const _row of db.prepare("INSERT INTO note VALUES ('a'), ('b') RETURNING value").iterate()) {
            runImmediateTransaction(db, () => {
              ran = true;
            });
          }
        }),
      ).toThrow(/SQL statements in progress/);

      expect(ran).toBe(false);
      expect(rows()).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("the savepoint of a respelled import", () => {
  it("lets a full disk be the error thrown", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-full-disk-"));
    const file = join(directory, "data.db");
    const store = new WorkIntelligenceStore(file);
    const projectId = store.addProject("Synthetic orchard", directory).id;
    store.close();
    const db = new DatabaseSync(file);
    try {
      const { page_count: pages } = db.prepare("PRAGMA page_count").get() as { page_count: number };
      db.exec(`PRAGMA max_page_count = ${pages}`);
      const value = "x".repeat(4_000_000);
      expect(() =>
        runImmediateTransaction(db, () =>
          carryTimeHashesOverRespelling(db, () => ["synthetic"], [
            { table: "projects", id: projectId, column: "name", value },
          ]),
        ),
      ).toThrow(/database or disk is full/);

      expect(db.prepare("SELECT name FROM projects").get()?.name).toBe("Synthetic orchard");
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("no Git inside a write transaction", () => {
  const refused = () => expect(assertNoWriteTransaction).toThrow(GitInsideWriteTransactionError);

  it("refuses from the outermost BEGIN to the end of the transaction, nested calls included", () => {
    const db = new DatabaseSync(":memory:");
    try {
      assertNoWriteTransaction();
      runImmediateTransaction(db, () => {
        refused();
        runImmediateTransaction(db, refused);
        refused();
        // Deferred work runs once the transaction has committed, where Git may be asked.
        runAfterImmediateTransaction(db, assertNoWriteTransaction);
      });
      assertNoWriteTransaction();
    } finally {
      db.close();
    }
  });

  it("counts a transaction that throws, or never opens, out again", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-write-guard-"));
    const holder = new DatabaseSync(join(directory, "guard.db"));
    const waiter = new DatabaseSync(join(directory, "guard.db"), { timeout: 0 });
    try {
      expect(() =>
        runImmediateTransaction(holder, () => {
          throw new Error("synthetic rollback");
        }),
      ).toThrow("synthetic rollback");
      assertNoWriteTransaction();

      holder.exec("BEGIN IMMEDIATE");
      expect(() => runImmediateTransaction(waiter, () => undefined)).toThrow(/locked|busy/i);
      assertNoWriteTransaction();
      holder.exec("ROLLBACK");
    } finally {
      holder.close();
      waiter.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("throws where a synchronous Git read would be answered as unreadable", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-write-guard-"));
    const db = new DatabaseSync(":memory:");
    try {
      execFileSync("git", ["-C", directory, "init", "-q"], {
        env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
      });
      const scope = scopeOf(directory);
      expect(() => runImmediateTransaction(db, () => observeHead(scope))).toThrow(GitInsideWriteTransactionError);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
