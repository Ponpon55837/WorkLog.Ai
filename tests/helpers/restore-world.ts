import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox } from "./old-writer-barrier.js";
import { projectInsertSql } from "./project-rows.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

/*
 * What the restore tests of #659 M-r2 share: a database with a backup to restore over it, plain reads of either file
 * (not through the factory, so a read never takes part in what is tested), and connections held by other processes.
 * Synthetic data only.
 */

export const DATABASE_NAME = "work-intelligence.sqlite";

export interface RestoreWorld {
  readonly root: string;
  readonly databasePath: string;
  readonly backupDirectory: string;
  /** A backup holding the projects `Apiary` and `Beehive`. */
  readonly source: string;
}

export function initializeStaging(database: DatabaseSync): void {
  initializeWorkIntelligenceDatabase(database, ":memory:");
}

/** A database holding `live` (default `Live`) and a backup to restore holding `Apiary` and `Beehive`. */
export function restoreWorld(roots: string[], live: readonly string[] = ["Live"]): RestoreWorld {
  const root = makeTemporaryDirectory("work-intelligence-restore-");
  roots.push(root);
  const databasePath = join(root, DATABASE_NAME);
  const source = join(root, "source.sqlite");
  const sourceStore = new WorkIntelligenceStore(join(root, "source-live.sqlite"));
  try {
    for (const name of ["Apiary", "Beehive"]) sourceStore.addProject(name, join(root, name.toLowerCase()));
    sourceStore.exportTo(source);
  } finally {
    sourceStore.close();
  }
  for (const suffix of ["", "-wal", "-shm"]) rmSync(join(root, `source-live.sqlite${suffix}`), { force: true });
  const store = new WorkIntelligenceStore(databasePath);
  try {
    for (const name of live) store.addProject(name, join(root, name.toLowerCase()));
  } finally {
    store.close();
  }
  return { root, databasePath, backupDirectory: join(root, "backups"), source };
}

function readOnly<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

export function projectNames(path: string): string[] {
  return readOnly(path, (db) =>
    (db.prepare("SELECT name FROM projects ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name),
  );
}

export function integrity(path: string): string {
  return readOnly(path, (db) =>
    (db.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check: string }>)
      .map((row) => row.integrity_check)
      .join("; "),
  );
}

export interface Revisions {
  readonly databaseId: string;
  readonly data: number;
  readonly audit: number;
}

export function revisionsOf(path: string): Revisions {
  return readOnly(path, (db) => {
    const row = db.prepare("SELECT database_id, data_revision, audit_revision FROM change_revisions").get() as {
      database_id: string;
      data_revision: number;
      audit_revision: number;
    };
    return { databaseId: row.database_id, data: row.data_revision, audit: row.audit_revision };
  });
}

/** The names in the folder that belong to a kept set (`<db>.replaced-…`). */
export function keptNames(root: string): string[] {
  return readdirSync(root)
    .filter((name) => name.startsWith(`${DATABASE_NAME}.replaced-`))
    .sort();
}

/** The distinct ids τ of the kept sets in the folder. */
export function keptIds(root: string): string[] {
  const ids = keptNames(root).map((name) => /\.replaced-(\d{8}T\d{6}Z-[0-9a-f]{8})/.exec(name)?.[1] ?? name);
  return [...new Set(ids)];
}

/** Every file in the folder but the backups folder and the source, with its bytes. */
export function folderBytes(root: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith("source"))
      .map((entry) => [entry.name, readFileSync(join(root, entry.name)).toString("base64")]),
  );
}

export function stagingLeft(root: string): string[] {
  return readdirSync(root).filter((name) => /^\.wi-\d+-/.test(name) || name.includes(".restoring"));
}

/** Waits on this thread, so a synchronous step (a restore's `initializeStaging`) can wait for another process. */
export function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const CHILD_SCRIPT = `
const fs = require("node:fs"), path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const directory = process.argv[1];
let db;
let next = 0;
const tick = () => {
  const command = path.join(directory, "command-" + next + ".js");
  if (!fs.existsSync(command)) return setTimeout(tick, 2);
  let answer;
  try {
    answer = JSON.stringify(eval(fs.readFileSync(command, "utf8")) ?? "ok");
  } catch (error) {
    answer = JSON.stringify("error: " + error.message);
  }
  fs.writeFileSync(path.join(directory, "answer.part"), answer);
  fs.renameSync(path.join(directory, "answer.part"), path.join(directory, "answer-" + next + ".json"));
  next += 1;
  setImmediate(tick);
};
tick();
`;

/**
 * A connection in another process, driven synchronously through files, so it can act inside a restore's synchronous
 * steps. Each `ask` evaluates JavaScript there, where `db` is its connection and `DatabaseSync` the plain class (never
 * the product's factory: it stands for whatever had the file open), and answers the result.
 */
export class OtherProcess {
  private readonly directory: string;
  private readonly child: ChildProcess;
  private asked = 0;

  public constructor(root: string) {
    this.directory = makeTemporaryDirectory("child-", root);
    this.child = spawn(process.execPath, ["-e", CHILD_SCRIPT, this.directory], {
      stdio: ["ignore", "ignore", "inherit"],
    });
  }

