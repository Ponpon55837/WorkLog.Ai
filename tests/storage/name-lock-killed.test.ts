import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";
import { initializeStaging } from "../helpers/restore-world.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { projectInsertSql } from "../helpers/project-rows.js";

/*
 * #659 M-r2, advice-p1x5 Y5: the holder of the name is killed at each of seven points; then, in order, another process opens a store
 * at the name, and a restore of another source runs here. What must hold at every point: the restore ends whole; the
 * row that was only in the old database's WAL is readable somewhere (a safety backup or a kept set); the lock file is
 * there and empty.
 */
const POINTS = [
  "1-holding-before-claim",
  "2-claimed",
  "3-one-side-file-moved",
  "4-collected-before-seal",
  "5-sealed",
  "6-backed-up-before-publish",
  "7-published-before-removal",
];
const KILLED = join(import.meta.dirname, "../helpers/name-lock-restore-killed.ts");
const WORKER = join(import.meta.dirname, "../helpers/name-lock-store-worker.ts");
const sandboxes: BarrierSandbox[] = [];
const mask = (name: string) => name.replace(/\d{8}T\d{6}Z(-[0-9a-f]{8})?/, "<t>");
function names(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("SELECT name FROM projects ORDER BY name").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
  } catch (error) {
    return [`<${(error as Error).message}>`];
  } finally {
    db.close();
  }
}
/**
 * Runs the killed restore until it says it reached its point, then kills it from here: the signal it ended by, and the
 * point it last said it reached. Killed by its parent, a process is reported with the signal on every platform.
 */
function killWhenReached(
  sandbox: BarrierSandbox,
  args: string[],
): Promise<{ reached?: string; signal: string | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", sandbox.loaderUrl, KILLED, ...args], {
      env: sandbox.environment(),
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout!.on("data", (chunk) => {
      out += chunk;
      if (/^reached /m.test(out)) child.kill("SIGKILL");
    });
    child.once("exit", (_code, signal) => resolve({ reached: /^reached (\S+)$/m.exec(out)?.[1], signal }));
  });
}
afterEach(async () => {
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

/** The statement a process runs just before it is killed, so the row is only in the WAL. */
function onlyInWal(): string {
  const at = "2026-12-01T00:00:00.000Z";
  const project = { id: "00000000-0000-4000-8000-0000000000aa", name: "OnlyInWal", root_path: "/synthetic/wal" };
  return projectInsertSql({ ...project, status: "tracked", created_at: at, updated_at: at });
}

describe("#659 M-r2: the holder is killed at each of seven points (advice-p1x5 Y5)", () => {
  it.each(POINTS)(
    "%s",
    async (point) => {
      const sandbox = new BarrierSandbox();
      sandboxes.push(sandbox);
      const root = sandbox.root;
      const path = sandbox.databasePath;
      const backupDirectory = join(root, "backups");
      const sources = ["a", "b"].map((label) => {
        const store = new WorkIntelligenceStore(join(root, `${label}-source.sqlite`));
        store.addProject(`From-${label}`, `/synthetic/${label}`);
        store.exportTo(join(root, `${label}.sqlite`));
        store.close();
        return join(root, `${label}.sqlite`);
      }) as [string, string];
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
      const killed = await killWhenReached(sandbox, [sources[0], path, backupDirectory, point]);
      const opened = JSON.parse(
        spawnSync(process.execPath, ["--import", sandbox.loaderUrl, WORKER, path], {
          env: sandbox.environment(),
          encoding: "utf8",
        })
          .stdout.trim()
          .split("\n")
          .pop() ?? "{}",
      ) as {
        ok?: boolean;
        code?: string;
      };
      let restored: Record<string, unknown>;
      try {
        const { projects, safetyBackup, previousKeptAs } = restoreDatabase({
          source: sources[1],
          databasePath: path,
          upgradeAllowedAt: databaseName(path),
          backup: { directory: backupDirectory },
          initializeStaging,
        });
        restored = {
          projects,
          safetyBackup: safetyBackup && mask(safetyBackup),
          previousKeptAs: previousKeptAs && mask(previousKeptAs),
        };
      } catch (error) {
        restored = {
          code: (error as { code?: string }).code ?? String(error),
          previousKeptAs: (error as { previousKeptAs?: string }).previousKeptAs,
        };
      }
      const where: string[] = [];
      for (const name of existsSync(backupDirectory) ? readdirSync(backupDirectory) : []) {
        if (name.endsWith(".sqlite") && names(join(backupDirectory, name)).includes("OnlyInWal"))
          where.push(`backups/${mask(name)}`);
      }
      for (const name of readdirSync(root)) {
        if (/\.replaced-[^.]*$/.test(name) && names(join(root, name)).includes("OnlyInWal")) where.push(mask(name));
      }
      expect(killed).toEqual({ reached: point, signal: "SIGKILL" });
      expect(opened.ok === true || opened.code === "DATABASE_NEEDS_RECOVERY").toBe(true);
      expect(restored).toMatchObject({ projects: 1 });
      expect(names(path)).toEqual(["From-b"]);
      expect(where.length).toBeGreaterThan(0);
      expect(lstatSync(`${path}.name-lock`).size).toBe(0);
    },
    60_000,
  );
});
