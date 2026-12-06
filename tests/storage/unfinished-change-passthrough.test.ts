import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { DatabaseInitializationErrorCode } from "../../packages/storage/src/database-connection.js";

/*
 * #672 seventh round (S/redesign/redteam-672f.md, M1). #677 joins the connection factory at one place: before a writable
 * connection exists, a read-only look refuses a file with an unfinished change (a hot rollback journal, SQLite's 776)
 * with `DATABASE_NEEDS_RECOVERY`. The maintenance, stored-time repair, redaction and restore opens each wrap the factory
 * in a catch; one that rewrote every error would tell the user to check permissions or stop the server instead of
 * recovering. The look is simulated here as #677 writes it (S/rt672f/p/integrated-factory.js.txt), because on this
 * branch alone a writable open rolls the journal back; the hot journal is real, left by a writer killed mid-transaction.
 */

const NEEDS_RECOVERY = "DATABASE_NEEDS_RECOVERY" as string as DatabaseInitializationErrorCode;
const NEEDS_RECOVERY_MESSAGE = "資料庫有一筆沒有完成的變更（模擬 #677 的訊息）。";
const SQLITE_READONLY_ROLLBACK = 776;

vi.mock("../../packages/storage/src/database-connection.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/storage/src/database-connection.js")>();
  const lookForUnfinishedChange = (path: string): void => {
    let reader: DatabaseSync | undefined;
    try {
      reader = actual.openDatabaseConnection(path, { readOnly: true });
      reader.prepare("PRAGMA schema_version").get();
    } catch (error) {
      if ((error as { errcode?: unknown }).errcode === SQLITE_READONLY_ROLLBACK) {
        throw new actual.DatabaseInitializationError(NEEDS_RECOVERY, NEEDS_RECOVERY_MESSAGE);
      }
    } finally {
      reader?.close();
    }
  };
  return {
    ...actual,
    openDatabaseConnection: (path: string, options: Parameters<typeof actual.openDatabaseConnection>[1] = {}) => {
      if (options.readOnly !== true && path !== ":memory:") lookForUnfinishedChange(path);
      return actual.openDatabaseConnection(path, options);
    },
  };
});

const { WorkIntelligenceStore } = await import("../../packages/storage/src/store.js");
const { maintainDatabase, repairStoredTimes } = await import("../../packages/storage/src/database-maintenance.js");
const { redactDatabase } = await import("../../packages/storage/src/database-redaction.js");
const { restoreDatabase } = await import("../../packages/storage/src/backup.js");
const { initializeWorkIntelligenceDatabase } = await import("../../packages/storage/src/database-initialization.js");

const temporary = mkdtempSync(join(tmpdir(), "wi-unfinished-"));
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
    "restore",
    (path) =>
      restoreDatabase({
        source: source(),
        databasePath: path,
        initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
        backupDirectory,
      }),
  ],
];

describe("an unfinished change the connection factory refuses", () => {
  it("stops the store with the factory's answer", () => {
    const path = databaseWithHotJournal();
    const journal = readFileSync(`${path}-journal`);
    expect(answerOf(() => new WorkIntelligenceStore(path, { backup: { directory: backupDirectory } }))).toEqual({
      name: "DatabaseInitializationError",
      code: NEEDS_RECOVERY,
      message: NEEDS_RECOVERY_MESSAGE,
    });
    expect(readFileSync(`${path}-journal`).equals(journal)).toBe(true);
  });

  for (const [name, run] of commands)
    it(`stops ${name} with the same answer as the store, journal untouched`, () => {
      const path = databaseWithHotJournal();
      const journal = readFileSync(`${path}-journal`);
      const answer = answerOf(() => run(path));
      expect(answer).toEqual({
        name: "DatabaseInitializationError",
        code: NEEDS_RECOVERY,
        message: NEEDS_RECOVERY_MESSAGE,
      });
      expect(readFileSync(`${path}-journal`).equals(journal)).toBe(true);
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
