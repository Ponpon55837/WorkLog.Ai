// The projection the stress test keeps current under load (#659), and the invariants it checks on it. Each Session
// becomes `(id, project_id, title, seen)`, with a count of rows per project kept through `onDifference`. `seen` is the
// Session's queue revision as `derive` read it, which no product projection reads; it is what makes I2 decidable.
//
// With c = the projection's `last_revision` and rev(e) = the revision of e's queue row, in one read transaction:
//   I1 prefix     no Session e has rev(e) <= c and rows(e) != derive(e)
//   I2 not ahead  no row r has r.seen > c (exact only while no walk runs)
//   I3 aggregate  every project's count = its number of rows
//   I4 claimed    told as current only when no Session e has rev(e) > c
// Cost of one check: O(n log n) in the queue and projection rows.
import type { DatabaseSync } from "node:sqlite";
import {
  isProjectionCurrent,
  type ProjectionDefinition,
  type ProjectionRow,
} from "../../packages/storage/src/projector/projector.js";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import { deletedRowsLeft } from "./stress-churn.js";

const STRESS_TABLES_SQL = `CREATE TABLE stress_sessions (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, seen INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE stress_project_counts (project_id TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID;`;

function count(db: DatabaseSync, rows: readonly ProjectionRow[], sign: 1 | -1): void {
  for (const { project_id } of rows) {
    db.prepare(
      `INSERT INTO stress_project_counts (project_id, n) VALUES (?, ?)
       ON CONFLICT (project_id) DO UPDATE SET n = n + excluded.n`,
    ).run(project_id!, sign);
    db.prepare("DELETE FROM stress_project_counts WHERE project_id = ? AND n = 0").run(project_id!);
  }
}

const STRESS_SESSIONS: ProjectionDefinition = {
  name: "stress_sessions",
  version: 1,
  entityTypes: ["session"],
  tables: ["stress_sessions"],
  aggregates: ["stress_project_counts"],
  sourceKeys: { session: ["id"] },
  derive: (db, { id }) => ({
    rows: {
      stress_sessions: db
        .prepare(
          `SELECT s.id, s.project_id, s.title,
                  (SELECT c.revision FROM record_changes c WHERE c.entity_type = 'session' AND c.entity_id = s.id) AS seen
             FROM sessions s WHERE s.id = ?`,
        )
        .all(id),
    },
  }),
  enumerate: (db, after, limit) => {
    const rows = db.prepare("SELECT id FROM sessions WHERE id > ? ORDER BY id LIMIT ?").all(after ?? "", limit);
    const ids = rows.map((row) => String(row.id));
    return {
      owners: ids.map((id) => ({ type: "session", id })),
      next: ids.length === limit ? ids.at(-1)! : null,
    };
  },
  onDifference: (db, _table, removed, added) => {
    count(db, removed, -1);
    count(db, added, 1);
  },
};

/** What the sweeps of the stress run: the product's projections and the test one. */
export const STRESS_PROJECTIONS: readonly ProjectionDefinition[] = [...PROJECTIONS, STRESS_SESSIONS];

export const STRESS_PROJECTION_TABLES = STRESS_PROJECTIONS.flatMap(({ tables, aggregates }) => [
  ...tables,
  ...aggregates,
]);

export function addStressTables(db: DatabaseSync): void {
  db.exec(STRESS_TABLES_SQL);
}

function numberOf(db: DatabaseSync, sql: string, ...values: Array<string | number>): number {
  return Number((db.prepare(sql).get(...values) as { n: number }).n);
}

function inReadTransaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec("BEGIN");
  try {
    return operation();
  } finally {
    db.exec("COMMIT");
  }
}

export interface Invariants {
  /** Sessions with rev <= c, so that a check over nothing cannot pass for one that held. */
  covered: number;
  prefix: number;
  ahead: number;
  aggregate: number;
  claimed: number;
}

/** The violations of I1 to I4 in one snapshot of the database. */
export function checkInvariants(db: DatabaseSync): Invariants {
  return inReadTransaction(db, () => {
    const state = db.prepare("SELECT last_revision AS c FROM projection_state WHERE name = ?").get("stress_sessions");
    if (!state) throw new Error("the stress projection has no state row");
    const c = Number(state.c);
    return {
      covered: numberOf(
        db,
        "SELECT COUNT(*) AS n FROM record_changes WHERE entity_type = 'session' AND revision <= ?",
        c,
      ),
      prefix: numberOf(
        db,
        `SELECT COUNT(*) AS n FROM record_changes q
           LEFT JOIN sessions s ON s.id = q.entity_id
           LEFT JOIN stress_sessions r ON r.id = q.entity_id
          WHERE q.entity_type = 'session' AND q.revision <= ?
            AND ((s.id IS NULL) <> (r.id IS NULL) OR r.project_id IS NOT s.project_id OR r.title IS NOT s.title
                 OR (s.id IS NOT NULL AND r.seen IS NOT q.revision))`,
        c,
      ),
      ahead: numberOf(db, "SELECT COUNT(*) AS n FROM stress_sessions WHERE seen > ?", c),
      aggregate: numberOf(
        db,
        `SELECT COUNT(*) AS n FROM (
           SELECT * FROM (SELECT project_id, COUNT(*) AS n FROM stress_sessions GROUP BY project_id
                          EXCEPT SELECT project_id, n FROM stress_project_counts)
           UNION ALL
           SELECT * FROM (SELECT project_id, n FROM stress_project_counts
                          EXCEPT SELECT project_id, COUNT(*) FROM stress_sessions GROUP BY project_id))`,
      ),
      claimed: isProjectionCurrent(db, STRESS_SESSIONS)
        ? numberOf(db, "SELECT COUNT(*) AS n FROM record_changes WHERE entity_type = 'session' AND revision > ?", c)
        : 0,
    };
  });
}

/**
 * The checkpoint of the stress projection, and what is left to do: the queue rows and walks of every projection of the
 * list, and the queue rows of deleted entities, which go once every projection has passed them.
 */
export function readProgress(db: DatabaseSync): { checkpoint: number; pending: number } {
  return inReadTransaction(db, () => {
    let pending = deletedRowsLeft(db);
    let checkpoint = 0;
    for (const { name, entityTypes } of STRESS_PROJECTIONS) {
      const state = db.prepare("SELECT last_revision AS c FROM projection_state WHERE name = ?").get(name);
      if (!state) throw new Error(`projection ${name} has no state row`);
      if (name === "stress_sessions") checkpoint = Number(state.c);
      pending += numberOf(
        db,
        `SELECT COUNT(*) AS n FROM record_changes
          WHERE revision > ? AND entity_type IN (${entityTypes.map(() => "?").join(", ")})`,
        Number(state.c),
        ...entityTypes,
      );
      pending += numberOf(db, "SELECT COUNT(*) AS n FROM projection_walks WHERE name = ?", name);
    }
    return { checkpoint, pending };
  });
}

/** Every row of every projection table and aggregate, in one order. */
export function dumpProjections(db: DatabaseSync): Record<string, string[]> {
  return inReadTransaction(db, () =>
    Object.fromEntries(
      STRESS_PROJECTION_TABLES.map((table) => [
        table,
        db
          .prepare(`SELECT * FROM "${table}"`)
          .all()
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
    ),
  );
}
