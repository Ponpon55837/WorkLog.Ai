import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { preflightDatabase } from "../../apps/server/src/database-preflight.js";
import { letPass } from "../helpers/waits.js";

/*
 * #672 fifth red team (S/redesign/redteam-672e.md, M1) and its design (S/redesign/advice-672-preflight.md, F6): the
 * settled preflight's writer must never create a database where the file was. Another process holds the file's
 * exclusive lock, the preflight waits at its read-only anchor, and the file is moved away meanwhile. The anchor then
 * reads the moved file; the writer opens the path afterwards. A writer that opens the path the way SQLite creates a file
 * finds nothing there, makes an empty database, takes its lock at once and the read answers `ok`, schema 0, leaving a
 * 0-byte file at the old name. A writer that opens only an existing file fails there, and the read answers `missing`.
 * Two real processes, no mocks: the lock holder is a child Node. In WAL mode the holder needs the exclusive locking mode
 * to keep the anchor waiting; on the unix VFS the anchor's read of a WAL file renamed or unlinked under it then fails
 * with SQLITE_IOERR_FSTAT before the writer is reached, so those two cases answered `missing` before the fix as well and
 * guard the answer rather than reproduce the fault (S/redesign/impl-672.md, sixth round).
 *
 * Seventh round (S/redesign/redteam-672f.md, L2): the writer waits for the lock, and meanwhile another database takes
 * the path. The lock lands on the file that left; the read is of the one now there, which nobody locked. Two holders
 * make it visible: the second keeps its own write open on the newcomer, so only a read under the newcomer's lock sees
 * that write committed.
 */

const directories: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const HOLDER = `
import { DatabaseSync } from "node:sqlite";
const [path, walMode] = process.argv.slice(1);
const db = new DatabaseSync(path);
if (walMode === "wal") db.exec("PRAGMA locking_mode = EXCLUSIVE");
db.exec("BEGIN EXCLUSIVE; UPDATE filler SET b = b;");
process.stdout.write("locked\\n");
process.stdin.once("data", () => { db.exec("COMMIT"); db.close(); process.exit(0); });
`;

// The commit waits for readers: in DELETE mode it needs the exclusive lock, and the preflight's reads of the newcomer
// hold a shared lock for a moment; without a wait the commit could fail with "database is locked" (macOS CI).
const WRITER = `
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[1], { timeout: 5000 });
db.exec("BEGIN IMMEDIATE; INSERT INTO schema_migrations VALUES (" + process.argv[2] + ", 'pending', 'x');");
process.stdout.write("locked\\n");
process.stdin.once("data", () => { db.exec("COMMIT"); db.close(); process.exit(0); });
`;

function databaseIn(mode: "delete" | "wal", name = "work.sqlite"): { directory: string; path: string } {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-preflight-move-")));
  directories.push(directory);
  const path = join(directory, name);
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = ${mode === "wal" ? "WAL" : "DELETE"};
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
    CREATE TABLE projects (id INTEGER PRIMARY KEY);
    CREATE TABLE filler (a INTEGER PRIMARY KEY, b BLOB);
    INSERT INTO schema_migrations VALUES (46, 'm46', 'x');`);
  const insert = db.prepare("INSERT INTO filler (b) VALUES (randomblob(4000))");
  db.exec("BEGIN");
  for (let i = 0; i < 200; i += 1) insert.run();
  db.exec("COMMIT");
  db.close();
  return { directory, path };
}

/** Holds the file's exclusive lock until the returned function is called: no timing, so a slow runner cannot reorder. */
async function holdExclusive(path: string, mode: "delete" | "wal"): Promise<() => void> {
  return hold(HOLDER, path, mode);
}

/** Holds the write lock with a schema row added and not committed; the returned function commits it. */
async function holdPendingVersion(path: string, version: number): Promise<() => void> {
  return hold(WRITER, path, String(version));
}

async function hold(script: string, path: string, argument: string): Promise<() => void> {
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, path, argument], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.stdout!.once("data", () => resolve());
  });
  return () => child.stdin!.write("release\n");
}

// Windows opens a database without FILE_SHARE_DELETE, so a file another process has open cannot be moved or deleted.
describe.skipIf(process.platform === "win32")("the settled preflight's writer", () => {
  for (const mode of ["delete", "wal"] as const)
    for (const action of ["moved", "deleted"] as const)
      it(`answers missing and creates nothing when the file is ${action} while it waits (${mode})`, async () => {
        const { directory, path } = databaseIn(mode);
        const releaseHolder = await holdExclusive(path, mode);
        const preflight = preflightDatabase(path, {
          supportedSchemaVersion: 57,
          settled: true,
          lockAttemptMs: 50,
          busyTimeoutMs: 200,
        });
        // The anchor is waiting on the holder's lock by now; the file goes first, and only then is the lock released.
        await letPass(150, "the anchor is waiting on the holder's lock, which nothing reports");
        if (action === "moved") renameSync(path, join(directory, "moved.sqlite"));
        else unlinkSync(path);
        releaseHolder();
        const settled = await preflight;
        const files = readdirSync(directory).map((name) => `${name}:${statSync(join(directory, name)).size}`);
        expect({ status: settled.status, atTheOldName: existsSync(path) }, files.join(" ")).toEqual({
          status: "missing",
          atTheOldName: false,
        });
      });

  it("reads under the lock of the file that took the path while the writer waited, not the one that left", async () => {
    const { directory, path } = databaseIn("delete");
    const other = join(directory, "other.sqlite");
    const newcomer = new DatabaseSync(other);
    newcomer.exec(`PRAGMA journal_mode = DELETE;
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      CREATE TABLE projects (id INTEGER PRIMARY KEY);
      INSERT INTO schema_migrations VALUES (50, 'm50', 'x');`);
    newcomer.close();
    // Both hold only the write lock, so the anchor reads and the preflight's writer is the one that waits.
    const releaseFirst = await holdPendingVersion(path, 47);
    const commitNewcomer = await holdPendingVersion(other, 51);
    let answered = false;
    const preflight = preflightDatabase(path, { supportedSchemaVersion: 57, settled: true, lockAttemptMs: 50 });
    void preflight.then(() => {
      answered = true;
    });
    await letPass(150, "the preflight is waiting on the first lock, which nothing reports");
    renameSync(path, join(directory, "left.sqlite"));
    renameSync(other, path);
    releaseFirst();
    // A read of the newcomer without its lock answers at once, before its write commits.
    await Promise.race([preflight, letPass(500, "a read that takes no lock would have answered")]);
    const answeredBeforeCommit = answered;
    commitNewcomer();
    const settled = await preflight;
    expect({ answeredBeforeCommit, status: settled.status, schemaVersion: settled.schemaVersion }).toEqual({
      answeredBeforeCommit: false,
      status: "ok",
      schemaVersion: 51,
    });
    expect(settled.identity?.fileId?.inode).toBe(String(statSync(path, { bigint: true }).ino));
  });
});
