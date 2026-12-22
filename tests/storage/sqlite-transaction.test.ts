import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { observeHead } from "../../packages/storage/src/git-witness.js";
import {
  assertNoWriteTransaction,
  GitInsideWriteTransactionError,
  runAfterImmediateTransaction,
  runImmediateTransaction,
} from "../../packages/storage/src/sqlite-transaction.js";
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
