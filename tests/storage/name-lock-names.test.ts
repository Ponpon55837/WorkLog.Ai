import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compareDatabaseIdentity } from "../../packages/desktop-core/src/db-source/identity-compare.js";
import { readFileIdentity } from "../../packages/shared/src/file-identity.js";
import * as backup from "../../packages/storage/src/backup.js";
import { createDatabaseFile } from "../../packages/storage/src/database-file-permissions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { projectInsertSql } from "../helpers/project-rows.js";

/*
 * #659 M-r2, exit invariant 1 (one product process at a time changes a database's name or side files), advice-p1x5.
 * N1: the outside reviewer's smallest case: a cleanup removed the database file and stops; another process publishes
 *     a new database there and writes to its WAL; the cleanup goes on. The new database's WAL must stay.
 * F1: no hard links on the volume: nothing may be at the name before the whole file is, and a store opened meanwhile
 *     keeps what it wrote.
 * A1: a restore through a link to the database file, and through a linked folder, meets the same lock,
 *     also while the database file is away from its name; after the holder is killed it takes that set over.
 */
const steps = vi.hoisted(() => ({
  afterRm: undefined as ((path: string) => void) | undefined,
  beforeRename: undefined as ((from: string, to: string) => void) | undefined,
  noHardLinkTo: undefined as string | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    rmSync: vi.fn((path: string, options?: unknown) => {
      actual.rmSync(path, options as never);
      steps.afterRm?.(String(path));
    }),
    renameSync: vi.fn((from: string, to: string) => {
      steps.beforeRename?.(String(from), String(to));
      actual.renameSync(from, to);
    }),
    linkSync: vi.fn((from: string, to: string) => {
      if (steps.noHardLinkTo === String(to))
        throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" });
      actual.linkSync(from, to);
    }),
  };
});

