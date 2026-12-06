import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { preflightDatabase } from "../../apps/server/src/database-preflight.js";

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
 */

const directories: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const HOLDER = `
import { DatabaseSync } from "node:sqlite";
const [path, walMode, ms] = process.argv.slice(1);
const db = new DatabaseSync(path);
if (walMode === "wal") db.exec("PRAGMA locking_mode = EXCLUSIVE");
db.exec("BEGIN EXCLUSIVE; UPDATE filler SET b = b;");
process.stdout.write("locked\\n");
setTimeout(() => { db.exec("COMMIT"); db.close(); }, Number(ms));
`;

function databaseIn(mode: "delete" | "wal"): { directory: string; path: string } {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-preflight-move-")));
  directories.push(directory);
  const path = join(directory, "work.sqlite");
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

async function holdExclusive(path: string, mode: "delete" | "wal", ms: number): Promise<void> {
  const child = spawn(process.execPath, ["--input-type=module", "-e", HOLDER, path, mode, String(ms)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.stdout!.once("data", () => resolve());
  });
}

describe("the settled preflight's writer", () => {
  for (const mode of ["delete", "wal"] as const)
    for (const action of ["moved", "deleted"] as const)
      it(`answers missing and creates nothing when the file is ${action} while it waits (${mode})`, async () => {
        const { directory, path } = databaseIn(mode);
        await holdExclusive(path, mode, 500);
        setTimeout(
          () => (action === "moved" ? renameSync(path, join(directory, "moved.sqlite")) : unlinkSync(path)),
          150,
        );
        const settled = await preflightDatabase(path, {
          supportedSchemaVersion: 57,
          settled: true,
          lockAttemptMs: 50,
          busyTimeoutMs: 200,
        });
        const files = readdirSync(directory).map((name) => `${name}:${statSync(join(directory, name)).size}`);
        expect({ status: settled.status, atTheOldName: existsSync(path) }, files.join(" ")).toEqual({
          status: "missing",
          atTheOldName: false,
        });
      });
});
