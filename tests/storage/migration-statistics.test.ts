import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { LAST_RELEASED_SCHEMA_VERSION } from "../helpers/schema-versions.js";

// A 1.7 file that went through Database maintenance carries `sqlite_stat1` (maintenance runs ANALYZE). An index a 1.8
// migration creates has no row there until the next maintenance, and the planner then weighs it against indexes that
// do: with each page's versions counted as one, the version list read the table rows behind the non-covering
// (page_id, version) index instead of its covering index (versions red team M1). The upgrade analyzes what it creates.
const SAMPLE = resolve(import.meta.dirname, `../fixtures/upgrade/schema-${LAST_RELEASED_SCHEMA_VERSION}.sqlite`);
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function upgradedSample(options: { analyzedBefore: boolean }): string {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-migration-statistics-"));
  roots.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  copyFileSync(SAMPLE, databasePath);
  if (options.analyzedBefore) {
    const db = new DatabaseSync(databasePath);
    db.exec("ANALYZE");
    db.close();
  }
  new WorkIntelligenceStore(databasePath, { backup: { directory: join(root, "backups") } }).close();
  return databasePath;
}

function indexesWithStatistics(db: DatabaseSync): string[] {
  return (
    db.prepare("SELECT DISTINCT idx FROM sqlite_stat1 WHERE idx IS NOT NULL ORDER BY idx").all() as Array<{
      idx: string;
    }>
  ).map((row) => row.idx);
}

function hasStatisticsTable(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'").get() !== undefined;
}

describe("statistics for the indexes an upgrade creates", () => {
  it("gives every index the statistics a full ANALYZE would when the file had statistics", () => {
    const db = new DatabaseSync(upgradedSample({ analyzedBefore: true }));
    try {
      const upgraded = indexesWithStatistics(db);
      db.exec("ANALYZE");
      const missing = indexesWithStatistics(db).filter((name) => !upgraded.includes(name));
      expect(missing).toEqual([]);
      expect(upgraded).toContain("idx_knowledge_page_versions_list");
    } finally {
      db.close();
    }
  });

  it("adds no statistics to a file that had none", () => {
    const db = new DatabaseSync(upgradedSample({ analyzedBefore: false }), { readOnly: true });
    try {
      expect(hasStatisticsTable(db)).toBe(false);
    } finally {
      db.close();
    }
  });
});
