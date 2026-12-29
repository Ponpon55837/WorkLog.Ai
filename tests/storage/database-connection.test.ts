import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  openDatabaseConnection,
  openWriteLock,
  WAL_SIZE_LIMIT_BYTES,
} from "../../packages/storage/src/database-connection.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { databaseFileUri } from "../../packages/storage/src/database-open.js";

/*
 * #672 sixth round (S/redesign/advice-672-preflight.md): what a connection does to the file is the factory's shape,
 * not the caller's luck. `openDatabaseConnection` never creates a database file; `openWriteLock` takes the write lock
 * and runs nothing before it, so its open neither waits on another process's exclusive lock nor touches a hot journal.
 * The lock holders and the interrupted writer are real child processes.
 */

const temporary = mkdtempSync(join(tmpdir(), "wi-connection-"));
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

let counter = 0;
function freshDirectory(): string {
  counter += 1;
  const directory = join(temporary, `d${counter}`);
  rmSync(directory, { recursive: true, force: true });
  return mkdtempSync(directory);
}

/** A rollback-journal database of 200 rows, 4000 bytes each, so an interrupted rewrite spills into the file. */
function rollbackJournalDatabase(path: string): void {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = DELETE; CREATE TABLE t (a INTEGER PRIMARY KEY, b BLOB);");
  const insert = db.prepare("INSERT INTO t (b) VALUES (randomblob(4000))");
  db.exec("BEGIN");
  for (let i = 0; i < 200; i += 1) insert.run();
  db.exec("COMMIT");
  db.close();
}

function rows(path: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return JSON.stringify(db.prepare("SELECT a, hex(b) AS h FROM t ORDER BY a").all());
  } finally {
    db.close();
  }
}

const HOLDER = `
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[1]);
db.exec("BEGIN EXCLUSIVE; UPDATE t SET b = b;");
process.stdout.write("locked\\n");
process.stdin.once("data", () => { db.exec("COMMIT"); db.close(); process.exit(0); });
`;

/** Holds the file's exclusive lock until the returned function is called: no timing, so a slow runner cannot reorder. */
async function holdExclusive(path: string): Promise<() => void> {
  const child = spawn(process.execPath, ["--input-type=module", "-e", HOLDER, path], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.stdout!.once("data", () => resolve());
  });
  return () => child.stdin!.write("release\n");
}

/** Rewrites every row with a small page cache and is killed mid-transaction: the file is changed, the journal hot. */
function leaveHotJournal(path: string): void {
  spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { DatabaseSync } from "node:sqlite";
       const db = new DatabaseSync(process.argv[1]);
       db.exec("PRAGMA cache_size = 10; BEGIN; UPDATE t SET b = randomblob(4000);");
       process.kill(process.pid, "SIGKILL");`,
      path,
    ],
    { stdio: "inherit" },
  );
  expect(existsSync(`${path}-journal`)).toBe(true);
}

describe("databaseFileUri", () => {
  it("writes a POSIX path (Linux, macOS) as a file URI with every segment encoded", () => {
    expect(databaseFileUri("/var/data/work.sqlite", "rw", posix)).toBe("file:///var/data/work.sqlite?mode=rw");
    expect(databaseFileUri("/Users/A B/Library/Application Support/Work Intelligence/work.sqlite", "ro", posix)).toBe(
      "file:///Users/A%20B/Library/Application%20Support/Work%20Intelligence/work.sqlite?mode=ro",
    );
    expect(databaseFileUri("/d/q?#%41&=+;'中文.sqlite", "rw", posix)).toBe(
      `file:///d/${encodeURIComponent("q?#%41&=+;'中文.sqlite")}?mode=rw`,
    );
  });

  it("writes Windows drive, UNC and \\\\?\\ paths as SQLite resolves them", () => {
    expect(databaseFileUri("C:\\Users\\A B\\work.sqlite", "rw", win32)).toBe(
      "file:///C:/Users/A%20B/work.sqlite?mode=rw",
    );
    expect(databaseFileUri("c:/Users/a/work.sqlite", "ro", win32)).toBe("file:///c:/Users/a/work.sqlite?mode=ro");
    expect(databaseFileUri("\\\\server\\share\\dir\\work.sqlite", "rw", win32)).toBe(
      "file:////server/share/dir/work.sqlite?mode=rw",
    );
    expect(databaseFileUri("\\\\?\\C:\\long\\work.sqlite", "rw", win32)).toBe("file:///C:/long/work.sqlite?mode=rw");
    expect(databaseFileUri("\\\\?\\UNC\\server\\share\\work.sqlite", "rw", win32)).toBe(
      "file:////server/share/work.sqlite?mode=rw",
    );
    expect(databaseFileUri("C:\\d\\a#b%41&=+.sqlite", "rw", win32)).toBe(
      `file:///C:/d/${encodeURIComponent("a#b%41&=+.sqlite")}?mode=rw`,
    );
  });
});

