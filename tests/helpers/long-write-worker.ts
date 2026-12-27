/*
 * One long write in a process of its own, for the tests of what others see of it (#659). With `killBefore` the process
 * kills itself before that step; without it, the steps it took are its answer. A step is what can reach the disk: a
 * transaction control statement, a rewrite, a checkpoint, a file made, named or removed.
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";
import type { ProjectDataExport } from "../../packages/core/src/index.js";

export interface LongWriteJob {
  readonly databasePath: string;
  readonly backupDirectory: string;
  readonly action:
    | { readonly type: "hold"; readonly announced: boolean; readonly forMs?: number }
    | { readonly type: "delete-project"; readonly id: string; readonly name: string }
    | { readonly type: "delete-session"; readonly id: string }
    | { readonly type: "import"; readonly bundle: string }
    | { readonly type: "catch-up" }
    | { readonly type: "open" };
  readonly killBefore?: number;
}

const job = JSON.parse(process.argv[2]!) as LongWriteJob;
const steps: string[] = [];
let recording = false;

function step(name: string): void {
  if (!recording) return;
  if (steps.length === job.killBefore) process.kill(process.pid, "SIGKILL");
  steps.push(name);
}

const FILE_CALLS = ["linkSync", "renameSync", "rmSync", "unlinkSync", "mkdirSync", "copyFileSync"] as const;
for (const name of FILE_CALLS) {
  const call = fs[name] as (...args: unknown[]) => unknown;
  Object.assign(fs, {
    [name]: (...args: unknown[]) => {
      step(name);
      return call(...args);
    },
  });
}
syncBuiltinESMExports();

const { exec, prepare } = DatabaseSync.prototype;
DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
  step(sql.split(";")[0]!.slice(0, 40));
  return exec.call(this, sql);
};
DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
  if (/^VACUUM|wal_checkpoint/.test(sql)) step(sql.slice(0, 40));
  return prepare.call(this, sql);
};

const { announceLongWrite } = await import("../../packages/storage/src/database-open.js");
const { WorkIntelligenceStore } = await import("../../packages/storage/src/index.js");

function answer(result: unknown): void {
  process.send?.({ type: "done", result, steps }, () => process.exit(0));
}

/** Holds the write lock as a long write does, or as an ordinary one that does not end, for `forMs` or until told. */
function hold({ announced, forMs }: { announced: boolean; forMs?: number }): void {
  const announcement = announced ? announceLongWrite(job.databasePath, 0) : undefined;
  const db = new DatabaseSync(job.databasePath);
  db.exec("BEGIN IMMEDIATE");
  process.send?.({ type: "holding" });
  const release = () => {
    db.exec("ROLLBACK");
    db.close();
    announcement?.close();
    process.exit(0);
  };
  process.once("message", release);
  if (forMs !== undefined) setTimeout(release, forMs);
}

function run(): unknown {
  const { action, databasePath, backupDirectory } = job;
  if (action.type === "open") recording = true;
  const store = new WorkIntelligenceStore(databasePath, { backup: { directory: backupDirectory } });
  recording = true;
  try {
    if (action.type === "delete-project") return store.deleteProject(action.id, action.name);
    if (action.type === "delete-session") return store.deleteSession(action.id);
    if (action.type === "catch-up") return store.finishOwedDeletion();
    if (action.type !== "import") return undefined;
    const bundle = JSON.parse(fs.readFileSync(action.bundle, "utf8")) as ProjectDataExport;
    return store.importProjectData({ bundle, remap: [] });
  } finally {
    recording = false;
    store.close();
  }
}

if (job.action.type === "hold") hold(job.action);
else {
  process.send?.({ type: "ready" });
  process.once("message", () => {
    try {
      answer(run());
    } catch (error) {
      const { message, code } = error as Error & { code?: unknown };
      answer({ failed: message, code });
    }
  });
}