  public ask<T = unknown>(code: string): T {
    const index = this.asked;
    this.asked += 1;
    writeFileSync(join(this.directory, "command.part"), code);
    renameSync(join(this.directory, "command.part"), join(this.directory, `command-${index}.js`));
    const answer = join(this.directory, `answer-${index}.json`);
    const started = Date.now();
    while (!existsSync(answer)) {
      if (Date.now() - started > 30_000 || this.child.exitCode !== null || this.child.signalCode !== null)
        throw new Error(`The other process did not answer: ${code}`);
      pause(2);
    }
    const value = JSON.parse(readFileSync(answer, "utf8")) as T;
    if (typeof value === "string" && value.startsWith("error: ")) throw new Error(value);
    return value;
  }

  /** Opens `path` there with the plain class, as an outside program or an older connection would. */
  public open(path: string, journalMode?: "WAL" | "DELETE"): void {
    this.ask(`db = new DatabaseSync(${JSON.stringify(path)}, { timeout: 0 }); 0`);
    if (journalMode) this.ask(`db.exec("PRAGMA journal_mode = ${journalMode}"); 0`);
  }

  public kill(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return Promise.resolve();
    const exited = new Promise<void>((resolve) => this.child.once("exit", () => resolve()));
    this.child.kill("SIGKILL");
    return exited;
  }
}

let projectSequence = 0;

/** SQL that adds one project (data_revision + 1). */
export function insertProject(name = `Marker${++projectSequence}`): string {
  const id = `00000000-0000-4000-8000-${String(++projectSequence).padStart(12, "0")}`;
  const at = "2026-12-01T00:00:00.000Z";
  return projectInsertSql({
    id,
    name,
    root_path: `/synthetic/${id}`,
    status: "tracked",
    created_at: at,
    updated_at: at,
  });
}

/** SQL that adds one Agent read (audit_revision + 1). */
export function insertAgentRead(): string {
  const id = `00000000-0000-4000-9000-${String(++projectSequence).padStart(12, "0")}`;
  return `INSERT INTO agent_read_audit (id, created_at, tool, outcome) VALUES ('${id}', '2026-12-01T00:00:00.000Z', 'recall', 'returned')`;
}

/** Raises a database's revisions to exactly `data` and `audit` by real writes, one row at a time. */
export function advanceRevisions(path: string, data: number, audit: number): void {
  const db = new DatabaseSync(path, { timeout: 5_000 });
  try {
    const read = () =>
      db.prepare("SELECT data_revision AS data, audit_revision AS audit FROM change_revisions").get() as {
        data: number;
        audit: number;
      };
    for (let now = read(); now.data < data; now = read()) db.exec(insertProject());
    for (let now = read(); now.audit < audit; now = read()) db.exec(insertAgentRead());
    const reached = read();
    if (reached.data !== data || reached.audit !== audit)
      throw new Error(`Revisions went past (${data}, ${audit}): (${reached.data}, ${reached.audit})`);
  } finally {
    db.close();
  }
}

const RESTORE_WORKER = join(import.meta.dirname, "restore-worker.ts");

/** A whole restore in another process, waited for: its answer, or the error code it stopped with. */
export function restoreInAnotherProcess(
  sandbox: BarrierSandbox,
  world: RestoreWorld,
): { projects?: number; safetyBackup?: string; previousKeptAs?: string; code?: string } {
  const run = spawnSync(
    process.execPath,
    ["--import", sandbox.loaderUrl, RESTORE_WORKER, world.source, world.databasePath, world.backupDirectory],
    { env: sandbox.environment(), encoding: "utf8" },
  );
  if (run.status !== 0) throw new Error(`The restore worker failed: ${run.stderr}`);
  return JSON.parse(run.stdout.trim().split("\n").pop() ?? "{}");
}

export function ensureDirectory(path: string): string {
  mkdirSync(path, { recursive: true });
  return path;
}

/**
 * Kills a writer inside its transaction in rollback-journal mode, leaving the hot journal of that write beside
 * `databasePath`; answers the journal's bytes.
 */
export function cutOffWrite(databasePath: string): Buffer {
  const writer = new DatabaseSync(databasePath);
  writer.exec("PRAGMA journal_mode = DELETE");
  writer.close();
  const script = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(databasePath)});
    db.exec("PRAGMA cache_size = 2; BEGIN IMMEDIATE; CREATE TABLE junk (v BLOB)");
    db.exec("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000) INSERT INTO junk SELECT randomblob(600) FROM c; UPDATE projects SET name = name");
    process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["-e", script]);
  const journal = readFileSync(`${databasePath}-journal`);
  if (journal.length === 0) throw new Error("No hot journal was left.");
  return journal;
}

/**
 * Commits `project` in another process that is killed before anything checkpoints, so the row is only in the WAL beside
 * `databasePath` (a database in WAL mode with no other connection open). Synchronous, so it can run inside a restore.
 */
export function commitOnlyToWal(databasePath: string, project: string): void {
  const script = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(databasePath)}, { timeout: 5000 });
    db.exec(${JSON.stringify(insertProject(project))});
    process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["-e", script]);
  if (readFileSync(`${databasePath}-wal`).length === 0) throw new Error("The commit is not in the WAL.");
}
