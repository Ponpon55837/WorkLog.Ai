import type { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import { ftsState, ftsTruth, searchTruth } from "./search-truth.js";
import { checkPaths } from "./session-paths-world.js";
import { assertTextIndexMatchesFacts } from "./session-text-truth.js";
import { indexedChunks } from "./indexed-chunks.js";

const rows = (db: DatabaseSync, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

/** Every table of the projections holds what a plain reading of the facts gives. */
export function expectProjectionsMatchFacts(db: DatabaseSync): void {
  checkPaths(db);
  const wanted = searchTruth(db);
  expect(indexedChunks(db)).toEqual(wanted.chunks);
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
  assertTextIndexMatchesFacts(db);
}
