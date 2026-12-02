import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

const ADDED = [
  ["session_decisions", "retired_at"],
  ["knowledge_feedback", "reversed_at"],
  ["session_links", "removed_at"],
  ["session_links", "changed_at"],
] as const;

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).some(
    (entry) => entry.name === column,
  );
}

describe("kept-record-states migration", () => {
  it("upgrades from schema 47 by adding nullable columns only, without moving data_revision", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 47);
      for (const [table, column] of ADDED) expect(hasColumn(db, table, column)).toBe(false);
      const revision = () => db.prepare("SELECT data_revision AS value FROM change_revisions").get();
      const before = revision();
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");
      for (const [table, column] of ADDED) expect(hasColumn(db, table, column)).toBe(true);
      expect(revision()).toEqual(before);
      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 48").get()).toEqual({
        name: "kept-record-states",
      });
    } finally {
      db.close();
    }
  });
});
