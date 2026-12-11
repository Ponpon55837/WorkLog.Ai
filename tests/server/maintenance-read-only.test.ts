import { chmodSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { WorkIntelligenceStore } from "@work-intelligence/storage";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { backupDatabase } from "../../packages/storage/src/backup.js";
import { maintainForApp } from "../../apps/server/src/database-maintenance-app.js";
import { lockTestFolder, removeLockTestFolder, withoutWriteAccessTo } from "../helpers/without-write-access.js";

// Rule W for the maintenance lock, as the App reports it (#659 card G): a database this user cannot write is answered
// `read-only`, not `invalid` ("not a Work Intelligence database") nor `failed` ("the backup made before it is still in
// the backup folder"), and no backup was made.
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) removeLockTestFolder(folder);
});

it.each(["WAL", "DELETE"] as const)(
  "the App's maintenance of a %s database this user cannot write answers read-only and leaves the backups",
  async (journal) => {
    const root = lockTestFolder("wi-maintain-read-only-");
    folders.push(root);
    const databasePath = join(root, "work-intelligence.sqlite");
    const directory = join(root, "backups");
    new WorkIntelligenceStore(databasePath, { backup: { directory } }).close();
    const db = new DatabaseSync(databasePath);
    db.exec(`PRAGMA journal_mode = ${journal}`);
    mkdirSync(directory, { recursive: true });
    for (const second of [1, 2, 3]) {
      backupDatabase(db, databasePath, { directory, now: new Date(Date.UTC(2020, 0, 1, 0, 0, second)) });
    }
    db.close();
    chmodSync(directory, 0o777);
    for (const name of readdirSync(directory)) chmodSync(join(directory, name), 0o666);
    const before = readdirSync(directory).sort();

    const results = await withoutWriteAccessTo(root, [databasePath], async () => {
      const answers = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        answers.push(await maintainForApp({ mode: "maintain", databasePath, backupDirectory: directory }));
      }
      return answers;
    });

    expect(results).toEqual(Array.from({ length: 3 }, () => ({ mode: "maintain", status: "read-only" })));
    expect(readdirSync(directory).sort()).toEqual(before);
  },
);
