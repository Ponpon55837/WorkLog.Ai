import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { budgetViolation } from "../../packages/storage/src/query/read-budget.js";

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

  it("cannot see a statement prepared before the probe started", () => {
    const db = setup();
    const early = db.prepare("SELECT id FROM t");
    const { totals } = withReadProbe(db, () => early.all());
    expect(totals.executions).toBe(0);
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
