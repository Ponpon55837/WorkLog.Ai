import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  initializeWorkIntelligenceDatabase,
  restoreDatabase,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { IMPORT_PATHS, importInputThrough } from "../helpers/import-paths.js";
import { copyOf17Database, export17, hashOutcomes, TIME_HASH_FACTS } from "../helpers/time-hash-fixture.js";

/*
 * B32 round 4, MF-B. The hashes 1.7.28 stored over times it spelled with an offset stay current on every path a 1.7
 * file reaches 1.8 by: the upgrade in place, a restore of a 1.7 backup (the staging file runs migration 57) and an
 * import of a 1.7 export, whole or streamed (each row's times are respelled in the import's row pipeline). The data is
 * what the real 1.7.28 build wrote.
 */

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const copy = copyOf17Database();
  directories.push(copy.directory);
  return { ...copy, backup: { directory: join(copy.directory, "backups") } };
}

function schemaVersion(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("SELECT max(version) AS v FROM schema_migrations").get() as { v: number }).v;
  } finally {
    db.close();
  }
}

// What 1.7.28 showed for the same file, read by generate.mjs: all four items hidden, nothing stale.
// Its Knowledge names a file a later Session changed, so its staleness reads its project (B32 round 7, M-2).
const AS_IN_1_7 = { visibleKinds: [], cleanupStale: [false], reviewStates: ["decision: open", "knowledge: open"] };

describe("hashes 1.7.28 stored over offset times (B32 MF-B)", () => {
  it("the fixture holds what the test needs: four hidden items, an open cleanup and an open review, schema 46", () => {
    const { databasePath } = fixture();
    expect(schemaVersion(databasePath)).toBe(46);
    expect(TIME_HASH_FACTS.hiddenKinds).toEqual(["decision", "knowledge", "metadata", "outstanding"]);
  });

  it("stay current when the store upgrades the file in place", () => {
    const { databasePath, backup } = fixture();
    const store = new WorkIntelligenceStore(databasePath, { backup });
    try {
      expect(hashOutcomes(store)).toEqual(AS_IN_1_7);
    } finally {
      store.close();
    }
  });

  it("stay current when a 1.7 backup is restored (the staging file runs migration 57)", () => {
    const { directory, databasePath: source, backup } = fixture();
    const databasePath = join(directory, "restored.sqlite");
    new WorkIntelligenceStore(databasePath, { backup }).close();
    const result = restoreDatabase({
      source,
      databasePath,
      // As the App's restore and `db:restore` call it.
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
      backupDirectory: backup.directory,
    });
    expect(result.schemaVersion).toBeGreaterThan(46);
    const store = new WorkIntelligenceStore(databasePath, { backup });
    try {
      expect(hashOutcomes(store)).toEqual(AS_IN_1_7);
    } finally {
      store.close();
    }
  });

  it.each(IMPORT_PATHS)("stay current when a 1.7 export with offset times is imported (%s)", (path) => {
    const { directory, backup } = fixture();
    const store = new WorkIntelligenceStore(join(directory, "imported.sqlite"), { backup });
    try {
      const bundle = export17(directory) as ProjectDataExport;
      const input = importInputThrough(path, bundle);
      const preview = store.previewProjectDataImport(input);
      expect(preview.instantsRewritten).toBeGreaterThan(0);
      const imported = store.importProjectData(input);
      expect(imported.outcome).toBe("project_data_imported");
      // The import makes a new project paused; tracking it shows what the user sees.
      for (const { id } of store.listProjects()) store.updateProject(id, { status: "tracked" });
      const outcomes = hashOutcomes(store);
      // An import resets every hide and snooze by design (project-data-transfer.ts, "Portable source identities..."),
      // so the Attention items are visible whatever the hashes say; the cleanup snapshot and the review are not reset.
      expect(outcomes.cleanupStale).toEqual(AS_IN_1_7.cleanupStale);
      expect(outcomes.reviewStates).toEqual(AS_IN_1_7.reviewStates);
    } finally {
      store.close();
    }
  });
});