describe("openDatabaseConnection", () => {
  // The name's lock file is taken before the file is touched (#659 p1x6 rule R2), so it is what an open of a missing
  // file leaves: empty, holding no data and no lock (decision: lock files stay).
  it("never creates a missing file, writable or read-only, and leaves an orphaned journal as it is", () => {
    const directory = freshDirectory();
    const path = join(directory, "gone.sqlite");
    for (const options of [{}, { busyTimeoutMs: 0 }, { readOnly: true }]) {
      expect(() => openDatabaseConnection(path, options)).toThrow(expect.objectContaining({ errcode: 14 }));
    }
    expect(readdirSync(directory)).toEqual(["gone.sqlite.name-lock"]);
    expect(readFileSync(join(directory, "gone.sqlite.name-lock")).length).toBe(0);
    // A journal left without its file: a plain open would make a file at the name and delete the journal.
    const source = join(directory, "source.sqlite");
    rollbackJournalDatabase(source);
    leaveHotJournal(source);
    const journal = readFileSync(`${source}-journal`);
    rmSync(source);
    const orphan = `${source}-journal`;
    expect(() => openDatabaseConnection(source)).toThrow(expect.objectContaining({ errcode: 14 }));
    expect(existsSync(source)).toBe(false);
    expect(readFileSync(orphan).equals(journal)).toBe(true);
  });

  it("opens existing files whose names a URI would otherwise read as syntax", () => {
    const directory = freshDirectory();
    const names = ["sp ace.sqlite", "ha#sh.sqlite", "pct%41.sqlite", "a&b=c.sqlite", "plus+x.sqlite", "中文 庫.sqlite"];
    if (process.platform !== "win32") names.push("q?mark.sqlite", "semi;colon'quote.sqlite");
    for (const name of names) {
      const path = join(directory, name);
      const setup = new DatabaseSync(path);
      setup.exec(`CREATE TABLE t (x); INSERT INTO t VALUES (42);`);
      setup.close();
      const writable = openDatabaseConnection(path);
      writable.exec("INSERT INTO t VALUES (1)");
      writable.close();
      const reader = openDatabaseConnection(path, { readOnly: true });
      expect(reader.prepare("SELECT sum(x) AS s FROM t").get(), name).toEqual({ s: 43 });
      reader.close();
    }
    // Each connection held its name's lock (rule R2, every journal mode): the lock file's name is encoded too.
    expect(readdirSync(directory).sort()).toEqual(names.flatMap((name) => [name, `${name}.name-lock`]).sort());
  });

  // The Windows forms SQLite resolves itself: the runner's own drive reached as an administrative UNC share, and the
  // long-path prefix. A runner whose share Node cannot see skips the UNC part (docs/testing.md lists it as unverified).
  it.runIf(process.platform === "win32")("opens a database through a UNC path and a long-path prefix", (context) => {
    const path = join(freshDirectory(), "windows.sqlite");
    const setup = new DatabaseSync(path);
    setup.exec("CREATE TABLE t (x); INSERT INTO t VALUES (7);");
    setup.close();
    const read = (form: string) => {
      const db = openDatabaseConnection(form);
      try {
        return db.prepare("SELECT x FROM t").get();
      } finally {
        db.close();
      }
    };
    const backslash = String.fromCharCode(92);
    expect(read(`${backslash}${backslash}?${backslash}${path}`)).toEqual({ x: 7 });
    const unc = `${backslash}${backslash}localhost${backslash}${path[0]}$${path.slice(2)}`;
    if (!existsSync(unc)) context.skip();
    expect(read(unc)).toEqual({ x: 7 });
    expect(() => openDatabaseConnection(`${unc}.missing`)).toThrow(expect.objectContaining({ errcode: 14 }));
    expect(existsSync(`${path}.missing`)).toBe(false);
  });

  it("sets each connection's wait, foreign keys, WAL limit and cache, and a read-only one only what it asks for", () => {
    const path = join(freshDirectory(), "settings.sqlite");
    closeSync(openSync(path, "wx"));
    const writable = openDatabaseConnection(path);
    const quick = openDatabaseConnection(path, { busyTimeoutMs: 0, cacheSizeKib: 1_000 });
    const reader = openDatabaseConnection(path, { readOnly: true });
    const waitingReader = openDatabaseConnection(path, { readOnly: true, busyTimeoutMs: 1234, cacheSizeKib: 500 });
    try {
      const read = (db: DatabaseSync) =>
        Object.assign(
          {},
          ...["busy_timeout", "foreign_keys", "journal_size_limit", "cache_size"].map((name) =>
            db.prepare(`PRAGMA ${name}`).get(),
          ),
        );
      expect(read(writable)).toEqual({
        timeout: 5000,
        foreign_keys: 1,
        journal_size_limit: WAL_SIZE_LIMIT_BYTES,
        cache_size: -16000,
      });
      expect(read(quick)).toEqual({
        timeout: 0,
        foreign_keys: 1,
        journal_size_limit: WAL_SIZE_LIMIT_BYTES,
        cache_size: -1000,
      });
      // SQLite's own defaults: no wait, the WAL never truncated by this connection, a 2 MB cache.
      expect(read(reader)).toEqual({ timeout: 0, foreign_keys: 1, journal_size_limit: -1, cache_size: -2000 });
      expect(read(waitingReader)).toEqual({ timeout: 1234, foreign_keys: 1, journal_size_limit: -1, cache_size: -500 });
    } finally {
      for (const db of [waitingReader, reader, quick, writable]) db.close();
    }
  });

  // #672 N1: the wait is in place before the one setting that reads the schema, so a caller's 0 holds under a lock.
  it("waits no longer than asked while another connection holds an exclusive lock", () => {
    const path = join(freshDirectory(), "locked.sqlite");
    closeSync(openSync(path, "wx"));
    const holder = new DatabaseSync(path);
    try {
      holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      const started = performance.now();
      expect(() => openDatabaseConnection(path, { busyTimeoutMs: 0 })).toThrow(/database is locked/);
      expect(performance.now() - started).toBeLessThan(1_000);
    } finally {
      holder.close();
    }
  });

  // The connection's settings are the factory's alone: an upgrade keeps the wait the caller opened with (maintenance: 0).
  it("keeps a connection's settings through initializeWorkIntelligenceDatabase", () => {
    const path = join(freshDirectory(), "maintained.sqlite");
    closeSync(openSync(path, "wx"));
    const db = openDatabaseConnection(path, { busyTimeoutMs: 0, cacheSizeKib: 1_000 });
    try {
      initializeWorkIntelligenceDatabase(db, path, { directory: join(temporary, "backups") });
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 0 });
      expect(db.prepare("PRAGMA cache_size").get()).toEqual({ cache_size: -1000 });
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    } finally {
      db.close();
    }
  });
});

