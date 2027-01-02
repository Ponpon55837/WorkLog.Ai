import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { tryOnEveryColumn } from "../helpers/damaged-cell-lifecycle.js";
import { setProjectRoot } from "../helpers/project-rows.js";
import { copySample } from "../helpers/sample-copy.js";
import { rowsOf } from "../helpers/row-changes.js";

for (const version of [31, 46]) {
  const sample = fileURLToPath(new URL(`../fixtures/upgrade/schema-${version}.sqlite`, import.meta.url));
  tryOnEveryColumn(`upgrades the restored backup of schema ${version}`, {
    open: () => {
      const { databasePath, directory } = copySample(sample);
      const db = new DatabaseSync(databasePath);
      // The root is a folder of its own in every copy.
      const projects = db.prepare("SELECT id FROM projects").all() as Array<{ id: string }>;
      for (const [at, { id }] of projects.entries()) setProjectRoot(db, `/orchard/${at}`, { id });
      return { db, databasePath, restored: join(directory, "work-intelligence.sqlite"), done: () => db.close() };
    },
    run: ({ db, databasePath, restored }) => {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      restoreDatabase({
        source: databasePath,
        databasePath: restored,
        upgradeAllowedAt: databaseName(restored),
        initializeStaging: (staging) => initializeWorkIntelligenceDatabase(staging, ":memory:"),
      });
      const after = new DatabaseSync(restored);
      try {
        return rowsOf(after);
      } finally {
        after.close();
      }
    },
  });
}
