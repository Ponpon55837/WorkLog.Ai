// Reports, backfill requests and reminder choices stay out of a project data file. A file of 1.7 holds them: an import
// leaves them out whatever their rows hold, and says how many there were. Synthetic data only.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_TABLES,
  PROJECT_DATA_TABLES_NOT_CARRIED,
  type ProjectDataExport,
  type ProjectDataRow,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, importThrough } from "../helpers/import-paths.js";
import { seedProjectDataWorld, type SeededProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directory = makeTemporaryDirectory("wi-tables-not-carried-");
const stores: WorkIntelligenceStore[] = [];
let world: SeededProjectDataWorld;
let current: ProjectDataExport;

afterAll(() => {
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});
beforeAll(() => {
  world = seedProjectDataWorld(directory);
  stores.push(world.store);
  current = world.store.exportProjectData(everyProject(world.store));
});

const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
const rowsOf = (store: WorkIntelligenceStore, table: string) =>
  handle(store).prepare(`SELECT * FROM ${table}`).all() as ProjectDataRow[];
const leftOut = (store: WorkIntelligenceStore) =>
  Object.fromEntries(PROJECT_DATA_TABLES_NOT_CARRIED.map((table) => [table, rowsOf(store, table)]));

/** What 1.7 wrote: the six kinds of the same database beside the others, with a broken copy of each last row. */
function fileOf17(): ProjectDataExport {
  const file = structuredClone(current);
  for (const table of PROJECT_DATA_TABLES_NOT_CARRIED) {
    const rows = rowsOf(world.store, table);
    const broken = Object.fromEntries(Object.keys(rows.at(-1)!).map((column) => [column, "{broken"]));
    file.tables[table] = [...rows, broken, { unknown_column: 5 }];
  }
  return file;
}

function emptyStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

describe("the kinds a project data file does not carry", () => {
  it("are six of the 36 known ones, and no export has them", () => {
    expect(PROJECT_DATA_TABLES).toHaveLength(36);
    expect(PROJECT_DATA_TABLES_NOT_CARRIED).toHaveLength(6);
    expect([...PROJECT_DATA_CARRIED_TABLES, ...PROJECT_DATA_TABLES_NOT_CARRIED].sort()).toEqual(
      [...PROJECT_DATA_TABLES].sort(),
    );
    for (const [table, rows] of Object.entries(leftOut(world.store)))
      expect(rows.length, `a row of ${table} to leave out`).toBeGreaterThan(0);
    expect(Object.keys(current.tables).sort()).toEqual([...PROJECT_DATA_CARRIED_TABLES].sort());
  });

  it.each(IMPORT_PATHS)("are counted and left out of an import, broken rows included (%s)", (path) => {
    const file = fileOf17();
    const expected = Object.fromEntries(
      PROJECT_DATA_TABLES_NOT_CARRIED.map((table) => [table, file.tables[table]!.length]),
    );
    for (const strategy of ["merge", "newer-wins"] as const) {
      const store = emptyStore();
      const preview = store.previewProjectDataImport(importInputThrough(path, file, { strategy }));
      expect(preview.notCarried).toEqual(expected);
      const result = importThrough(path, store, file, { strategy });
      expect(result.notCarried).toEqual(expected);
      for (const counts of [result.additions, result.updates, result.skipped, result.conflicts, result.keptLocal])
        for (const table of PROJECT_DATA_TABLES_NOT_CARRIED) expect(counts[table] ?? 0, table).toBe(0);
      expect(Object.values(leftOut(store)).flat()).toEqual([]);

      const plain = emptyStore();
      expect(importThrough(path, plain, current, { strategy }).notCarried).toBeUndefined();
      expect(store.exportProjectData(everyProject(store)).tables).toEqual(
        plain.exportProjectData(everyProject(plain)).tables,
      );
    }
  });

  it.each(IMPORT_PATHS)("stay as this computer has them (%s)", (path) => {
    const root = makeTemporaryDirectory("local-", directory);
    mkdirSync(join(root, "here"));
    const local = seedProjectDataWorld(join(root, "here"));
    stores.push(local.store);
    const before = leftOut(local.store);
    importThrough(path, local.store, fileOf17(), { strategy: "newer-wins" });
    expect(leftOut(local.store)).toEqual(before);
  });

  it("keep their counts in the history of an import an older version made", () => {
    const store = emptyStore();
    importThrough("bundle", store, current);
    handle(store)
      .prepare("UPDATE project_data_import_audits SET additions_json = ?")
      .run(JSON.stringify({ sessions: 2, report_summaries: 3, attention_preferences: 1 }));
    expect(store.listImportHistory().items[0]).toMatchObject({
      additions: { sessions: 2, report_summaries: 3, attention_preferences: 1 },
    });
  });
});
