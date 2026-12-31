import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll } from "vitest";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { backupDatabase, restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { maintainDatabase, repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { DamagedWorlds } from "../helpers/damaged-cell.js";
import { MAINTAIN, REDACT, REPAIR, RESTORE } from "../helpers/damaged-cell-known.js";
import { onFile, seeded, tryOnEveryColumn, type KnownColumns } from "../helpers/damaged-cell-lifecycle.js";

let worlds: DamagedWorlds;
beforeAll(() => {
  worlds = new DamagedWorlds();
});
afterAll(() => worlds.close());
const open = seeded(() => worlds);

const run = (path: string, sql: string) => {
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
};
const FIRST = "WHERE rowid = (SELECT MIN(rowid) FROM sessions)";

const WORK: ReadonlyArray<
  readonly [title: string, work: (databasePath: string, directory: string) => void, known: KnownColumns]
> = [
  [
    "runs the maintenance",
    (databasePath, directory) => maintainDatabase({ databasePath, backup: { directory: join(directory, "backups") } }),
    MAINTAIN,
  ],
  [
    "masks a secret that was stored",
    (databasePath, directory) => {
      run(databasePath, `UPDATE sessions SET title = 'key ghp_${"D".repeat(36)}' ${FIRST}`);
      redactDatabase({ databasePath, apply: true, backup: { directory: join(directory, "backups") } });
    },
    REDACT,
  ],
  [
    "repairs a stored time",
    (databasePath, directory) => {
      run(databasePath, `DROP TRIGGER trg_instant_sessions_update; UPDATE sessions SET completed_at = 'noon' ${FIRST}`);
      repairStoredTimes({
        databasePath,
        readings: [{ read: "noon", as: "2026-01-02T03:04:05Z" }],
        backup: { directory: join(directory, "backups") },
      });
    },
    REPAIR,
  ],
  [
    "restores a backup",
    (databasePath, directory) => {
      const db = new DatabaseSync(databasePath);
      const { created } = backupDatabase(db, databasePath, { directory: join(directory, "backups") });
      db.close();
      restoreDatabase({
        source: join(directory, "backups", created.fileName),
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging: (staging) => initializeWorkIntelligenceDatabase(staging, ":memory:"),
      });
    },
    RESTORE,
  ],
];

for (const [title, work, known] of WORK) {
  tryOnEveryColumn(title, { open, run: ({ db }) => onFile(db, work, (path) => new DatabaseSync(path)) }, known);
}
