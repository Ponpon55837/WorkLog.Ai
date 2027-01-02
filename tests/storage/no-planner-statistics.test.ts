import { copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedRandomUuids } from "../../packages/storage/bench/lib/work-baseline.mjs";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { maintainDatabase } from "../../packages/storage/src/database-maintenance.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { takeGuardFindings } from "../helpers/named-index-guard.js";
import { observeReads } from "../helpers/observe-reads.js";
import { copySample } from "../helpers/sample-copy.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// The database has no planner statistics (docs/architecture.md, "資料庫沒有規劃器統計"). Rule 1 (no product connection
// closes with `sqlite_stat1` rows) is checked on every test by tests/helpers/named-index-guard.ts; this file holds rule
// 2: once a store has opened a file that had statistics, every connection on it plans as on a file that never had any,
// the one that opened it and the ones already open (from their next statement, outside a read transaction begun
// before the clear). The statement measured is finalize's resolution of outstanding items (`transitionPendingInTransaction`), which
// the statistics an ANALYZE writes on a file with one Session turn from two key seeks into a scan of every item of the
// project (red team statfree, M-1).

const FIXTURE_46 = resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const RESOLUTION = "SELECT i.id FROM outstanding_items i";
const SESSIONS = 40;
const directory = makeTemporaryDirectory("work-intelligence-no-statistics-");
const root = join(directory, "orchard");
mkdirSync(root, { recursive: true });
afterAll(() => rmSync(directory, { recursive: true, force: true }));

type StatRow = { tbl: string; idx: string | null; stat: string };
type Resolution = { plan: string; vmSteps?: number; rows: number };
type Observed = Resolution & { sql: string; values: unknown[] };

const stamp = (index: number) => new Date(Date.UTC(2031, 0, 1) + index * 3_600_000).toISOString();

