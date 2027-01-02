import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { maintainDatabase, repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { isDatabaseBusyError } from "../../packages/storage/src/sqlite-errors.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * #677 joins the connection factory at one place (S/redesign/advice-672-preflight.md §2, §4.2 point 7; red team 672e
 * L2): the first line of a writable open, before the connection exists and so before the page cache setting, the one
 * setting that reads the schema and would apply a hot journal, is a read-only look that refuses a file with an
 * unfinished change (SQLite's 776) with `DATABASE_NEEDS_RECOVERY`. So every writer that opens through the factory stops
 * without writing: the store, maintenance, stored-time repair, redaction `--apply`, and the restore's look for an outside
 * connection and safety-backup writer (both `openDatabaseConnection(path, { busyTimeoutMs: 0 })`, which the restore
 * classifies by rule V2: only a lock counts as "in use", a hot journal is a damaged file kept whole). Each of them wraps the factory in a catch; one that rewrote
 * every error would tell the user to check permissions or stop the server instead of recovering. A restore keeps an
 * unreadable database whole under another name instead. The hot journal is real, left by a writer killed
 * mid-transaction; the factory is the real one.
 */

const NEEDS_RECOVERY = "DATABASE_NEEDS_RECOVERY";
const UNFINISHED_CHANGE = "資料庫旁有一筆沒有完成的變更";

const temporary = makeTemporaryDirectory("wi-unfinished-");
const backupDirectory = join(temporary, "backups");
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

let counter = 0;
function freshPath(): string {
  counter += 1;
  return join(temporary, `w${counter}.sqlite`);
}

/** A Work Intelligence database in rollback-journal mode, rewritten by a writer killed mid-transaction. */
function databaseWithHotJournal(): string {
  const path = freshPath();
  new WorkIntelligenceStore(path, { backup: { directory: backupDirectory } }).close();
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = DELETE; CREATE TABLE filler (a INTEGER PRIMARY KEY, b BLOB);");
  const insert = db.prepare("INSERT INTO filler (b) VALUES (randomblob(4000))");
  db.exec("BEGIN");
  for (let i = 0; i < 200; i += 1) insert.run();
  db.exec("COMMIT");
  db.close();
  spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { DatabaseSync } from "node:sqlite";
       const db = new DatabaseSync(process.argv[1]);
       db.exec("PRAGMA cache_size = 10; BEGIN; UPDATE filler SET b = randomblob(4000);");
       process.kill(process.pid, "SIGKILL");`,
      path,
    ],
    { stdio: "inherit" },
  );
  expect(existsSync(`${path}-journal`)).toBe(true);
  return path;
}

/** The database file and its rollback journal, as bytes. */
function bytesOf(path: string): Buffer[] {
  return ["", "-journal"].map((suffix) => readFileSync(`${path}${suffix}`));
}

function answerOf(run: () => unknown): { name: string; code: unknown; message: string } {
  try {
    run();
  } catch (error) {
    const { name, message } = error as Error;
    return { name, code: (error as { code?: unknown }).code, message };
  }
  throw new Error("expected the command to stop");
}

let restoreSource: string | undefined;
function source(): string {
  if (restoreSource === undefined) {
    restoreSource = freshPath();
    new WorkIntelligenceStore(restoreSource, { backup: { directory: backupDirectory } }).close();
  }
  return restoreSource;
}

const commands: ReadonlyArray<readonly [string, (path: string) => unknown]> = [
  ["maintenance", (path) => maintainDatabase({ databasePath: path, backup: { directory: backupDirectory } })],
  [
    "stored-time repair",
    (path) => repairStoredTimes({ databasePath: path, readings: [], backup: { directory: backupDirectory } }),
  ],
  [
    "redaction --apply",
    (path) => redactDatabase({ databasePath: path, apply: true, backup: { directory: backupDirectory } }),
  ],
  [
    "the restore's in-use probe and safety-backup open, which only a lock makes in use",
    (path) => {
      try {
        return openDatabaseConnection(path, { busyTimeoutMs: 0, backupDirectory });
      } catch (error) {
        expect(isDatabaseBusyError(error)).toBe(false);
        throw error;
      }
    },
  ],
];

describe("an unfinished change the connection factory refuses", () => {
  it("stops the store with the factory's answer", () => {
    const path = databaseWithHotJournal();
    const before = bytesOf(path);
    const answer = answerOf(() => new WorkIntelligenceStore(path, { backup: { directory: backupDirectory } }));
    expect(answer).toMatchObject({ name: "DatabaseInitializationError", code: NEEDS_RECOVERY });
    expect(answer.message.startsWith(UNFINISHED_CHANGE)).toBe(true);
    expect(bytesOf(path)).toEqual(before);
  });

  for (const [name, run] of commands)
    it(`stops ${name} with the same answer as the store, the file and the journal untouched`, () => {
      const path = databaseWithHotJournal();
      const before = bytesOf(path);
      const answer = answerOf(() => run(path));
      expect(answer).toMatchObject({ name: "DatabaseInitializationError", code: NEEDS_RECOVERY });
      expect(answer.message.startsWith(UNFINISHED_CHANGE)).toBe(true);
      expect(bytesOf(path)).toEqual(before);
    });

  it("a restore keeps the file and its journal whole under another name, byte for byte", () => {
    const path = databaseWithHotJournal();
    const before = bytesOf(path);
    const result = restoreDatabase({
      source: source(),
      databasePath: path,
      upgradeAllowedAt: databaseName(path),
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
      backup: { directory: backupDirectory },
    });
    expect(result.previousKeptAs).toBeDefined();
    expect(result.safetyBackup).toBeUndefined();
    const kept = join(dirname(path), result.previousKeptAs!);
    expect(bytesOf(kept)).toEqual(before);
    expect(existsSync(`${path}-journal`)).toBe(false);
    expect(
      readdirSync(dirname(path)).filter((entry) => entry.startsWith(".wi-") || entry.includes(".restoring")),
    ).toEqual([]);
  });

  it("keeps the answers the catches do know: a file SQLite cannot open is a permission question", () => {
    // A folder at the database's name: it exists, and SQLite cannot open it (SQLITE_CANTOPEN).
    const path = freshPath();
    mkdirSync(path);
    expect(answerOf(() => maintainDatabase({ databasePath: path }))).toMatchObject({
      code: "DATABASE_INVALID",
      message: "無法開啟資料庫；檢查檔案權限後再試。",
    });
    expect(answerOf(() => redactDatabase({ databasePath: path, apply: true }))).toMatchObject({
      code: "DATABASE_INVALID",
      message: "無法開啟資料庫；敏感資料整理沒有執行。",
    });
  });
});
