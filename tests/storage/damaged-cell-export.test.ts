import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { damageCell, DamagedWorlds } from "../helpers/damaged-cell.js";
import { exported, seeded, tryOnEveryColumn, type Rows } from "../helpers/damaged-cell-lifecycle.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { changesBetween, COUNTED, rowsOf } from "../helpers/row-changes.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

let worlds: DamagedWorlds;
const base = makeTemporaryDirectory("work-intelligence-damaged-");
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

tryOnEveryColumn("exports the project", {
  open,
  run: ({ w }) => rowsIn(exported(w)),
  // The reports say why an item is in review, so the file carries none where nobody can read the kept answer.
  follows: { "knowledge.review_json": ["knowledge review_json"] },
});

/** What an import works out: the report a review tells of, and the sources of a page, marked as not known in full. */
const WORKED_OUT = {
  "knowledge.review_json": ["knowledge review_json", "knowledge_feedback -"],
  "knowledge_pages.sections_json": ["knowledge_pages review_basis_json"],
  "sessions.changed_files_json": ["knowledge_pages review_basis_json"],
};

/** The records of an empty database that took the file in; taking it again changes none. */
function takenIn(path: (typeof IMPORT_PATHS)[number], bundle: ProjectDataExport, root: string): Rows {
  const directory = makeTemporaryDirectory("work-intelligence-damaged-");
  mkdirSync(join(directory, "orchard"));
  copyFileSync(empty, join(directory, "work.sqlite"));
  const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
  const take = () => {
    const remap = [{ from: root, to: join(directory, "orchard") }];
    importThrough(path, store, bundle, { remap, strategy: "newer-wins" });
    return rowsOf(store.databaseHandle);
  };
  try {
    const once = take();
    const moved = changesBetween(once, take()).filter((change) => !COUNTED.test(change));
    if (moved.length > 0) throw new Error(`The same file again changes ${moved.join(", ")}.`);
    return once;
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
    follows: WORKED_OUT,
  });
}

it.each(["knowledge_pages.sections_json", "sessions.changed_files_json"])(
  "takes the sources of a page as not known in full where %s cannot be read",
  (column) => {
    const sources = (damage: boolean) => {
      const { w, db } = open();
      if (damage) damageCell(db, column, "not JSON", "first");
      const pages = [...takenIn("bundle", exported(w), w.root).get("knowledge_pages")!.values()];
      return pages.map((page) => {
        const basis = JSON.parse(String(page.review_basis_json)) as { lack: boolean; unknown?: true };
        return basis.lack ? "lacks" : basis.unknown ? "unknown" : "known";
      });
    };
    expect(sources(false)).toEqual(["known", "known"]);
    expect(sources(true).sort()).toEqual(["known", "unknown"]);
  },
);
