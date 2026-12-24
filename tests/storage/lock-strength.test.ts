import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { restoreDatabase, RestoreDatabaseError } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import {
  assertWriteLock,
  databaseName,
  holdDatabaseName,
  openWriteLock,
} from "../../packages/storage/src/database-open.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { endChildren } from "../helpers/end-children.js";
import { lockTestFolder, removeLockTestFolder, withoutWriteAccessTo } from "../helpers/without-write-access.js";

/*
 * Rule W (docs/architecture.md, "名稱鎖"): a lock taken for what it excludes counts as taken only when its holder has shown
 * the strength it asked for. SQLite opens a file this user cannot write read-only without a word, and there
 * `BEGIN EXCLUSIVE` succeeds holding a shared lock. Each place that takes such a lock is a case here: the name lock's X,
 * the restore's look for programs outside the lock (D3), a kept set's lock (V2/I4), and the settled preflight's write
 * lock. tests/helpers/without-write-access.ts says how each platform is made unable to write.
 */

const folders: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  await endChildren(children);
  for (const folder of folders.splice(0)) removeLockTestFolder(folder);
});

function folder(): string {
  const made = lockTestFolder("wi-lock-strength-");
  folders.push(made);
  return made;
}

/** A database with the product's schema in `journalMode`, and a backup of it to restore from. */
function database(directory: string, journalMode: "DELETE" | "WAL"): { path: string; backup: string } {
  const path = join(directory, "work-intelligence.sqlite");
  new WorkIntelligenceStore(path).close();
  const backup = join(directory, "source.backup");
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = ${journalMode}`);
  db.prepare("VACUUM INTO ?").run(backup);
  db.close();
  return { path, backup };
}

/** Another program with `file` open, having run `sql`; `finish()` commits there and waits for it to exit. */
async function otherProgram(file: string, sql: string): Promise<{ finish: () => Promise<void> }> {
  const script = `const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(file)});
    db.exec(${JSON.stringify(sql)});
    process.stdout.write("ready");
    process.stdin.once("data", () => { if (db.isTransaction) db.exec("COMMIT"); db.close(); process.exit(0); });`;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "inherit"] });
  children.push(child);
  await once(child.stdout!, "data");
  return {
    finish: async () => {
      const exited = once(child, "exit");
      child.stdin!.write("go");
      await exited;
    },
  };
}

const restore = (path: string, backup: string) =>
  restoreDatabase({
    source: backup,
    databasePath: path,
    upgradeAllowedAt: databaseName(path),
    initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
  });

function hasTable(file: string, table: string): boolean {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table) !== undefined;
  } finally {
    db.close();
  }
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

const errcodeOf = (error: unknown): unknown =>
  (error as { errcode?: unknown; cause?: { errcode?: unknown } } | undefined)?.cause?.errcode ??
  (error as { errcode?: unknown } | undefined)?.errcode;

const keptSets = (directory: string): string[] => readdirSync(directory).filter((name) => name.includes(".replaced-"));

/**
 * The file's bytes and modification time, and the names beside it (the source's own name lock aside). A read-only open
 * of a WAL file this user cannot write leaves an empty `-wal` and `-shm` it may not remove (SQLite's read path, before
 * any lock is asked for), so `sideFilesOfReads` leaves those two out.
 */
function snapshot(path: string, sideFilesOfReads = false): { sha256: string; mtimeMs: number; names: string[] } {
  const ignored = (name: string) =>
    name.startsWith("source.backup") || (sideFilesOfReads && (name.endsWith("-wal") || name.endsWith("-shm")));
  return {
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
    mtimeMs: statSync(path).mtimeMs,
    names: readdirSync(join(path, ".."))
      .filter((name) => !ignored(name))
      .sort(),
  };
}

describe("rule W: a lock taken to keep others out is shown to be held", () => {
  it("X on a name whose lock file this user cannot write is refused, never taken as a shared lock, and nothing moves", async () => {
    const directory = folder();
    const { path, backup } = database(directory, "WAL");
    const lock = `${path}.name-lock`;
    expect(existsSync(lock)).toBe(true);
    // A product connection in another process: S on the name, as `SHARE` takes it.
    const product = await otherProgram(lock, "BEGIN; SELECT count(*) FROM sqlite_master");
    const { ino } = statSync(path);
    const error = withoutWriteAccessTo(directory, [lock], () => thrownBy(() => restore(path, backup)));
    expect((error as { code?: unknown }).code).toBe("NAME_LOCK_NOT_WRITABLE");
    expect((error as Error).message).toContain(lock);
    expect(errcodeOf(error)).toBe(8);
    expect(statSync(path).ino).toBe(ino);
    expect(keptSets(directory)).toEqual([]);
    // Nobody on the name: still refused, because what decides is this connection, not who else holds the lock.
    await product.finish();
    const held = withoutWriteAccessTo(directory, [lock], () =>
      thrownBy(() => holdDatabaseName(databaseName(path), 0, () => "taken")),
    );
    expect((held as { code?: unknown }).code).toBe("NAME_LOCK_NOT_WRITABLE");
    expect(errcodeOf(held)).toBe(8);
  });

  it("a restore over a database this user cannot write is refused while another program is mid-write, whose commit then lands at the name (D3-C)", async () => {
    const directory = folder();
    const { path, backup } = database(directory, "DELETE");
    // Another program in the middle of a write (RESERVED), which a shared lock coexists with.
    const writer = await otherProgram(path, "BEGIN IMMEDIATE; CREATE TABLE written_meanwhile (x)");
    const { ino } = statSync(path);
    const error = withoutWriteAccessTo(directory, [path], () => thrownBy(() => restore(path, backup)));
    expect(error).toBeInstanceOf(RestoreDatabaseError);
    expect((error as RestoreDatabaseError).code).toBe("RESTORE_FILES_LOCKED");
    expect((error as RestoreDatabaseError).message).toContain("This user may not write the current database's file");
    expect((error as RestoreDatabaseError).previousKeptAs).toBeUndefined();
    expect(errcodeOf(error)).toBe(8);
    expect(statSync(path).ino).toBe(ino);
    expect(keptSets(directory)).toEqual([]);
    await writer.finish();
    expect(hasTable(path, "written_meanwhile")).toBe(true);
  });

  it.each(["DELETE", "WAL"] as const)(
    "a restore over a database this user cannot write is refused with nobody else on it too, the file untouched (%s)",
    (mode) => {
      const directory = folder();
      const { path, backup } = database(directory, mode);
      const before = snapshot(path, mode === "WAL");
      const error = withoutWriteAccessTo(directory, [path], () => thrownBy(() => restore(path, backup)));
      expect((error as RestoreDatabaseError).code).toBe("RESTORE_FILES_LOCKED");
      expect((error as RestoreDatabaseError).previousKeptAs).toBeUndefined();
      expect(snapshot(path, mode === "WAL")).toEqual(before);
    },
  );

  it("a kept set this user cannot write is never removed on a lock it does not hold: kept, reported, and the other program's commit is in it", async () => {
    const directory = folder();
    const { path, backup } = database(directory, "DELETE");
    // An earlier restore was stopped while the file was leaving the name; another program still writes to it.
    const kept = `${path}.replaced-20260101T000000Z-0a1b2c3d`;
    renameSync(path, `${kept}.leaving`);
    const writer = await otherProgram(`${kept}.leaving`, "BEGIN IMMEDIATE; CREATE TABLE written_meanwhile (x)");
    let result: ReturnType<typeof restore> | undefined;
    const error = withoutWriteAccessTo(directory, [`${kept}.leaving`], () =>
      thrownBy(() => {
        result = restore(path, backup);
      }),
    );
    // Where the set may move (POSIX) the restore finishes and reports it; where an open file may not be renamed
    // (Windows) it stops and reports it. Either way no safety backup stands in for it and nothing of it is removed.
    const reported = result?.previousKeptAs ?? (error as RestoreDatabaseError | undefined)?.previousKeptAs;
    expect(reported?.startsWith(basename(kept))).toBe(true);
    expect(result?.safetyBackup).toBeUndefined();
    await writer.finish();
    expect(hasTable(join(directory, reported!), "written_meanwhile")).toBe(true);
  });

  it.each([
    ["DELETE", false],
    ["WAL", false],
    ["DELETE", true],
  ] as const)(
    "the look leaves a database this user can write byte for byte as it was (%s, incremental auto-vacuum with free pages: %s)",
    (mode, autoVacuum) => {
      const directory = folder();
      const { path, backup } = database(directory, mode);
      if (autoVacuum) {
        // A file the product never makes but may be handed: the proof's statement frees its pages, which only a
        // ROLLBACK leaves unwritten.
        const db = new DatabaseSync(path);
        db.exec("PRAGMA auto_vacuum = INCREMENTAL; VACUUM; CREATE TABLE filler (x)");
        const insert = db.prepare("INSERT INTO filler VALUES (?)");
        for (let row = 0; row < 64; row += 1) insert.run("x".repeat(4000));
        db.exec("DROP TABLE filler");
        expect(
          (db.prepare("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count,
        ).toBeGreaterThan(0);
        db.close();
      }
      // A set left leaving while a file is at the name: the restore stops right after the look, before moving anything.
      writeFileSync(`${path}.replaced-20260101T000000Z-0a1b2c3d.leaving`, "");
      const before = snapshot(path);
      const error = thrownBy(() => restore(path, backup));
      expect((error as RestoreDatabaseError).message).toContain("cannot be told apart");
      expect(snapshot(path)).toEqual(before);
    },
  );

  it("the proof writes nothing: no journal appears beside a rollback-journal file while the lock is held", () => {
    const directory = folder();
    const { path } = database(directory, "DELETE");
    const db = new DatabaseSync(path, { timeout: 0 });
    try {
      db.exec("BEGIN EXCLUSIVE");
      assertWriteLock(db);
      expect(readdirSync(directory).filter((name) => name.endsWith("-journal"))).toEqual([]);
      db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  });

  it("in exclusive locking mode the lock outlives the ROLLBACK that ends the proof", () => {
    const directory = folder();
    const { path } = database(directory, "DELETE");
    const holder = new DatabaseSync(path, { timeout: 0 });
    try {
      holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
      assertWriteLock(holder);
      holder.exec("ROLLBACK");
      const other = new DatabaseSync(path, { readOnly: true, timeout: 0 });
      try {
        expect(errcodeOf(thrownBy(() => other.prepare("PRAGMA schema_version").get()))).toBe(5);
      } finally {
        other.close();
      }
    } finally {
      holder.close();
    }
  });

  it("the settled preflight's write lock is refused on a database this user cannot write, and taken on one it can", () => {
    const directory = folder();
    const { path } = database(directory, "DELETE");
    const refused = withoutWriteAccessTo(directory, [path], () => {
      const lock = openWriteLock(path, 0);
      try {
        return thrownBy(() => lock.acquire());
      } finally {
        lock.release();
      }
    });
    expect(errcodeOf(refused)).toBe(8);
    const lock = openWriteLock(path, 0);
    try {
      expect(lock.acquire()).toBe(true);
    } finally {
      lock.release();
    }
  });
});
