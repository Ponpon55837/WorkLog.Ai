import { DatabaseSync } from "node:sqlite";
import type { VersionedTable } from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";

/** A database with one row in a table and no rule but the stamps': any value can be written. */
export function oneRow(table: VersionedTable): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
  const triggers = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? AND name NOT LIKE 'trg_stamp_%' AND name NOT LIKE 'trg_queue_%'",
    )
    .all(table) as Array<{ name: string }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER ${name}`);
  const columns = (
    db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number; dflt_value: unknown }>
  ).filter(({ name, notnull, dflt_value }) => name !== "id" && notnull === 1 && dflt_value === null);
  db.exec(
    `INSERT INTO ${table} (id${columns.map(({ name }) => `, ${name}`).join("")}) VALUES ('row'${", 'a'".repeat(columns.length)})`,
  );
  return db;
}
