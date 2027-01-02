import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DataRevisionCache } from "../../packages/storage/src/data-revision-cache.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction, runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Fictional fixtures only. A second store or a raw connection on the same file stands in for another process
// (the REST server and the MCP servers share one SQLite file).
const stores: WorkIntelligenceStore[] = [];
const connections: DatabaseSync[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const connection of connections.splice(0)) connection.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup(): { databasePath: string; first: WorkIntelligenceStore; roots: string[]; projectIds: string[] } {
  const directory = makeTemporaryDirectory("work-intelligence-revision-cache-");
  tempDirs.push(directory);
  const databasePath = join(directory, "shared.sqlite");
  const first = new WorkIntelligenceStore(databasePath);
  stores.push(first);
  const roots = [join(directory, "apiary"), join(directory, "burrow")];
  const projectIds = roots.map((root, index) => {
    const project = first.addProject(`Project ${index}`, root);
    first.updateProject(project.id, { status: "tracked" });
    return project.id;
  });
  return { databasePath, first, roots, projectIds };
}

function openStore(databasePath: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  return store;
}

function openRaw(databasePath: string): DatabaseSync {
  const connection = new DatabaseSync(databasePath);
  connection.exec("PRAGMA busy_timeout = 5000");
  connections.push(connection);
  return connection;
}

function finalizeWithoutVerification(store: WorkIntelligenceStore, root: string, key: string): string {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: "Routine maintenance.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/index.ts"],
    verification: { status: "not_run" },
  });
  if (result.outcome !== "finalized") throw new Error(`Expected ${key} to finalize`);
  return result.session.id;
}

function needsBackfill(store: WorkIntelligenceStore, projectRoot?: string): number | undefined {
  return store.countMetadataBackfillFollowUps(projectRoot ? { projectRoot } : {})?.needsBackfill;
}

describe("data revision cache", () => {
  it("reuses a result until a write by another connection moves the data revision", () => {
    const { databasePath, first, roots } = setup();
    const second = openStore(databasePath);
    finalizeWithoutVerification(first, roots[0]!, "one");
    expect(needsBackfill(first)).toBe(1);

    finalizeWithoutVerification(second, roots[0]!, "two");
    expect(needsBackfill(first)).toBe(2);

    openRaw(databasePath).exec(`UPDATE sessions SET verification_json = '{"status":"passed"}'`);
    expect(needsBackfill(first)).toBe(0);
  });

  it("keeps each project's count to its own scope and re-checks policy on every call", () => {
    const { databasePath, first, roots, projectIds } = setup();
    finalizeWithoutVerification(first, roots[0]!, "a1");
    finalizeWithoutVerification(first, roots[0]!, "a2");
    finalizeWithoutVerification(first, roots[1]!, "b1");
    expect([needsBackfill(first), needsBackfill(first, roots[0]), needsBackfill(first, roots[1])]).toEqual([3, 2, 1]);
    expect([needsBackfill(first), needsBackfill(first, roots[0]), needsBackfill(first, roots[1])]).toEqual([3, 2, 1]);

    openStore(databasePath).updateProject(projectIds[0]!, { status: "paused" });
    expect(needsBackfill(first, roots[0])).toBeUndefined();
    expect(needsBackfill(first)).toBe(1);
  });

  it("never serves a value computed inside a transaction or after its rollback", () => {
    const { databasePath, first, roots } = setup();
    finalizeWithoutVerification(first, roots[0]!, "one");
    expect(needsBackfill(first)).toBe(1);
    const db = (first as unknown as { db: DatabaseSync }).db;

    db.exec("BEGIN IMMEDIATE");
    db.exec(`UPDATE sessions SET verification_json = '{"status":"passed"}'`);
    expect(needsBackfill(first)).toBe(0);
    db.exec("ROLLBACK");
    expect(needsBackfill(first)).toBe(1);

    // A revision seen only inside a rolled-back transaction must not become a cache key: here another connection's
    // one-row commit reaches that same revision number while the Session data is unchanged.
    db.exec("BEGIN IMMEDIATE");
    db.exec(`UPDATE sessions SET verification_json = '{"status":"passed"}'`);
    expect(needsBackfill(first)).toBe(0);
    db.exec("ROLLBACK");
    openRaw(databasePath).exec(`UPDATE projects SET updated_at = '2026-06-01T00:00:00.000Z' WHERE rowid = 1`);
    expect(needsBackfill(first)).toBe(1);
  });

  it("treats a schema change as a new database state even when no revision trigger fired", () => {
    const { databasePath, first, roots } = setup();
    finalizeWithoutVerification(first, roots[0]!, "one");
    expect(needsBackfill(first)).toBe(1);
    const raw = openRaw(databasePath);
    raw.exec("DROP TRIGGER trg_queue_sessions_update");
    raw.exec(`UPDATE sessions SET verification_json = '{"status":"passed"}'`);
    expect(needsBackfill(first)).toBe(0);
  });

  it("recomputes when the database id changes and keys values separately", () => {
    const db = new DatabaseSync(":memory:");
    connections.push(db);
    db.exec(`CREATE TABLE change_revisions (singleton INTEGER PRIMARY KEY, database_id TEXT, data_revision INTEGER);
      INSERT INTO change_revisions VALUES (1, 'first', 4);`);
    const cache = new DataRevisionCache<number>(db);
    let computed = 0;
    const read = (key: string) => cache.get(key, () => ++computed);
    expect([read("a"), read("a"), read("b"), read("b")]).toEqual([1, 1, 2, 2]);
    // A replaced database file gets a new id; its revision may even be the same number.
    db.exec("UPDATE change_revisions SET database_id = 'second'");
    expect([read("a"), read("a")]).toEqual([3, 3]);
    db.exec("DELETE FROM change_revisions");
    expect([read("a"), read("a")]).toEqual([4, 5]);
  });
});