const WORKER = join(import.meta.dirname, "../helpers/name-lock-store-worker.ts");
const HOLD = join(import.meta.dirname, "../helpers/name-lock-hold.ts");
const sandboxes: BarrierSandbox[] = [];
const children: Array<{ kill: (signal: NodeJS.Signals) => boolean }> = [];
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function place() {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  return sandbox;
}
const loader = (sandbox: BarrierSandbox) => {
  const { loaderUrl, loader: base } = sandbox as unknown as { loaderUrl?: string; loader?: string };
  return (loaderUrl ?? base) as string;
};
function storeElsewhere(sandbox: BarrierSandbox, path: string, project?: string) {
  const run = spawnSync(process.execPath, ["--import", loader(sandbox), WORKER, path, ...(project ? [project] : [])], {
    env: sandbox.environment(),
    encoding: "utf8",
  });
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout.trim().split("\n").pop() ?? "{}") as { ok?: boolean; code?: string; ms: number };
}
function storeElsewhereLater(sandbox: BarrierSandbox, path: string, project?: string) {
  const child = spawn(process.execPath, ["--import", loader(sandbox), WORKER, path, ...(project ? [project] : [])], {
    env: sandbox.environment(),
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  return new Promise<{ ok?: boolean; code?: string; ms: number }>((resolve) =>
    child.on("exit", () => resolve(JSON.parse(out.trim().split("\n").pop() ?? "{}"))),
  );
}
/** The statement a process runs just before it is killed, so the row is only in the WAL. */
function onlyInWal(): string {
  const at = "2026-12-01T00:00:00.000Z";
  const project = { id: "00000000-0000-4000-8000-0000000000aa", name: "OnlyInWal", root_path: "/synthetic/wal" };
  return projectInsertSql({ ...project, status: "tracked", created_at: at, updated_at: at });
}

function writtenProject(name: string): string {
  const at = "2026-12-01T00:00:00.000Z";
  const project = { id: randomUUID(), name, root_path: `/synthetic/${name}`, status: "tracked" };
  return projectInsertSql({ ...project, created_at: at, updated_at: at });
}

/** A connection of another process that wrote in WAL mode and stays open; `ask` runs SQL there. */
function writer(sandbox: BarrierSandbox, path: string) {
  const script = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(path)}, { timeout: 5000 });
    db.exec(${JSON.stringify(writtenProject("FirstWrite"))});
    process.stdout.write("ready\\n");
    process.stdin.on("data", () => { db.exec(${JSON.stringify(writtenProject("AfterCleanup"))}); process.stdout.write(JSON.stringify(db.prepare("SELECT name FROM projects ORDER BY name").all().map((r) => r.name)) + "\\n"); });`;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "inherit"] });
  children.push(child);
  return child;
}
function names(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if ((db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check !== "ok")
      return ["<not ok>"];
    return (db.prepare("SELECT name FROM projects ORDER BY name").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
  } finally {
    db.close();
  }
}

afterEach(async () => {
  steps.afterRm = undefined;
  steps.beforeRename = undefined;
  steps.noHardLinkTo = undefined;
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

function cleanup(path: string, created: ReturnType<typeof readFileIdentity>): boolean {
  if (!created.ok) throw new Error("no identity");
  const identity = { ...created.identity, lineageId: null };
  return backup.removeDatabaseFiles(path, () => {
    const now = readFileIdentity(path);
    return now.ok && compareDatabaseIdentity(identity, { ...now.identity, lineageId: null }).same;
  });
}

describe("#659 M-r2: one product process at a time changes a name (advice-p1x5 N1, F1/Y6, A1/Y2)", () => {
  it("N1: a cleanup that removed the database file stops; another process creates a database there and writes; the cleanup goes on", async () => {
    const sandbox = place();
    const path = sandbox.databasePath;
    const old = new WorkIntelligenceStore(path);
    old.addProject("Old", "/synthetic/old");
    old.close();
    let created: unknown;
    let other: ReturnType<typeof writer> | undefined;
    steps.afterRm = (removed) => {
      if (removed !== path) return;
      steps.afterRm = undefined;
      created = storeElsewhere(sandbox, path);
      if (existsSync(path)) {
        other = writer(sandbox, path);
        spawnSync("sh", ["-c", `while [ ! -s "${path}-wal" ]; do sleep 0.02; done`], { timeout: 10_000 });
      }
    };
    expect(cleanup(path, readFileIdentity(path))).toBe(true);
    if (other) {
      const held = await new Promise<string[]>((resolve) => {
        other!.stdout!.on("data", (chunk: Buffer) => {
          const line = String(chunk).trim().split("\n").pop() ?? "";
          if (line.startsWith("[")) resolve(JSON.parse(line));
        });
        other!.stdin!.write("go\n");
      });
      const fresh = existsSync(path) ? names(path) : ["<no database at the name>"];
      expect(fresh).toEqual(held);
    } else {
      // The creation could not go in between: it waited for the name and gave up, or found nothing to race.
      expect(created).toMatchObject({ code: "DATABASE_BUSY" });
      expect(existsSync(path)).toBe(false);
    }
  }, 60_000);

  it("N1b: the same, the creation arriving 300 ms before the cleanup goes on: it waits, then publishes; its WAL stays", async () => {
    const sandbox = place();
    const path = sandbox.databasePath;
    const old = new WorkIntelligenceStore(path);
    old.addProject("Old", "/synthetic/old");
    old.close();
    let creating: ReturnType<typeof storeElsewhereLater> | undefined;
    steps.afterRm = (removed) => {
      if (removed !== path) return;
      steps.afterRm = undefined;
      creating = storeElsewhereLater(sandbox, path, "FromCreation");
      pause(1_000);
    };
    expect(cleanup(path, readFileIdentity(path))).toBe(true);
    const created = await creating!;
    expect(created).toMatchObject({ ok: true });
    expect(names(path)).toEqual(["FromCreation"]);
  }, 60_000);

  it("F1: no hard links: nothing is at the name before the whole file is, and a store opened meanwhile keeps its write", async () => {
    const sandbox = place();
    const path = sandbox.databasePath;
    steps.noHardLinkTo = path;
    let atName: number | undefined;
    let opening: ReturnType<typeof storeElsewhereLater> | undefined;
    steps.beforeRename = (_from, to) => {
      if (to !== path) return;
      steps.beforeRename = undefined;
      atName = lstatSync(path, { throwIfNoEntry: false })?.size;
      opening = storeElsewhereLater(sandbox, path, "Early");
      pause(2_500);
    };
    expect(createDatabaseFile(path)).toBe(true);
    const opened = await opening!;
    expect(atName).toBeUndefined();
    expect(opened).toMatchObject({ ok: true });
    expect(names(path)).toEqual(["Early"]);
  }, 60_000);

  it("A1: restores through a link to the file and through a linked folder meet the holder's lock, then take its set over", async () => {
    const { initializeStaging } = await import("../helpers/restore-world.js");
    const sandbox = place();
    const root = sandbox.root;
    mkdirSync(join(root, "real"));
    mkdirSync(join(root, "alias"));
    const path = join(root, "real", "db.sqlite");
    const link = join(root, "alias", "link.sqlite");
    const viaFolder = join(root, "linked-folder", "db.sqlite");
    const source = new WorkIntelligenceStore(join(root, "a-source.sqlite"));
    for (const project of ["Apiary", "Beehive"]) source.addProject(project, `/synthetic/${project}`);
    const a = join(root, "a.sqlite");
    source.exportTo(a);
    source.close();
    const store = new WorkIntelligenceStore(path);
    store.addProject("Live", "/synthetic/live");
    store.close();
    spawnSync(process.execPath, [
      "-e",
      `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(${JSON.stringify(path)}, { timeout: 5000 });
      db.exec(${JSON.stringify(onlyInWal())});
      process.kill(process.pid, "SIGKILL");`,
    ]);
    symlinkSync(path, link);
    symlinkSync(join(root, "real"), join(root, "linked-folder"));
    const backupDirectory = join(root, "backups");
    const restore = (databasePath: string) => {
      try {
        const { projects, safetyBackup, previousKeptAs } = backup.restoreDatabase({
          source: a,
          databasePath,
          upgradeAllowedAt: databaseName(databasePath),
          backup: { directory: backupDirectory },
          initializeStaging,
        }) as unknown as { projects: number; safetyBackup?: string; previousKeptAs?: string };
        return { projects, safetyBackup, previousKeptAs };
      } catch (error) {
        const { code, previousKeptAs } = error as { code?: string; previousKeptAs?: string };
        return { code: code ?? String(error), previousKeptAs };
      }
    };
    const holder = spawn(process.execPath, ["--import", loader(sandbox), HOLD, path, "wait"], {
      env: sandbox.environment(),
      stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(holder);
    await new Promise<void>((resolve) => holder.stdout.on("data", () => resolve()));
    const listing = () => ({
      real: readdirSync(join(root, "real"))
        .map((n) => n.replace(/\d{8}T\d{6}Z-[0-9a-f]{8}/, "<tau>"))
        .sort(),
      alias: readdirSync(join(root, "alias"))
        .map((n) => n.replace(/\d{8}T\d{6}Z-[0-9a-f]{8}/, "<tau>"))
        .sort(),
    });
    const before = listing();
    const throughLink = restore(link);
    const throughFolder = restore(viaFolder);
    const unchanged = JSON.stringify(listing()) === JSON.stringify(before);
    holder.kill("SIGKILL");
    await new Promise((resolve) => holder.on("exit", resolve));
    const after = restore(link);
    const saved = after.safetyBackup ? names(join(backupDirectory, after.safetyBackup)) : [];
    expect(throughLink).toEqual({ code: "RESTORE_DATABASE_IN_USE", previousKeptAs: undefined });
    expect(throughFolder).toEqual({ code: "RESTORE_DATABASE_IN_USE", previousKeptAs: undefined });
    expect(unchanged).toBe(true);
    expect(after).toMatchObject({ projects: 2 });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(saved).toContain("OnlyInWal");
    expect(readFileSync(join(root, "real", "db.sqlite.name-lock")).length).toBe(0);
  }, 60_000);
});
