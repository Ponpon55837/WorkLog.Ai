import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { NAMED_READ_INDEXES, indexDefinition } from "../../packages/storage/src/database-schema.js";
import { schemaMigrationSql } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";

const INDEXES = ["idx_sessions_project_voided_completed", "idx_sessions_long_completed"] as const;

describe("the Session time indexes of migration 79", () => {
  // The migration's text is frozen; the open-time check restores a listed index that differs, so only the SQL itself
  // shows whether an upgrade makes what the reads name.
  it("are made by the migration's own SQL in the current definitions", () => {
    const store = new WorkIntelligenceStore(":memory:");
    const db = (store as unknown as { db: DatabaseSync }).db;
    undoSchemaMigration(db, 79);
    db.exec(schemaMigrationSql(79, db)!);
    const stored = (name: string) => {
      const row = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = ?").get(name) as
        { sql: string } | undefined;
      return row && indexDefinition(row.sql);
    };

    for (const name of INDEXES) expect(stored(name)).toBe(indexDefinition(NAMED_READ_INDEXES[name].sql));
    store.close();
  });
});