describe("inside a transaction", () => {
  /** The projects' names through a cache of the first connection, and as they are read without it. */
  function names() {
    const { databasePath, first, projectIds } = setup();
    const db = first.databaseHandle;
    const other = openRaw(databasePath);
    const cache = new DataRevisionCache<string>(db);
    let computed = 0;
    const plain = () =>
      (db.prepare("SELECT group_concat(name ORDER BY rowid) AS names FROM projects").get() as { names: string }).names;
    const read = () => cache.get("names", () => ((computed += 1), plain()));
    const rename = (connection: DatabaseSync, name: string, index = 0) =>
      connection.prepare("UPDATE projects SET name = ? WHERE id = ?").run(name, projectIds[index]!);
    const computes = (run: () => unknown) => {
      const before = computed;
      run();
      return computed - before;
    };
    return { db, other, read, plain, rename, computes };
  }

  it("keeps a value from one read snapshot to the next, until another process writes", () => {
    const { db, other, read, rename, computes } = names();
    const inSnapshot = () => runReadTransaction(db, read);
    expect(inSnapshot()).toBe("Project 0,Project 1");
    expect(computes(inSnapshot)).toBe(0);
    expect(computes(read)).toBe(0);
    rename(other, "Meadow");
    expect(inSnapshot()).toBe("Meadow,Project 1");
    expect(computes(inSnapshot)).toBe(0);
  });

  it("answers a snapshot by its own rows while another process writes, and the next one by the new", () => {
    const { db, other, read, plain, rename } = names();
    runReadTransaction(db, () => {
      expect(plain()).toBe("Project 0,Project 1");
      rename(other, "Meadow");
      expect(read()).toBe("Project 0,Project 1");
      expect(read()).toBe("Project 0,Project 1");
    });
    expect(runReadTransaction(db, read)).toBe("Meadow,Project 1");
  });

  it("asks for the revision once in a read snapshot, however many caches and keys", () => {
    const { db } = names();
    const caches = [new DataRevisionCache<number>(db), new DataRevisionCache<number>(db)];
    const asked = (run: () => void) =>
      [...withReadProbe(db, run).totals.bySql]
        .filter(([sql]) => sql.includes("data_revision AS dataRevision"))
        .map(([, { executions }]) => executions);
    const readAll = () => caches.forEach((cache) => ["a", "b"].forEach((key) => cache.get(key, () => 1)));
    // The next snapshot asks anew.
    for (let snapshot = 0; snapshot < 2; snapshot += 1)
      expect(asked(() => runReadTransaction(db, readAll))).toEqual([1]);
    expect(asked(readAll)).toEqual([4]);
  });

  it("neither serves nor keeps a value once the connection wrote in the transaction", () => {
    const { db, read, rename, computes } = names();
    read();
    for (const open of [runReadTransaction, runImmediateTransaction]) {
      open(db, () => {
        if (open === runReadTransaction) expect(computes(read)).toBe(0);
        // A write of no data: the revision stays, and still nothing is served.
        db.exec("CREATE TEMP TABLE IF NOT EXISTS scratch (n); INSERT INTO scratch VALUES (1)");
        expect(computes(read)).toBe(1);
        rename(db, `Orchard ${open.name}`);
        expect(computes(read)).toBe(1);
        expect(read()).toBe(`Orchard ${open.name},Project 1`);
      });
    }
  });

  it.each([true, false])(
    "never gives a revision it rolled back to another process's rows (asked first: %s)",
    (asked) => {
      const { db, other, read, rename } = names();
      const undone = new Error("undone");
      expect(() =>
        runReadTransaction(db, () => {
          if (asked) read();
          rename(db, "Undone");
          expect(read()).toBe("Undone,Project 1");
          throw undone;
        }),
      ).toThrow(undone);
      // The same revision number, for a row of another project.
      rename(other, "Meadow", 1);
      expect(runReadTransaction(db, read)).toBe("Project 0,Meadow");
      expect(read()).toBe("Project 0,Meadow");
    },
  );

  it("is not moved by the record of an Agent's read", () => {
    const { databasePath, first, roots } = setup();
    finalizeWithoutVerification(first, roots[0]!, "one");
    const db = first.databaseHandle;
    const cache = new DataRevisionCache<number>(db);
    let computed = 0;
    const read = () => runReadTransaction(db, () => cache.get("n", () => (computed += 1)));
    read();
    // The read and the one Session it returned.
    const audits = () =>
      db
        .prepare(
          "SELECT (SELECT COUNT(*) FROM agent_read_audit) AS reads, (SELECT COUNT(*) FROM agent_read_audit_records) AS records",
        )
        .get() as { reads: number; records: number };
    for (const store of [first, openStore(databasePath)]) {
      const before = audits();
      store.recordAgentRead({ tool: "work_get_context", result: store.getContext(roots[0]!), responseChars: 1 });
      expect(audits()).toEqual({ reads: before.reads + 1, records: before.records + 1 });
      expect(read()).toBe(1);
    }
  });
});
