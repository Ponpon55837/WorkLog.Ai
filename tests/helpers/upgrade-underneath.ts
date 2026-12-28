import { DatabaseSync } from "node:sqlite";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";

/**
 * What a newer build does to the file while this process has it open: a later schema version is recorded, and with
 * `breaking` every table has another name, so no read of this build can run.
 */
export function upgradeUnderneath(databasePath: string, breaking: boolean): void {
  const newer = new DatabaseSync(databasePath);
  try {
    newer.exec("BEGIN IMMEDIATE");
    newer
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
      .run(LATEST_SCHEMA_VERSION + 1, "synthetic_future", "2030-01-01T00:00:00.000Z");
    if (breaking) {
      const tables = newer
        .prepare(
          `SELECT name FROM pragma_table_list
           WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'`,
        )
        .all() as Array<{ name: string }>;
      for (const { name } of tables) newer.exec(`ALTER TABLE ${name} RENAME TO future_${name}`);
    }
    newer.exec("COMMIT");
  } finally {
    newer.close();
  }
}
