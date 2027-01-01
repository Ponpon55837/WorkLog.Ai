import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE_ANCHORS } from "../../packages/storage/src/query/page-anchors.js";
import {
  classifyPlan,
  type PlanStep,
  ReadProbeUncountedError,
  vmStepsAvailable,
  withProcessReadProbe,
  withReadProbe,
} from "../../packages/storage/src/query/read-probe.js";
import { budgetViolation } from "../../packages/storage/src/query/read-budget.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function setup() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, score REAL, payload BLOB, note TEXT)");
  const insert = db.prepare("INSERT INTO t (id, name, score, payload, note) VALUES (?, ?, ?, ?, ?)");
  insert.run(1, "abc", 1.5, new Uint8Array(10), null);
  insert.run(2, "日本", 2.5, new Uint8Array(3), "x");
  return db;
}

describe("read probe", () => {
  it("counts rows and executions for all, get and iterate", () => {
    const db = setup();
    const { totals } = withReadProbe(db, () => {
      db.prepare("SELECT id FROM t").all();
      db.prepare("SELECT id FROM t WHERE id = ?").get(1);
      db.prepare("SELECT id FROM t WHERE id = ?").get(99);
      return [...db.prepare("SELECT id FROM t").iterate()];
    });
    expect(totals.statements).toBe(4);
    expect(totals.executions).toBe(4);
    expect(totals.rows).toBe(2 + 1 + 0 + 2);
    expect(totals.bySql.get("SELECT id FROM t")).toMatchObject({ executions: 2, rows: 4 });
  });

  it("counts iterate rows as they are pulled", () => {
    const db = setup();
    const { totals } = withReadProbe(db, () => {
      for (const row of db.prepare("SELECT id FROM t").iterate()) {
        void row;
        break;
      }
    });
    expect(totals.rows).toBe(1);
  });

  it("measures bytes per value type", () => {
    const db = setup();
    const { totals } = withReadProbe(db, () =>
      db.prepare("SELECT name, score, payload, note FROM t WHERE id = 1").get(),
    );
    expect(totals.bytes).toBe(3 + 8 + 10 + 0);
    const second = withReadProbe(db, () => db.prepare("SELECT name, id, payload, note FROM t WHERE id = 2").get());
    expect(second.totals.bytes).toBe(6 + 8 + 3 + 1);
  });

  it("returns the value and leaves the real prepare in place after a throw", () => {
    const db = setup();
    const original = db.prepare;
    expect(() =>
      withReadProbe(db, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(db.prepare).toBe(original);
    expect(Object.prototype.hasOwnProperty.call(db, "prepare")).toBe(false);
    expect(withReadProbe(db, () => 7).value).toBe(7);
  });

  it("refuses nested probes", () => {
    const db = setup();
    expect(() => withReadProbe(db, () => withReadProbe(db, () => 1))).toThrow(/nested/);
    expect(withReadProbe(db, () => 1).value).toBe(1);
  });

  it("does not count a statement used after the probe ended", () => {
    const db = setup();
    const { value: statement, totals } = withReadProbe(db, () => db.prepare("SELECT id FROM t"));
    statement.all();
    expect(totals.rows).toBe(0);
    expect(totals.executions).toBe(0);
  });

  it("counts the rows a page read sorted before its LIMIT, and not a read the index orders", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("CREATE TABLE k (id INTEGER PRIMARY KEY, project TEXT, status TEXT, at TEXT)");
    db.exec("CREATE INDEX k_project_at ON k (project, at DESC, id DESC)");
    const insert = db.prepare("INSERT INTO k (project, status, at) VALUES (?, ?, ?)");
    for (let index = 0; index < 50; index += 1) insert.run("a", index % 2 ? "active" : "archived", `t${100 + index}`);
    const sorted = "SELECT id FROM k WHERE project = ? AND status = ? ORDER BY substr(at, 2) DESC LIMIT ?";
    const ordered = "SELECT id FROM k WHERE project = ? ORDER BY at DESC, id DESC LIMIT ? OFFSET ?";
    // Only rows that tie on the index-ordered time are sorted, and the read still stops at the LIMIT.
    const tieSorted = "SELECT id FROM k WHERE project = ? ORDER BY at DESC, id ASC LIMIT 5";
    // The window total makes SQLite read every match too; the plan says so with the same full sort.
    const windowed = "SELECT id, COUNT(*) OVER () AS total FROM k WHERE project = ?1 ORDER BY at DESC, id DESC LIMIT 5";
    const { totals } = withReadProbe(db, () => {
      db.prepare(sorted).all("a", "active", 5);
      db.prepare(ordered).all("a", 5, 10);
      db.prepare(tieSorted).all("a");
      db.prepare(windowed).all("a");
    });
    expect(totals.bySql.get(sorted)).toMatchObject({ rows: 25, sortedRows: 20 });
    expect(totals.bySql.get(ordered)).toMatchObject({ rows: 5, sortedRows: 0 });
    expect(totals.bySql.get(tieSorted)).toMatchObject({ rows: 5, sortedRows: 0 });
    expect(totals.bySql.get(windowed)).toMatchObject({ rows: 50, sortedRows: 45 });
    expect(totals.sortedRows).toBe(65);
    expect(totals.rows).toBe(25 + 5 + 5 + 50);
  });

  it("does not take a sort inside a correlated subquery for a sort of the page's matches", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("CREATE TABLE k (id INTEGER PRIMARY KEY, project TEXT, item TEXT, at TEXT)");
    db.exec("CREATE INDEX k_project_at ON k (project, at DESC, id DESC)");
    db.exec("CREATE INDEX k_item ON k (item)");
    const insert = db.prepare("INSERT INTO k (project, item, at) VALUES (?, ?, ?)");
    for (let index = 0; index < 50; index += 1) insert.run("a", `i${index % 5}`, `t${100 + index}`);
    // Each row's newest sibling is sorted per row (no index orders `at` within an item); the page itself is read in
    // index order and stops at its LIMIT.
    const latestPerItem = `SELECT o.id FROM k o WHERE o.project = ?
      AND o.id = (SELECT e.id FROM k e WHERE e.item = o.item ORDER BY e.at DESC LIMIT 1)
      ORDER BY o.at DESC, o.id DESC LIMIT 3`;
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${latestPerItem}`).all() as Array<{ detail: string }>).map(
      (step) => step.detail,
    );
    expect(plan).toContain("CORRELATED SCALAR SUBQUERY 1");
    expect(plan).toContain("USE TEMP B-TREE FOR ORDER BY");
    const { totals } = withReadProbe(db, () => db.prepare(latestPerItem).all("a"));
    expect(totals.bySql.get(latestPerItem.replace(/\s+/g, " "))).toMatchObject({ rows: 3, sortedRows: 0 });
  });

  it("counts the rows an exact COUNT(*) aggregated, so a total grows with what it counts", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("CREATE TABLE k (id INTEGER PRIMARY KEY, project TEXT, client TEXT)");
    db.exec("CREATE INDEX k_project ON k (project)");
    const insert = db.prepare("INSERT INTO k (project, client) VALUES (?, ?)");
    const total = "SELECT COUNT(*) AS total FROM k WHERE project = ?";
    const measureTotal = () => withReadProbe(db, () => db.prepare(total).get("a")).totals;
    for (let index = 0; index < 10; index += 1) insert.run("a", "x");
    const small = measureTotal();
    for (let index = 0; index < 990; index += 1) insert.run("a", index % 2 ? "x" : "y");
    for (let index = 0; index < 30; index += 1) insert.run("b", "z");
    const large = measureTotal();
    // One row comes back at both sizes; the rows it counted are the work, kept apart from the rows it returned.
    expect(small).toMatchObject({ rows: 1, aggregatedRows: 10 });
    expect(large).toMatchObject({ rows: 1, aggregatedRows: 1_000 });
    expect(large.bySql.get(total)).toMatchObject({ executions: 1, rows: 1, aggregatedRows: 1_000 });

    const grouped = "SELECT project, COUNT(*) FROM k GROUP BY project ORDER BY project";
    const commented = `SELECT /* (a, b */ count( * ) "n", 'x)(' AS t FROM k -- COUNT(*) AS c, (
      WHERE project = 'b'`;
    const withCte =
      "WITH p AS (SELECT DISTINCT project FROM k) SELECT COUNT(*) FROM k WHERE project IN (SELECT project FROM p)";
    const grouping = withReadProbe(db, () => {
      db.prepare(grouped).all();
      db.prepare(commented).get();
      db.prepare(withCte).get();
      const arrays = db.prepare(total);
      arrays.setReturnArrays(true);
      return arrays.get("b");
    });
    expect(grouping.value).toEqual([30]);
    expect(grouping.totals.bySql.get(grouped)).toMatchObject({ rows: 2, aggregatedRows: 1_030 });
    expect(grouping.totals.bySql.get(commented.replace(/\s+/g, " ").trim())).toMatchObject({ aggregatedRows: 30 });
    expect(grouping.totals.bySql.get(withCte)).toMatchObject({ aggregatedRows: 1_030 });
    expect(grouping.totals.bySql.get(total)).toMatchObject({ rows: 1, aggregatedRows: 30 });
    expect(grouping.totals.aggregatedRows).toBe(1_030 + 30 + 1_030 + 30);
  });

  it("reads COUNT(1) and quoted aliases as the count, and a count whose name another column shares by position", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("CREATE TABLE k (id INTEGER PRIMARY KEY, project TEXT)");
    const insert = db.prepare("INSERT INTO k (project) VALUES (?)");
    for (let index = 0; index < 100; index += 1) insert.run(index % 10 ? "a" : "b");
    const reads = [
      "SELECT COUNT(1) FROM k",
      'SELECT COUNT(*) AS "row count" FROM k',
      "SELECT COUNT(*) AS `a(b` FROM k",
      "SELECT COUNT(*) 'it''s' FROM k",
      // An object row keeps one value per name, here the project: the count must not be read from it.
      "SELECT COUNT(*) AS project, project FROM k GROUP BY project",
    ];
    const { totals, value } = withReadProbe(db, () => reads.map((sql) => db.prepare(sql).all()));
    expect(value.at(-1)).toEqual([{ project: "a" }, { project: "b" }]);
    for (const sql of reads) expect(totals.bySql.get(sql), sql).toMatchObject({ aggregatedRows: 100 });
    expect(totals.rows).toBe(4 + 2);
    expect(totals.aggregatedRows).toBe(5 * 100);
  });

  it("does not take a count that is not the outer query's exact COUNT(*) for the rows it read", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("CREATE TABLE k (id INTEGER PRIMARY KEY, project TEXT, client TEXT)");
    const insert = db.prepare("INSERT INTO k (project, client) VALUES (?, ?)");
    for (let index = 0; index < 40; index += 1) insert.run(index % 4 ? "a" : "b", `c${index % 3}`);
    const reads = [
      "SELECT COUNT(DISTINCT client) AS n FROM k",
      "SELECT COUNT(client) AS n FROM k",
      "SELECT (SELECT COUNT(*) FROM k) AS n",
      "SELECT project, (SELECT COUNT(*) FROM k i WHERE i.project = o.project) AS n FROM k o WHERE o.id = 1",
      "SELECT COUNT(*) AS n FROM k WHERE project = 'a' UNION ALL SELECT COUNT(*) FROM k WHERE project = 'b'",
      "SELECT 'COUNT(*)' AS label FROM k WHERE id = 1",
    ];
    const { totals } = withReadProbe(db, () => {
      for (const sql of reads) db.prepare(sql).all();
    });
    expect(totals.aggregatedRows).toBe(0);
    expect(totals.rows).toBe(1 + 1 + 1 + 1 + 2 + 1);
  });

  it("never runs a write again to read a count, and takes none from its SELECT or RETURNING", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("CREATE TABLE k (id INTEGER PRIMARY KEY, project TEXT)");
    db.exec("CREATE TABLE log (id INTEGER PRIMARY KEY, a INTEGER)");
    const insert = db.prepare("INSERT INTO k (project) VALUES (?)");
    for (let index = 0; index < 100; index += 1) insert.run("a");
    const writes = [
      // The names collide, which made the probe read the count by running the statement again in array mode.
      "INSERT INTO log (a) SELECT COUNT(*) AS a FROM k RETURNING a, a",
      "WITH c AS (SELECT 1) INSERT INTO log (a) SELECT COUNT(*) FROM k RETURNING id",
    ];
    const { totals } = withReadProbe(db, () => {
      for (const sql of writes) db.prepare(sql).all();
    });
    expect(db.prepare("SELECT COUNT(*) AS n FROM log").get()).toEqual({ n: 2 });
    expect(totals.aggregatedRows).toBe(0);
  });

  it("refuses to read a count it cannot place because a * expands the select list", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("CREATE TABLE k (id INTEGER PRIMARY KEY, grp INTEGER, label TEXT)");
    const insert = db.prepare("INSERT INTO k (grp, label) VALUES (?, ?)");
    for (let index = 0; index < 1_000; index += 1) insert.run(index % 10, "x");
    // The count's place in the text is 1; in the row it is 3, and place 1 holds grp, an integer the probe would sum.
    for (const sql of ["SELECT *, COUNT(*) AS n FROM k GROUP BY grp", "SELECT k.*, COUNT(*) AS n FROM k GROUP BY grp"])
      expect(() => withReadProbe(db, () => db.prepare(sql).all()), sql).toThrow(/cannot place the COUNT\(\*\)/);
  });

  it("lists the plan steps no index bounds, even when a read returns few rows", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("CREATE TABLE k (id INTEGER PRIMARY KEY, project TEXT, client TEXT, at TEXT)");
    db.exec("CREATE INDEX k_project_at ON k (project, at DESC, id DESC)");
    const insert = db.prepare("INSERT INTO k (project, client, at) VALUES (?, ?, ?)");
    for (let index = 0; index < 50; index += 1) insert.run("a", index % 2 ? "x" : "y", `t${100 + index}`);
    const distinct = "SELECT DISTINCT client FROM k ORDER BY client";
    const grouped = "SELECT client, COUNT(*) AS n FROM k GROUP BY client";
    const sought = "SELECT id FROM k WHERE project = ? ORDER BY at DESC, id DESC LIMIT 5";
    const tieSorted = "SELECT id FROM k WHERE project = ? ORDER BY at DESC, id ASC LIMIT 5";
    const listed = "SELECT value FROM json_each(?)";
    const { totals } = withReadProbe(db, () => {
      db.prepare(distinct).all();
      db.prepare(grouped).all();
      db.prepare(sought).all("a");
      db.prepare(tieSorted).all("a");
      db.prepare(listed).all("[1,2]");
      db.prepare("UPDATE k SET client = client WHERE id = 1").run();
    });
    expect(totals.unbounded).toEqual([
      { sql: distinct, steps: ["SCAN k", "USE TEMP B-TREE FOR DISTINCT"] },
      { sql: grouped, steps: ["SCAN k", "USE TEMP B-TREE FOR GROUP BY"] },
    ]);
    expect(totals.bySql.get(sought)?.unboundedSteps).toEqual([]);
  });

  it("fails on a statement prepared before the probe started, which it cannot count", () => {
    const db = setup();
    const early = db.prepare("SELECT id FROM t");
    expect(() => withReadProbe(db, () => early.all())).toThrow(ReadProbeUncountedError);
    expect(() => withReadProbe(db, () => early.get())).toThrow(/prepared outside the probe: SELECT id FROM t/);
    expect(early.all()).toHaveLength(2);
  });

  it("counts the rows written, those FTS5 writes to its shadow tables through its own statements included", () => {
    const db = setup();
    db.exec("CREATE VIRTUAL TABLE f USING fts5(body, content='', contentless_delete=1)");
    const plain = withReadProbe(db, () => db.prepare("UPDATE t SET note = 'z'").run()).totals;
    expect([plain.executions, plain.changes]).toEqual([1, 2]);
    const fts = withReadProbe(db, () => {
      const insert = db.prepare("INSERT INTO f (rowid, body) VALUES (?, ?)");
      for (let row = 1; row <= 20; row += 1) insert.all(row, `word${row} hive comb`);
    }).totals;
    expect(fts.executions).toBe(20);
    // The 20 rows the statements inserted, plus the rows FTS5 wrote to f_data, f_idx and f_docsize itself.
    expect(fts.changes).toBeGreaterThan(20);
  });

  it("counts the rows a connection wrote before it closed inside the process probe", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY)");
    const { totals } = await withProcessReadProbe(() => {
      db.prepare("INSERT INTO t (id) VALUES (1), (2), (3)").run();
      db.close();
    });
    expect(totals.changes).toBe(3);
  });

  it("fails on exec work it cannot count and lets transaction control pass", () => {
    const db = setup();
    const caught = (() => {
      try {
        withReadProbe(db, () => db.exec("DELETE FROM t WHERE id = 1"));
      } catch (error) {
        return error;
      }
    })();
    expect(caught).toBeInstanceOf(ReadProbeUncountedError);
    expect((caught as ReadProbeUncountedError).uncounted).toEqual(["exec: DELETE FROM t WHERE id = 1"]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM t").get()).toEqual({ n: 1 });
    const { totals } = withReadProbe(db, () => {
      db.exec("BEGIN IMMEDIATE");
      db.exec("SAVEPOINT inner_step");
      db.prepare("DELETE FROM t WHERE id = 2").run();
      db.exec("RELEASE inner_step");
      db.exec("ROLLBACK");
    });
    expect([totals.executions, totals.uncounted]).toEqual([1, []]);
    expect(() => withReadProbe(db, () => db.exec("BEGIN; DELETE FROM t; COMMIT"))).toThrow(ReadProbeUncountedError);
    expect(Object.prototype.hasOwnProperty.call(db, "exec")).toBe(false);
  });
});

describe("read probe VM steps", () => {
  function candidates(excluded: number) {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("CREATE TABLE c (id INTEGER PRIMARY KEY, session TEXT, state TEXT)");
    const insert = db.prepare("INSERT INTO c (session, state) VALUES (?, ?)");
    for (let index = 0; index < 5; index += 1) insert.run("s", "open");
    for (let index = 0; index < excluded; index += 1) insert.run("s", "paused");
    return db;
  }

  it.runIf(vmStepsAvailable())("sees rows a read examined and dropped, which rows and bytes cannot", () => {
    const read = "SELECT id FROM c WHERE session = ? AND state = 'open' LIMIT 10";
    const measure = (excluded: number) => {
      const db = candidates(excluded);
      return withReadProbe(db, () => db.prepare(read).all("s")).totals;
    };
    const few = measure(10);
    const many = measure(3000);
    expect([few.rows, few.bytes]).toEqual([many.rows, many.bytes]);
    expect(few.vmSteps).toBeGreaterThan(0);
    expect(many.vmSteps!).toBeGreaterThan(10 * few.vmSteps!);
    expect(many.bySql.get(read)?.vmSteps).toBe(many.vmSteps);
  });

  it.runIf(vmStepsAvailable())("counts each execution once and charges a trigger to the write that fired it", () => {
    const db = setup();
    db.exec("CREATE TABLE audit (at TEXT)");
    const write = "UPDATE t SET note = ? WHERE id = 1";
    const plain = withReadProbe(db, () => {
      const statement = db.prepare(write);
      statement.run("a");
      statement.run("b");
    }).totals;
    db.exec(
      "CREATE TRIGGER t_audit AFTER UPDATE ON t BEGIN INSERT INTO audit VALUES (new.note); INSERT INTO audit VALUES (new.note); END",
    );
    const triggered = withReadProbe(db, () => {
      const statement = db.prepare(write);
      statement.run("a");
      statement.run("b");
    }).totals;
    expect(plain.executions).toBe(triggered.executions);
    expect(triggered.vmSteps!).toBeGreaterThan(plain.vmSteps!);
    // Statement counters add up across executions unless reset: two runs measure twice one run, not three times.
    const once = withReadProbe(db, () => db.prepare(write).run("c")).totals;
    expect(triggered.vmSteps).toBe(2 * once.vmSteps!);
  });

  it.runIf(vmStepsAvailable())("counts the steps of the rows an iterate pulled", () => {
    const db = candidates(0);
    const read = "SELECT id FROM c";
    const all = withReadProbe(db, () => db.prepare(read).all()).totals;
    const first = withReadProbe(db, () => {
      for (const row of db.prepare(read).iterate()) {
        void row;
        break;
      }
    }).totals;
    expect(first.vmSteps!).toBeGreaterThan(0);
    expect(first.vmSteps!).toBeLessThan(all.vmSteps!);
  });

  it.skipIf(vmStepsAvailable())("reports VM steps as unavailable, never as 0, where Node has no stat", () => {
    const db = setup();
    const { totals } = withReadProbe(db, () => db.prepare("SELECT id FROM t").all());
    expect(totals.vmSteps).toBeUndefined();
    expect(totals.bySql.get("SELECT id FROM t")?.vmSteps).toBeUndefined();
  });

  it.skipIf(vmStepsAvailable())("fails instead of skipping when WI_REQUIRE_VM_STEPS=1 and Node has no stat", () => {
    vi.stubEnv("WI_REQUIRE_VM_STEPS", "1");
    try {
      const db = setup();
      expect(() => withReadProbe(db, () => 1)).toThrow(/WI_REQUIRE_VM_STEPS=1/);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(withReadProbe(setup(), () => 2).value).toBe(2);
  });

  it("probes every connection of the process and awaits the run", async () => {
    const left = setup();
    const right = setup();
    const { value, totals } = await withProcessReadProbe(async () => {
      left.prepare("SELECT id FROM t").all();
      await Promise.resolve();
      return right.prepare("SELECT id FROM t WHERE id = ?").get(2);
    });
    expect(value).toEqual({ id: 2 });
    expect([totals.executions, totals.rows]).toEqual([2, 3]);
    expect(totals.vmSteps === undefined).toBe(!vmStepsAvailable());
    const after = withReadProbe(left, () => left.prepare("SELECT id FROM t").all()).totals;
    expect(after.executions).toBe(1);
    const nested = withReadProbe(left, () => withProcessReadProbe(() => 1)).value;
    await expect(nested).rejects.toThrow(/nested/);
  });

  it("fails on another connection's exec or early statement under the process probe", async () => {
    const left = setup();
    const right = setup();
    const early = right.prepare("SELECT id FROM t");
    await expect(withProcessReadProbe(() => left.exec("UPDATE t SET note = 'y'"))).rejects.toThrow(
      /exec: UPDATE t SET note = 'y'/,
    );
    await expect(withProcessReadProbe(() => early.all())).rejects.toThrow(/prepared outside the probe/);
    const { totals } = await withProcessReadProbe(() => {
      left.exec("BEGIN");
      left.prepare("UPDATE t SET note = 'z'").run();
      left.exec("COMMIT");
    });
    expect([totals.executions, totals.uncounted]).toEqual([1, []]);
    expect(early.all()).toHaveLength(2);
  });
});

describe("budget violation", () => {
  it("reports rows and bytes beyond the page-linear allowance only", () => {
    const allowed = budgetViolation("sessions.list", 10, { rows: 0, bytes: 0 });
    expect(allowed).toBeUndefined();
    const over = budgetViolation("sessions.list", 10, { rows: 1_000_000, bytes: 1_000_000_000 });
    expect(over?.rows?.used).toBe(1_000_000);
    expect(over?.bytes?.used).toBe(1_000_000_000);
  });
});

describe("classifyPlan: scans of a table the read wrote", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TEMP TABLE page_anchors (pos INTEGER PRIMARY KEY, id TEXT NOT NULL, after INTEGER NOT NULL) STRICT;
    CREATE TABLE agent_read_audit (id TEXT PRIMARY KEY, note TEXT);`);
  const unbounded = (sql: string) =>
    classifyPlan(sql, db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as unknown as PlanStep[]).unbounded;

  it("counts a scan of the anchor list as bounded, under any alias or none", () => {
    expect(unbounded(`SELECT a.pos FROM ${PAGE_ANCHORS} a ORDER BY a.pos`)).toEqual([]);
    expect(unbounded(`SELECT x.pos FROM ${PAGE_ANCHORS} AS x ORDER BY x.pos`)).toEqual([]);
    expect(unbounded(`SELECT pos FROM ${PAGE_ANCHORS} ORDER BY pos`)).toEqual([]);
  });

  it("counts a scan of another table as unbounded, whatever it is called", () => {
    // No anchor list in the statement: a scan named `a` is a table scan (a rule keyed on the name `a` passes it).
    expect(unbounded("SELECT a.id FROM agent_read_audit a WHERE a.note LIKE '%x%'")).toEqual(["SCAN a"]);
    // The anchor list read as `a`, and a subquery scanning every audit row under the same alias: the plan shows
    // `SCAN a` twice and cannot say which is which, so the name counts as unbounded.
    const shadowed = `SELECT a.pos, (SELECT COUNT(*) FROM agent_read_audit a WHERE a.note LIKE '%x%') AS n
      FROM ${PAGE_ANCHORS} a ORDER BY a.pos`;
    expect(unbounded(shadowed).length).toBeGreaterThan(0);
    // With a different alias the audit scan alone is listed.
    expect(unbounded(shadowed.replace("agent_read_audit a WHERE a.note", "agent_read_audit r WHERE r.note"))).toEqual([
      "SCAN r",
    ]);
  });
});

// #680: the work done while a write transaction is open, apart from the totals.
describe("read probe write-lock partition", () => {
  const READ = "SELECT id FROM t";
  const read = (db: DatabaseSync) => db.prepare(READ).all();
  const lockOf = (db: DatabaseSync, run: () => void) => withReadProbe(db, run).totals;

  it("counts only what runs between BEGIN IMMEDIATE or EXCLUSIVE and COMMIT, END or ROLLBACK", () => {
    const db = setup();
    const totals = lockOf(db, () => {
      read(db);
      db.exec("BEGIN IMMEDIATE");
      read(db);
      db.exec("COMMIT");
      read(db);
      db.exec("BEGIN EXCLUSIVE");
      read(db);
      db.exec("END");
      db.exec("BEGIN IMMEDIATE");
      read(db);
      db.exec("ROLLBACK");
      read(db);
      db.exec("BEGIN");
      read(db);
      db.exec("COMMIT");
    });
    expect(totals.executions).toBe(7);
    expect(totals.writeLock).toMatchObject({ transactions: 3, executions: 3 });
  });

  it("has no write-lock entry where no write transaction was opened", () => {
    const db = setup();
    const totals = lockOf(db, () => {
      db.exec("BEGIN");
      read(db);
      db.exec("COMMIT");
    });
    expect(totals.writeLock).toBeUndefined();
  });

  it("keeps one segment through nested savepoints", () => {
    const db = setup();
    const totals = lockOf(db, () => {
      runImmediateTransaction(db, () => {
        runImmediateTransaction(db, () => runImmediateTransaction(db, () => read(db)));
        read(db);
      });
      read(db);
    });
    expect(totals.writeLock).toMatchObject({ transactions: 1, executions: 2 });
  });

  it("does not close the segment on ROLLBACK TO", () => {
    const db = setup();
    const totals = lockOf(db, () => {
      db.exec("BEGIN IMMEDIATE");
      db.exec("SAVEPOINT step");
      db.exec("ROLLBACK TO step");
      read(db);
      db.exec("ROLLBACK TO SAVEPOINT step");
      read(db);
      db.exec("RELEASE step");
      db.exec("COMMIT");
      read(db);
    });
    expect(totals.writeLock).toMatchObject({ transactions: 1, executions: 2 });
  });

  it("opens no segment for a BEGIN IMMEDIATE that fails with SQLITE_BUSY", () => {
    const directory = makeTemporaryDirectory("wi-probe-");
    const holder = new DatabaseSync(join(directory, "busy.sqlite"));
    const contender = new DatabaseSync(join(directory, "busy.sqlite"), { timeout: 0 });
    try {
      holder.exec("CREATE TABLE t (id INTEGER PRIMARY KEY); BEGIN IMMEDIATE");
      const totals = lockOf(contender, () => {
        expect(() => contender.exec("BEGIN IMMEDIATE")).toThrow(/locked/);
        read(contender);
      });
      expect(totals.executions).toBe(1);
      expect(totals.writeLock).toBeUndefined();
    } finally {
      contender.close();
      holder.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("closes the segment when the transaction throws, and when a statement ends it by itself", () => {
    const db = setup();
    db.exec("CREATE TRIGGER t_stop BEFORE DELETE ON t BEGIN SELECT RAISE(ROLLBACK, 'stopped'); END");
    const thrown = lockOf(db, () => {
      expect(() =>
        runImmediateTransaction(db, () => {
          read(db);
          throw new Error("boom");
        }),
      ).toThrow("boom");
      read(db);
    });
    expect(thrown.writeLock).toMatchObject({ transactions: 1, executions: 1 });
    // SQLite ends the transaction itself: no COMMIT or ROLLBACK follows.
    const lost = lockOf(db, () => {
      db.exec("BEGIN IMMEDIATE");
      expect(() => db.prepare("DELETE FROM t WHERE id = 1").run()).toThrow("stopped");
      read(db);
    });
    expect(lost.writeLock).toMatchObject({ transactions: 1, executions: 0 });
  });

  it("charges the lock with what another connection runs while it is held", async () => {
    const writer = setup();
    const reader = setup();
    const { totals } = await withProcessReadProbe(() => {
      read(reader);
      writer.exec("BEGIN IMMEDIATE");
      read(reader);
      writer.exec("COMMIT");
      read(reader);
    });
    expect(totals.executions).toBe(3);
    expect(totals.writeLock).toMatchObject({ transactions: 1, executions: 1 });
  });

  it("counts an iteration that ran under the lock at any point, wherever it was started or finished", () => {
    const db = setup();
    const totals = lockOf(db, () => {
      db.exec("BEGIN IMMEDIATE");
      const startedInside = db.prepare(READ).iterate();
      startedInside.next();
      db.exec("COMMIT");
      for (const row of startedInside) void row;
      const spanning = db.prepare("SELECT name FROM t").iterate();
      spanning.next();
      db.exec("BEGIN IMMEDIATE");
      db.exec("COMMIT");
      for (const row of spanning) void row;
    });
    expect(totals.writeLock).toMatchObject({ transactions: 2, executions: 2 });
  });

  it.runIf(vmStepsAvailable())("splits the VM steps the same way", () => {
    const db = setup();
    const once = lockOf(db, () => read(db)).vmSteps!;
    const totals = lockOf(db, () => {
      read(db);
      db.exec("BEGIN IMMEDIATE");
      read(db);
      db.exec("COMMIT");
      read(db);
    });
    expect([totals.vmSteps, totals.writeLock?.vmSteps]).toEqual([3 * once, once]);
  });
});
