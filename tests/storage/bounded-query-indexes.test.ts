import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

const INDEXES = [
  "idx_sessions_project_completed_id",
  "idx_sessions_project_created_id",
  "idx_sessions_project_voided_completed",
  "idx_sessions_created_id",
];

function names(db: DatabaseSync): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
}

describe("bounded-query-indexes migration", () => {
  it("upgrades from schema 46 by creating indexes only, without moving data_revision or a row", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 46);
      expect(names(db)).not.toContain(INDEXES[0]);
      const revision = () => db.prepare("SELECT data_revision AS value FROM change_revisions").get();
      const before = revision();
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");
      expect(names(db)).toEqual(expect.arrayContaining(INDEXES));
      expect(revision()).toEqual(before);
      expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 47").get()).toMatchObject({
        version: 47,
      });
    } finally {
      db.close();
    }
  });
});
