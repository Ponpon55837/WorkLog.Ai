import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

const INDEXES = [
  "idx_knowledge_project_status_updated_id",
  "idx_outstanding_items_project_status_id",
  "idx_knowledge_candidate_requests_processing",
];

function names(db: DatabaseSync): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
}

describe("candidate-context-indexes migration", () => {
  it("upgrades from schema 48 by creating indexes only, without moving data_revision", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 48);
      expect(names(db)).not.toEqual(expect.arrayContaining([INDEXES[0]]));
      const revision = () => db.prepare("SELECT data_revision AS value FROM change_revisions").get();
      const before = revision();
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");
      expect(names(db)).toEqual(expect.arrayContaining(INDEXES));
      expect(revision()).toEqual(before);
      expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 49").get()).toMatchObject({
        version: 49,
      });
      const stale = db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT 1 FROM knowledge_candidate_requests WHERE status = 'processing' AND started_at IS NOT NULL AND started_at <= ? LIMIT 1",
        )
        .all("2026-01-01") as Array<{ detail: string }>;
      expect(stale.map((row) => row.detail).join("\n")).toContain("idx_knowledge_candidate_requests_processing");
    } finally {
      db.close();
    }
  });
});
