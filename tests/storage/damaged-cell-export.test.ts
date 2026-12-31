import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { DamagedWorlds } from "../helpers/damaged-cell.js";
import { exported, seeded, tryOnEveryColumn, type Rows } from "../helpers/damaged-cell-lifecycle.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { rowsOf } from "../helpers/row-changes.js";

let worlds: DamagedWorlds;
const base = mkdtempSync(join(tmpdir(), "work-intelligence-damaged-"));
/** A database of the latest schema without a record. */
const empty = join(base, "empty.sqlite");
beforeAll(() => {
  worlds = new DamagedWorlds();
  new WorkIntelligenceStore(empty).close();
});
afterAll(() => {
  worlds.close();
  rmSync(base, { recursive: true, force: true });
});
const open = seeded(() => worlds);
const rowsIn = (bundle: ProjectDataExport): Rows =>
  new Map(
    Object.entries(bundle.tables).map(([table, rows]) => [
      table,
      new Map(rows.map((row, index) => [String(row.id ?? index), row])),
    ]),
  );

tryOnEveryColumn("exports the project", { open, run: ({ w }) => rowsIn(exported(w)) });

/** The records of an empty database that took the file in. */
function takenIn(path: (typeof IMPORT_PATHS)[number], bundle: ProjectDataExport, root: string): Rows {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-damaged-"));
  mkdirSync(join(directory, "orchard"));
  copyFileSync(empty, join(directory, "work.sqlite"));
  const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
  try {
    importThrough(path, store, bundle, { remap: [{ from: root, to: join(directory, "orchard") }] });
    return rowsOf(store.databaseHandle);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const path of IMPORT_PATHS) {
  // The bad text comes with the file, as the same build exported it.
  tryOnEveryColumn(`takes in its own file (${path})`, {
    open,
    run: ({ w }) => takenIn(path, exported(w), w.root),
  });
}
