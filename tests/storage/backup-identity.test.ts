import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import {
  acquireMaintenanceLock,
  initializeWorkIntelligenceDatabase,
} from "../../packages/storage/src/database-initialization.js";

const FIXTURE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const LOCK_BYTE = 2 ** 30;
/** A statement the upgrade runs first after its backup. */
const AFTER_BACKUP = "CREATE TABLE IF NOT EXISTS sessions";
const directories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function oldFile() {
  const root = mkdtempSync(join(tmpdir(), "backup-identity-"));
  directories.push(root);
  const databasePath = join(root, "work.sqlite");
  copyFileSync(FIXTURE, databasePath);
  return { databasePath, directory: join(root, "backups") };
}

type Old = ReturnType<typeof oldFile>;

/** Calls `at` on this connection when the upgrade reaches its first statement after the backup. */
function atAfterBackup(db: DatabaseSync, at: () => void): void {
  const exec = db.exec.bind(db);
  db.exec = (sql: string) => {
    if (sql.includes(AFTER_BACKUP)) at();
    exec(sql);
  };
}

/** An upgrade whose first statement after its backup fails; answers with the backups then in the folder. */
function failedUpgrade({ databasePath, directory }: Old): string[] {
  const db = openDatabaseConnection(databasePath);
  atAfterBackup(db, () => {
    throw new Error("injected migration failure");
  });
  try {
    expect(() => initializeWorkIntelligenceDatabase(db, databasePath, { directory })).toThrow(
      expect.objectContaining({ code: "DATABASE_MIGRATION_FAILED" }),
    );
  } finally {
    db.close();
  }
  return readdirSync(directory).sort();
}

const edit = ({ databasePath }: Old, sql: string) => {
  const db = new DatabaseSync(databasePath);
  db.exec(sql);
  db.close();
};

const contents = (directory: string) =>
  readdirSync(directory)
    .sort()
    .map((name) => [name, readFileSync(join(directory, name)).toString("base64")]);

describe("an upgrade uses the backup of the same state again (#676)", () => {
  it.each(["WAL", "DELETE"])("writes one backup for any number of attempts on an unchanged file (%s)", (mode) => {
    const old = oldFile();
    edit(old, `PRAGMA journal_mode = ${mode}`);
    const first = failedUpgrade(old);
    expect(first).toHaveLength(1);
    const before = contents(old.directory);
    const { mtimeMs } = statSync(join(old.directory, first[0]!));
    expect(failedUpgrade(old)).toEqual(first);
    expect(failedUpgrade(old)).toEqual(first);
    expect(contents(old.directory)).toEqual(before);
    expect(statSync(join(old.directory, first[0]!)).mtimeMs).toBe(mtimeMs);
  });

  it("keeps one backup where the state cannot be named, by comparing the finished copy", () => {
    const old = oldFile();
    vi.spyOn(DatabaseSync.prototype, "serialize").mockImplementation(() => {
      throw new RangeError("too large to hand over");
    });
    const first = failedUpgrade(old);
    expect(first).toHaveLength(1);
    const before = contents(old.directory);
    expect(failedUpgrade(old)).toEqual(first);
    expect(contents(old.directory)).toEqual(before);
    edit(old, "UPDATE projects SET name = 'changed'");
    expect(failedUpgrade(old)).toHaveLength(2);
  });

  it("writes another when only the WAL holds the change", () => {
    const old = oldFile();
    edit(old, "PRAGMA journal_mode = WAL");
    const reader = new DatabaseSync(old.databasePath, { readOnly: true });
    try {
      reader.exec("BEGIN");
      reader.prepare("SELECT count(*) FROM projects").get();
      edit(old, "UPDATE projects SET name = 'one'");
      expect(failedUpgrade(old)).toHaveLength(1);
      edit(old, "UPDATE projects SET name = 'two'");
      expect(failedUpgrade(old)).toHaveLength(2);
    } finally {
      reader.close();
    }
  });

  it("writes another when a stored letter of the backup changed, which quick_check cannot see", () => {
    const old = oldFile();
    const [name] = failedUpgrade(old);
    const file = join(old.directory, name!);
    const bytes = readFileSync(file);
    const at = bytes.lastIndexOf("Synthetic alpha");
    bytes[at] = bytes[at]! ^ 1;
    writeFileSync(file, bytes);
    const damaged = new DatabaseSync(file, { readOnly: true });
    expect(damaged.prepare("PRAGMA quick_check").get()).toEqual({ quick_check: "ok" });
    damaged.close();
    expect(failedUpgrade(old)).toHaveLength(2);
  });

  it("keeps two after the upgrade commits, one of them the backup it used", () => {
    const old = oldFile();
    const [first] = failedUpgrade(old);
    edit(old, "UPDATE projects SET name = 'one'");
    failedUpgrade(old);
    edit(old, "UPDATE projects SET name = 'two'");
    expect(failedUpgrade(old)).toHaveLength(3);
    // Back to the first state, whose backup is the oldest: it is the one used and it stays.
    copyFileSync(FIXTURE, old.databasePath);
    const upgraded = openDatabaseConnection(old.databasePath);
    initializeWorkIntelligenceDatabase(upgraded, old.databasePath, { directory: old.directory });
    upgraded.close();
    const kept = readdirSync(old.directory);
    expect(kept).toHaveLength(2);
    expect(kept).toContain(first);
  });

  /*
   * Past 1 GiB the file has the lock-byte page, which another handle cannot read on Windows while the lock is held. Runs
   * on the Windows check (and with WI_LARGE_DATABASE=1): about 2.2 GiB of temporary disk and 1.1 GiB of memory.
   */
  it.runIf(process.platform === "win32" || process.env.WI_LARGE_DATABASE === "1")(
    "names the state of a file past the lock-byte page",
    () => {
      const old = oldFile();
      const db = new DatabaseSync(old.databasePath);
      db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; CREATE TABLE padding (x)");
      const pad = db.prepare("INSERT INTO padding VALUES (zeroblob(?))");
      for (let part = 0; part < 5; part += 1) pad.run(210 * 2 ** 20);
      db.exec("PRAGMA journal_mode = DELETE");
      db.close();
      expect(statSync(old.databasePath).size).toBeGreaterThan(LOCK_BYTE);
      const first = failedUpgrade(old);
      expect(statSync(join(old.directory, first[0]!)).size % 4096, "the seal").toBeGreaterThan(0);
      expect(failedUpgrade(old)).toEqual(first);
    },
    300_000,
  );
});

