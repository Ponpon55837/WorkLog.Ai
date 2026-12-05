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
    // One row comes back at both sizes; the rows it counted are the work.
    expect(small).toMatchObject({ rows: 1 + 10, aggregatedRows: 10 });
    expect(large).toMatchObject({ rows: 1 + 1_000, aggregatedRows: 1_000 });
    expect(large.bySql.get(total)).toMatchObject({ executions: 1, rows: 1_001, aggregatedRows: 1_000 });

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
    expect(grouping.totals.bySql.get(grouped)).toMatchObject({ rows: 2 + 1_030, aggregatedRows: 1_030 });
    expect(grouping.totals.bySql.get(commented.replace(/\s+/g, " ").trim())).toMatchObject({ aggregatedRows: 30 });
    expect(grouping.totals.bySql.get(withCte)).toMatchObject({ aggregatedRows: 1_030 });
    expect(grouping.totals.bySql.get(total)).toMatchObject({ rows: 1 + 30, aggregatedRows: 30 });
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
    expect(totals.rows).toBe(4 * (1 + 100) + 2 + 100);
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