describe("openWriteLock", () => {
  it("opens at once under another process's exclusive lock and takes the lock once it is released", async () => {
    const path = join(freshDirectory(), "held.sqlite");
    rollbackJournalDatabase(path);
    const releaseHolder = await holdExclusive(path);
    const waitMs = 2_000;
    const started = performance.now();
    const lock = openWriteLock(path, waitMs);
    try {
      // An open that waited on the lock would take the whole wait.
      expect(performance.now() - started).toBeLessThan(waitMs / 2);
      expect(lock.acquire()).toBe(false);
      releaseHolder();
      while (!lock.acquire()) await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      lock.release();
    }
  });

  it("leaves a hot journal as it is until the lock is taken, which rolls it back", () => {
    const path = join(freshDirectory(), "hot.sqlite");
    rollbackJournalDatabase(path);
    const before = rows(path);
    leaveHotJournal(path);
    const journal = readFileSync(`${path}-journal`);
    const lock = openWriteLock(path, 150);
    try {
      expect(readFileSync(`${path}-journal`).equals(journal)).toBe(true);
      expect(lock.acquire()).toBe(true);
      expect(existsSync(`${path}-journal`)).toBe(false);
    } finally {
      lock.release();
    }
    expect(rows(path)).toBe(before);
  });

  it("refuses a missing file at its first acquire and creates nothing but the name's lock file", () => {
    const directory = freshDirectory();
    const lock = openWriteLock(join(directory, "gone.sqlite"), 50);
    expect(readdirSync(directory)).toEqual([]);
    try {
      expect(() => lock.acquire()).toThrow(expect.objectContaining({ errcode: 14 }));
    } finally {
      lock.release();
    }
    expect(readdirSync(directory)).toEqual(["gone.sqlite.name-lock"]);
  });

  // #659 p1x6 A10: opening touches nothing; S on the name comes at the first acquire, so X held by a restore reads as
  // "not yet" (false), never as a file that cannot be written; held, the writer's S keeps X off the name.
  it("answers false, not a failure, while X is held on the name; holding the lock, it holds S and X cannot be had", () => {
    const path = join(freshDirectory(), "named.sqlite");
    rollbackJournalDatabase(path);
    const exclusive = new DatabaseSync(`${path}.name-lock`);
    exclusive.exec("BEGIN EXCLUSIVE");
    const lock = openWriteLock(path, 50);
    try {
      expect(lock.acquire()).toBe(false);
      exclusive.exec("ROLLBACK");
      expect(lock.acquire()).toBe(true);
      expect(() => exclusive.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE")).toThrow(/locked|busy/i);
    } finally {
      lock.release();
    }
    if (exclusive.isTransaction) exclusive.exec("ROLLBACK");
    exclusive.exec("BEGIN EXCLUSIVE; ROLLBACK");
    exclusive.close();
  });
});
