/* global structuredClone */
// The storage side of `tests/web/components/imported-values-render.test.ts`. The web's typecheck has no Node types, so
// it reads this file's declarations (`imported-rows.d.mts`) instead of following the storage sources.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMPORTED_JSON_SHAPES } from "../../packages/storage/src/project-data-json-shapes.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { seedProjectDataWorld } from "../storage/project-data-world.js";
import { importThrough } from "./import-paths.js";
import { boundaryValues } from "./json-shape-values.js";
import { everyProject } from "./every-project.js";

export function edgeEdits() {
  return ["sessions", "knowledge"].flatMap((table) => {
    const columns = Object.entries(IMPORTED_JSON_SHAPES[table]).map(([column, shape]) => [
      column,
      boundaryValues(shape.schema),
    ]);
    const turns = Math.max(...columns.map(([, values]) => values.length));
    return Array.from({ length: turns }, (_value, turn) => ({
      table,
      values: Object.fromEntries(columns.map(([column, values]) => [column, values[turn % values.length]])),
    }));
  });
}

export function seededExport() {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-imported-render-"));
  try {
    const { store } = seedProjectDataWorld(directory);
    const world = store.exportProjectData(everyProject(store));
    store.close();
    return world;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function rowsAfterImport(world, { table, values }) {
  const bundle = structuredClone(world);
  for (const row of bundle.tables[table]) Object.assign(row, values);
  // Both import paths store the same rows (`tests/mcp/import-shape-enumeration.test.ts`), so one is read here.
  const store = new WorkIntelligenceStore(":memory:");
  try {
    importThrough("bundle", store, bundle);
    for (const project of store.listProjects()) store.updateProject(project.id, { status: "tracked" });
    const found = store.searchKnowledge({ limit: 100 });
    return {
      sessions: bundle.tables.sessions.flatMap(({ id }) => store.getSessionById(String(id)) ?? []),
      knowledge: found.outcome === "knowledge" ? found.items : [],
    };
  } finally {
    store.close();
  }
}
