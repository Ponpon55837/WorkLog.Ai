// A file's reading writes some stored values another way (`importedForm`). A row that is only spelled in an old way is
// the row its file holds: whatever an older version stored, two computers with one content ask nothing and write nothing.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { newVersionAuthor } from "../../packages/storage/src/row-versions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { exportOf17 } from "../helpers/export-of-17.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { OLD_TIMES, OLD_VALUES } from "../helpers/old-values.js";
import { copySample } from "../helpers/sample-copy.js";
import { play, random } from "./rt-p4-core/fuzz.js";
import { cleanup } from "./rt-p4-core/world.js";

const SAMPLE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const OF_17 = { ...OLD_VALUES, ...OLD_TIMES };
const STRATEGIES = ["merge", "newer-wins"] as const;
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
afterAll(cleanup);

interface Computer {
  store: WorkIntelligenceStore;
  /** The file 1.7 wrote of the same database before the upgrade. */
  before: ProjectDataExport;
  roots: ReadonlyMap<string, string>;
}

/** A computer that upgrades the released database with these old values in it. */
function upgraded(statements: readonly string[]): Computer {
  const { databasePath, roots } = copySample(SAMPLE);
  const old = new DatabaseSync(databasePath);
  for (const statement of statements) expect(old.prepare(statement).run().changes).toBeGreaterThan(0);
  const before = exportOf17(old);
  old.close();
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  store.databaseHandle.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
  return { store, before, roots };
}

const fileOf = ({ store }: Computer) => store.exportProjectData(everyProject(store));

/** What `to` asks about and writes when it takes `bundle`, a file of `from`. */
function taken(to: Computer, from: Computer, bundle: ProjectDataExport, path: ImportPath = "bundle") {
  const remap = [...from.roots].map(([recorded, root]) => ({ from: root, to: to.roots.get(recorded)! }));
  return STRATEGIES.map((strategy) => {
    const rows = fileOf(to).tables;
    const preview = to.store.previewProjectDataImport(importInputThrough(path, bundle, { remap, strategy }));
    const result = to.store.importProjectData(importInputThrough(path, bundle, { remap, strategy }));
    expect(fileOf(to).tables).toEqual(rows);
    return {
      asks: [...new Set(preview.conflictDetails.map(({ table, category }) => `${table}:${category}`))],
      saysItWrites: preview.writesData,
      wrote: result.changed,
    };
  });
}
const NOTHING = STRATEGIES.map(() => ({ asks: [], saysItWrites: false, wrote: false }));

describe("two computers that upgraded one database", () => {
  describe.each(Object.entries(OF_17))("with %s", (_name, statement) => {
    it.each(IMPORT_PATHS)("take each other's file and change nothing (%s)", (path) => {
      const [here, there] = [upgraded([statement]), upgraded([statement])];
      expect(taken(here, there, fileOf(there), path)).toEqual(NOTHING);
    });

    it.each(IMPORT_PATHS)("take the file 1.7 wrote and change nothing (%s)", (path) => {
      const [here, there] = [upgraded([statement]), upgraded([statement])];
      expect(taken(here, there, there.before, path)).toEqual(NOTHING);
    });
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])("with old values in any rows: seed %i", (seed) => {
    const r = random(seed);
    const statements = Object.values(OF_17).flatMap((statement) =>
      r(2) ? [`${statement} WHERE rowid % 3 <> ${r(3)}`] : [],
    );
    const [here, there] = [upgraded(statements), upgraded(statements)];
    expect(taken(here, there, fileOf(there))).toEqual(NOTHING);
    expect(taken(here, there, there.before)).toEqual(NOTHING);
  });
});

describe("whole projects that began with old values", () => {
  it.each([2, 3])(
    "%i computers: no copy is asked about for how it is spelled",
    (computers) => {
      const found = Array.from({ length: 12 }, (_, seed) => play(seed + 1, { computers, steps: 25, old: true }).found);
      expect(found.flat().filter(({ kind }) => kind === "相同仍問")).toEqual([]);
    },
    300_000,
  );
});
