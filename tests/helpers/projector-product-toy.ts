// A toy projection over the product's own Sessions (#659), for the paths that change project data: each Session's title,
// and a count per project kept through `onDifference`. Its tables are made beside the product schema.
import { DatabaseSync } from "node:sqlite";
import {
  isProjectionCurrent,
  runProjectionSlice,
  type ProjectionDefinition,
  type ProjectionRow,
} from "../../packages/storage/src/projector/projector.js";
import { all, run } from "./projector-toy.js";

export function addToyTables(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS toy_session_titles (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS toy_project_counts (project_id TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID;`);
}

function count(db: DatabaseSync, rows: readonly ProjectionRow[], sign: 1 | -1): void {
  for (const { project_id } of rows) {
    run(
      db,
      `INSERT INTO toy_project_counts (project_id, n) VALUES (?, ?)
       ON CONFLICT (project_id) DO UPDATE SET n = n + excluded.n`,
      project_id!,
      sign,
    );
    run(db, "DELETE FROM toy_project_counts WHERE project_id = ? AND n = 0", project_id!);
  }
}

export const TITLES: ProjectionDefinition = {
  name: "toy_titles",
  version: 1,
  entityTypes: ["session"],
  tables: ["toy_session_titles"],
  aggregates: ["toy_project_counts"],
  sourceKeys: { session: ["id"] },
  derive: (db, { id }) => ({
    rows: { toy_session_titles: all(db, "SELECT id, project_id, title FROM sessions WHERE id = ?", id) },
  }),
  enumerate: (db, after, limit) => {
    const ids = all<{ id: string }>(db, "SELECT id FROM sessions WHERE id > ? ORDER BY id LIMIT ?", after ?? "", limit);
    return {
      owners: ids.map(({ id }) => ({ type: "session", id })),
      next: ids.length === limit ? ids.at(-1)!.id : null,
    };
  },
  onDifference: (db, _table, removed, added) => {
    count(db, removed, -1);
    count(db, added, 1);
  },
};

export function catchUp(db: DatabaseSync): void {
  for (let i = 0; i < 100 && !isProjectionCurrent(db, TITLES); i += 1) {
    runProjectionSlice(db, TITLES, "changes", { maxEntities: 100 });
    runProjectionSlice(db, TITLES, "walk", { maxEntities: 100 });
  }
}

export const toyTables = (db: DatabaseSync) => ({
  titles: all(db, "SELECT id, project_id, title FROM toy_session_titles ORDER BY id"),
  counts: all(db, "SELECT project_id, n FROM toy_project_counts ORDER BY project_id"),
});
export const toyRebuilt = (db: DatabaseSync) => ({
  titles: all(db, "SELECT id, project_id, title FROM sessions ORDER BY id"),
  counts: all(db, "SELECT project_id, COUNT(*) AS n FROM sessions GROUP BY project_id ORDER BY project_id"),
});
