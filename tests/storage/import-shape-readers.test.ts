import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";

// #659: a value an import takes is a value its readers read, and a value an older version wrote is one it takes.
// Synthetic data only.

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-shape-readers-"));
const stores: WorkIntelligenceStore[] = [];
let world: ProjectDataExport;

/** The store after an import of the world with `edit` applied, its projects tracked so that every write is open. */
function imported(path: ImportPath, edit: (tables: ProjectDataExport["tables"]) => void): WorkIntelligenceStore {
  const bundle = structuredClone(world);
  edit(bundle.tables);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  importThrough(path, store, bundle);
  for (const project of store.listProjects()) store.updateProject(project.id, { status: "tracked" });
  return store;
}

beforeAll(() => {
  const { store } = seedProjectDataWorld(directory);
  stores.push(store);
  world = store.exportProjectData({ type: "all" });
});

afterAll(() => {
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe.each(IMPORT_PATHS)("what an import takes is read (%s)", (path) => {
  it("takes a work summary update whose decisions carry their origin, as versions up to 1.7 wrote it", () => {
    const cell = '{"decisions":[{"text":"a","origin":"user_requested"}]}';
    const store = imported(path, (tables) => {
      tables.session_work_summary_updates[0]!.work_summary_json = cell;
    });
    const again = store.exportProjectData({ type: "all" });
    expect(again.tables.session_work_summary_updates[0]!.work_summary_json).toBe(cell);
  });
});