/**
 * Opening and closing the live file by any other handle drops every POSIX lock this process holds on it (fcntl(2)), so
 * another program then writes under the upgrade and what it saved is lost, or the file is damaged. Asked from another
 * process after the backup: it goes red if anything on the way there does that.
 */
describe("the upgrade keeps its lock on the live file while it backs it up", () => {
  const write = (databasePath: string) =>
    spawnSync(
      process.execPath,
      [
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
         const db = new DatabaseSync(process.argv[1], { timeout: 0 });
         try {
           // Takes the lock on the file itself, which in WAL a plain write does not ask for.
           db.exec("PRAGMA locking_mode = EXCLUSIVE");
           db.exec("UPDATE projects SET name = 'written by another program'");
           console.log("committed");
         } catch (error) {
           console.log(error.message);
         }
         db.close();`,
        databasePath,
      ],
      { encoding: "utf8" },
    ).stdout.trim();

  it.each([
    ["DELETE", false],
    ["WAL", false],
    ["DELETE", true],
    ["WAL", true],
  ])("another process is refused (%s, exclusive: %s)", (mode, exclusive) => {
    const old = oldFile();
    edit(old, `PRAGMA journal_mode = ${mode}`);
    const db = openDatabaseConnection(old.databasePath);
    if (exclusive) acquireMaintenanceLock(db, (error) => error as Error);
    let answer: string | undefined;
    atAfterBackup(db, () => {
      answer = write(old.databasePath);
    });
    initializeWorkIntelligenceDatabase(db, old.databasePath, { directory: old.directory });
    db.close();
    expect(answer).toBe("database is locked");
  });
});

describe("two processes upgrading the same file at once", () => {
  it("both finish, with one backup of the state they started from", async () => {
    const old = oldFile();
    const initialization = new URL("../../packages/storage/dist/database-initialization.js", import.meta.url).href;
    const connection = new URL("../../packages/storage/dist/database-connection.js", import.meta.url).href;
    const source = `
      const { openDatabaseConnection } = await import(${JSON.stringify(connection)});
      const { initializeWorkIntelligenceDatabase } = await import(${JSON.stringify(initialization)});
      const db = openDatabaseConnection(process.argv[1]);
      initializeWorkIntelligenceDatabase(db, process.argv[1], { directory: process.argv[2] });
      db.close();`;
    const run = () =>
      new Promise<{ code: number | null; error: string }>((resolve) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", source, old.databasePath, old.directory]);
        let error = "";
        child.stderr.on("data", (chunk) => (error += String(chunk)));
        child.on("close", (code) => resolve({ code, error }));
      });
    expect(await Promise.all([run(), run()])).toEqual([
      { code: 0, error: "" },
      { code: 0, error: "" },
    ]);
    expect(readdirSync(old.directory)).toHaveLength(1);
    const db = new DatabaseSync(old.databasePath, { readOnly: true });
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    db.close();
  });
});
