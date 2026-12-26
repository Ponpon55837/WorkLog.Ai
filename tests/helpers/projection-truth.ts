import type { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import { ftsState, ftsTruth, searchTruth } from "./search-truth.js";
import { checkPaths } from "./session-paths-world.js";
import { sessionTextTables, sessionTextTruth } from "./session-text-truth.js";

const rows = (db: DatabaseSync, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

/** Every table of the projections holds what a plain reading of the facts gives. */
export function expectProjectionsMatchFacts(db: DatabaseSync): void {
  checkPaths(db);
  const wanted = searchTruth(db);
  expect(
    rows(
      db,
      "SELECT id, doc_type, doc_id, project_id, field, heading, content, weight, doc_date, content_hash FROM search_chunks ORDER BY id",
    ),
  ).toEqual(wanted.chunks);
  const paths = rows(db, "SELECT doc_type, doc_id, project_id, doc_date, path, basename, weight FROM search_paths");
  const key = (row: Record<string, unknown>) => JSON.stringify([row.doc_type, row.doc_id, row.path]);
  expect(paths.sort((a, b) => (key(a) < key(b) ? -1 : 1))).toEqual(wanted.paths);
  expect(
    rows(
      db,
      "SELECT entity_type, entity_id, reason, project_id FROM projection_skips WHERE name = 'search' ORDER BY 1, 2",
    ),
  ).toEqual(wanted.skips);
  expect(ftsState(db, "search_fts")).toEqual(ftsTruth(wanted.chunks));
  expect(sessionTextTables(db)).toEqual(sessionTextTruth(db));
}