function finalize(store: WorkIntelligenceStore, index: number, resolvedOutstandingItemIds?: string[]): void {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `session-${index}`,
    title: `Session ${index}`,
    summary: `Summary ${index}`,
    completedAt: stamp(index),
    workSummary: {
      outcomes: ["done"],
      scope: [],
      decisions: [],
      verification: [],
      nextSteps: resolvedOutstandingItemIds ? [] : [`Follow up ${index}`],
    },
    changedFiles: [`src/file-${index % 7}.ts`],
    verification: { status: "passed" },
    ...(resolvedOutstandingItemIds ? { resolvedOutstandingItemIds } : {}),
  });
  if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session, got ${result.outcome}.`);
}

/** Adds the tracked project and `sessions` Sessions, each with one outstanding item, through `store`. */
function fill(store: WorkIntelligenceStore, sessions: number): void {
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < sessions; index += 1) finalize(store, index);
}

function build(path: string, sessions: number): void {
  const store = new WorkIntelligenceStore(path);
  try {
    fill(store, sessions);
  } finally {
    store.close();
  }
}

/** What the product's `db:maintain` wrote before 1.8 on a file with one Session: ANALYZE, on a connection of the test. */
function statisticsOfOneSession(): StatRow[] {
  const path = join(directory, "one-session.sqlite");
  build(path, 1);
  const db = new DatabaseSync(path);
  try {
    db.exec("ANALYZE");
    return db.prepare("SELECT tbl, idx, stat FROM sqlite_stat1").all() as StatRow[];
  } finally {
    db.close();
  }
}

/** Writes `rows` as the file's `sqlite_stat1`, on a connection of the test. */
function putStatistics(path: string, rows: readonly StatRow[]): void {
  const db = new DatabaseSync(path);
  try {
    db.exec("ANALYZE sqlite_schema; DELETE FROM sqlite_stat1;");
    const insert = db.prepare("INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES (?, ?, ?)");
    for (const row of rows) insert.run(row.tbl, row.idx, row.stat);
  } finally {
    db.close();
  }
}

/** The plan a fresh connection of the test makes for the resolution statement on `path`, statistics loaded. */
function planOn(path: string, sql: string): string {
  const db = new DatabaseSync(path);
  try {
    return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>)
      .map((row) => row.detail)
      .join("\n");
  } finally {
    db.close();
  }
}

/** Resolves the first Session's item through `store` and returns what the resolution statement did. */
function resolveOldest(store: WorkIntelligenceStore): Observed {
  const db = (store as unknown as { db: DatabaseSync }).db;
  const oldest = db
    .prepare(
      `SELECT i.id FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
        WHERE s.idempotency_key = 'session-0'`,
    )
    .get() as { id: string };
  const { reads } = observeReads(db, () => finalize(store, SESSIONS + 1, [oldest.id]));
  const resolution = reads.filter((read) => read.sql.includes(RESOLUTION));
  expect(resolution).toHaveLength(1);
  const [read] = resolution;
  if (process.env.WI_REQUIRE_VM_STEPS === "1") expect(read!.vmSteps).toBeTypeOf("number");
  return { sql: read!.sql, values: read!.values, plan: read!.plan, rows: read!.rows, vmSteps: read!.vmSteps };
}

function resolveOldestOn(path: string): Observed {
  const store = new WorkIntelligenceStore(path);
  try {
    return resolveOldest(store);
  } finally {
    store.close();
  }
}

const withoutSql = ({ sql: _sql, values: _values, ...rest }: Observed): Resolution => rest;

/**
 * A store opens `path`, which on a file with statistics clears them. On the twin that never had any, the store has
 * nothing to do, so another connection changes the schema cookie as the clear does (`DROP TABLE`): an open connection's
 * first statement after a cookie change pays an abandoned attempt (2 VM steps) before SQLite reads the schema again,
 * and both sides must pay it for their steps to be compared exactly.
 */
function openStoreOn(path: string, twin: boolean): void {
  new WorkIntelligenceStore(path).close();
  if (!twin) return;
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE cookie_change (a); DROP TABLE cookie_change;");
  } finally {
    db.close();
  }
}

describe("a store opened on a file with planner statistics plans as on one that never had any (rule 2)", () => {
  let statistics: StatRow[];
  let expected: Observed;
  const pristine = join(directory, "pristine.sqlite");
  const never = join(directory, "never-analyzed.sqlite");
  beforeAll(() => {
    statistics = statisticsOfOneSession();
    build(pristine, SESSIONS);
    copyFileSync(pristine, never);
    expected = resolveOldestOn(never);
  }, 60_000);

  it("the statistics turn the resolution into another plan on a connection that loads them", () => {
    // Without this the rule would hold for statistics that change nothing.
    const analyzed = join(directory, "precondition.sqlite");
    copyFileSync(pristine, analyzed);
    putStatistics(analyzed, statistics);
    expect(planOn(analyzed, expected.sql)).not.toBe(planOn(pristine, expected.sql));
    expect(expected.rows).toBe(1);
  });

  it("the current schema, with statistics", () => {
    const path = join(directory, "current.sqlite");
    copyFileSync(pristine, path);
    putStatistics(path, statistics);
    expect(withoutSql(resolveOldestOn(path))).toEqual(withoutSql(expected));
  });

  it("the schema-46 file with statistics, upgraded, its data written by the store that upgraded it", () => {
    // Both files get the same ids from one seeded sequence: with random ones the two B-trees differed in layout, and
    // the resolution's VM steps with them (42 or 43 in about one run in eight).
    const measure = (path: string) => {
      const restore = seedRandomUuids();
      const store = new WorkIntelligenceStore(path);
      try {
        fill(store, SESSIONS);
        return resolveOldest(store);
      } finally {
        store.close();
        restore();
      }
    };
    const plain = copySample(FIXTURE_46).databasePath;
    const analyzed = copySample(FIXTURE_46).databasePath;
    putStatistics(analyzed, statistics);
    expect(withoutSql(measure(analyzed))).toEqual(withoutSql(measure(plain)));
    // The same statistics on the upgraded file without them do turn the plan.
    const check = join(directory, "schema-46-check.sqlite");
    copyFileSync(plain, check);
    putStatistics(check, statistics);
    expect(planOn(check, expected.sql)).not.toBe(planOn(plain, expected.sql));
  });

  it("a restore from a backup that has statistics", () => {
    const backup = join(directory, "backup-analyzed.sqlite");
    copyFileSync(pristine, backup);
    putStatistics(backup, statistics);
    const restored = join(directory, "restored", "work-intelligence.sqlite");
    mkdirSync(join(directory, "restored"), { recursive: true });
    restoreDatabase({
      source: backup,
      databasePath: restored,
      upgradeAllowedAt: databaseName(restored),
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
    });
    expect(withoutSql(resolveOldestOn(restored))).toEqual(withoutSql(expected));
  });

  describe("on the connections already open when a store clears them", () => {
    /** A copy of the pristine file with the statistics, and one without (the twin). */
    const pair = (name: string): [string, string] => {
      const analyzed = join(directory, `${name}-analyzed.sqlite`);
      copyFileSync(pristine, analyzed);
      putStatistics(analyzed, statistics);
      const twin = join(directory, `${name}-twin.sqlite`);
      copyFileSync(pristine, twin);
      return [analyzed, twin];
    };
    /** What finalize bound, with the newest Session of the pristine file for the one it stored, which no copy has. */
    let values: SQLInputValue[];
    beforeAll(() => {
      const idOf = (path: string, key: string): string => {
        const db = new DatabaseSync(path, { readOnly: true });
        try {
          return (db.prepare("SELECT id FROM sessions WHERE idempotency_key = ?").get(key) as { id: string }).id;
        } finally {
          db.close();
        }
      };
      const stored = idOf(never, `session-${SESSIONS + 1}`);
      const newest = idOf(pristine, `session-${SESSIONS - 1}`);
      values = (expected.values as SQLInputValue[]).map((value) => (value === stored ? newest : value));
      expect(values).toContain(newest);
    });
    /** The resolution statement with those values, run on `db`, a connection of the test. */
    const resolveOnConnection = (db: DatabaseSync): Resolution => {
      const { reads } = observeReads(db, () => db.prepare(expected.sql).all(...values));
      expect(reads).toHaveLength(1);
      const [read] = reads;
      if (process.env.WI_REQUIRE_VM_STEPS === "1") expect(read!.vmSteps).toBeTypeOf("number");
      expect(read!.rows).toBe(1);
      return { plan: read!.plan, rows: read!.rows, vmSteps: read!.vmSteps };
    };

    it("T1: a read-only connection", () => {
      const run = (path: string, twin: boolean) => {
        const reader = openDatabaseConnection(path, { readOnly: true });
        try {
          const before = resolveOnConnection(reader);
          openStoreOn(path, twin);
          return { before, after: resolveOnConnection(reader) };
        } finally {
          reader.close();
        }
      };
      const [analyzed, twin] = pair("t1");
      const [cleared, reference] = [run(analyzed, false), run(twin, true)];
      // The reader had loaded the statistics; a read-only connection cannot reload them itself.
      expect(cleared.before.plan).not.toBe(reference.before.plan);
      expect(cleared.after).toEqual(reference.after);
    });

    it("T2: a product connection that started at the same time and finds the file already cleared", () => {
      const run = (path: string, twin: boolean) => {
        const other = openDatabaseConnection(path);
        try {
          const before = resolveOnConnection(other);
          openStoreOn(path, twin);
          // It has nothing left to do: the schema is current and sqlite_stat1 has no rows.
          initializeWorkIntelligenceDatabase(other, path);
          return { before, after: resolveOnConnection(other) };
        } finally {
          other.close();
        }
      };
      const [analyzed, twin] = pair("t2");
      const [cleared, reference] = [run(analyzed, false), run(twin, true)];
      expect(cleared.before.plan).not.toBe(reference.before.plan);
      expect(cleared.after).toEqual(reference.after);
    });

    it("T3: a read transaction begun before the clear keeps the old plan until it ends (the defined boundary)", () => {
      const run = (path: string, twin: boolean) => {
        const reader = openDatabaseConnection(path, { readOnly: true });
        try {
          reader.exec("BEGIN");
          const before = resolveOnConnection(reader);
          openStoreOn(path, twin);
          const inside = resolveOnConnection(reader);
          reader.exec("COMMIT");
          return { before, inside, after: resolveOnConnection(reader) };
        } finally {
          reader.close();
        }
      };
      const [analyzed, twin] = pair("t3");
      const [cleared, reference] = [run(analyzed, false), run(twin, true)];
      // Inside the transaction its snapshot still holds the statistics, and it plans with them.
      expect(cleared.inside.plan).toBe(cleared.before.plan);
      expect(cleared.inside.plan).not.toBe(reference.inside.plan);
      expect(cleared.after).toEqual(reference.after);
    });
  });
});

describe("no planner statistics after maintenance", () => {
  it("db:maintain leaves sqlite_stat1 without rows, on a file that had them", () => {
    const path = join(directory, "maintained", "work-intelligence.sqlite");
    mkdirSync(join(directory, "maintained"), { recursive: true });
    build(path, 3);
    const db = new DatabaseSync(path);
    db.exec("ANALYZE");
    db.close();
    maintainDatabase({ databasePath: path, backup: { directory: join(directory, "maintained", "backups") } });
    const check = new DatabaseSync(path);
    try {
      const table = check.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'").get();
      const rows = table ? (check.prepare("SELECT count(*) AS n FROM sqlite_stat1").get() as { n: number }).n : 0;
      expect(rows).toBe(0);
    } finally {
      check.close();
    }
  });
});

describe("rule 1's guard", () => {
  it("sees a product connection that wrote only statistics, which total_changes() does not count", async () => {
    // A module whose path reads as product source (packages/<name>/src/), so the guard takes its calls for product code.
    const source = join(directory, "guard", "packages", "statistics-writer", "src", "write.mjs");
    mkdirSync(join(source, ".."), { recursive: true });
    writeFileSync(
      source,
      `import { DatabaseSync } from "node:sqlite";
export function writeStatistics(path, sql) {
  const db = new DatabaseSync(path);
  db.exec(sql);
  const changes = db.prepare("SELECT total_changes() AS n").get().n;
  db.close();
  return changes;
}
`,
    );
    const { writeStatistics } = (await import(pathToFileURL(source).href)) as {
      writeStatistics: (path: string, sql: string) => number;
    };
    for (const [index, sql] of ["ANALYZE", "PRAGMA optimize", "PRAGMA main.optimize(0x10002)"].entries()) {
      const path = join(directory, "guard", `statistics-${index}.sqlite`);
      const db = new DatabaseSync(path);
      db.exec("CREATE TABLE t (a, b); CREATE INDEX t_a ON t (a);");
      for (let row = 0; row < 50; row += 1) db.prepare("INSERT INTO t VALUES (?, ?)").run(row % 7, row);
      db.close();
      expect(writeStatistics(path, sql), sql).toBe(0);
      // The guard names the file by location(), the path SQLite opened with its links resolved (macOS's /var is
      // /private/var), so the expected name goes through the same resolution.
      expect(takeGuardFindings(), sql).toEqual([
        `Product code closed ${realpathSync.native(path)} with 1 sqlite_stat1 rows`,
      ]);
    }
  });
});

describe("the SQLite this build runs reads no statistics table but sqlite_stat1", () => {
  it("is not compiled with SQLITE_ENABLE_STAT4", () => {
    // With STAT4, sqlite_stat4 samples would steer the planner too, and clearing sqlite_stat1 would not be enough.
    const db = new DatabaseSync(":memory:");
    try {
      const options = (
        db.prepare("SELECT compile_options FROM pragma_compile_options").all() as Array<{
          compile_options: string;
        }>
      ).map((row) => row.compile_options);
      expect(options.length).toBeGreaterThan(0);
      expect(options.filter((option) => /STAT4/.test(option))).toEqual([]);
    } finally {
      db.close();
    }
  });
});
