import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preflightDatabase } from "../../apps/server/src/database-preflight.js";
import { startApi } from "../../apps/server/src/start-api.js";

const GONE = "0a1b2c3d-gone-project";
const LOST_EVENT = "UPDATE work_events SET session_id = 'ghost' WHERE rowid = (SELECT MIN(rowid) FROM work_events)";
const LOST_PROJECT = `UPDATE sessions SET project_id = '${GONE}' WHERE rowid = (SELECT MIN(rowid) FROM sessions)`;
let root: string;
let path: string;
let backups: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wi-orphan-restore-"));
  path = join(root, "work.sqlite");
  backups = join(root, "backups");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  rmSync(root, { recursive: true, force: true });
});

function oldDatabase(damage: string): void {
  copyFileSync(join(import.meta.dirname, "../fixtures/upgrade/schema-42.sqlite"), path);
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  db.exec(damage);
  db.close();
}

/** The projects a server started on `databasePath` lists. */
async function projectsServed(databasePath: string) {
  const { identity } = await preflightDatabase(databasePath);
  const database = { path: databasePath, identity: identity!, backupDirectory: backups };
  const api = startApi({ database, port: 0, instanceRunId: "synthetic-run-id-0123456789abcdef-orphan" });
  const { port } = await api.listening;
  const projects = await (await fetch(`http://127.0.0.1:${port}/api/projects`)).json();
  await api.shutdown();
  return projects as Array<{ id: string; status: string }>;
}

async function command(databasePath: string, args: string[]) {
  vi.resetModules();
  vi.stubEnv("WORK_INTELLIGENCE_DB", databasePath);
  vi.stubEnv("WORK_INTELLIGENCE_BACKUP_DIR", backups);
  const { runDatabaseCli } = await import("../../apps/server/src/cli-core.js");
  const lines: string[] = [];
  const say = (message: string) => void lines.push(message);
  return { code: await runDatabaseCli(args, { log: say, error: say }), said: lines.join("\n") };
}

/** Each backup there is after the server upgraded the file and a person asked for one, restored to a file of its own. */
async function restoreEveryBackup() {
  expect((await command(path, ["backup"])).code).toBe(0);
  const names = readdirSync(backups).filter((name) => name.endsWith(".sqlite"));
  const kinds = names.map((name) => name.includes("pre-migration")).sort();
  expect(kinds).toEqual([false, true]);
  const restored = [];
  for (const [index, name] of names.entries()) {
    const target = join(root, `restored-${index}`, "work.sqlite");
    mkdirSync(join(root, `restored-${index}`));
    restored.push({ target, ...(await command(target, ["restore", join(backups, name)])) });
  }
  return restored;
}

describe("a file the server upgraded with a row whose parent is gone, restored from the command line", () => {
  it("restores the backups made before and after the upgrade, and says how many rows were lost (#665)", async () => {
    oldDatabase(LOST_EVENT);
    await projectsServed(path);
    for (const { code, said } of await restoreEveryBackup()) {
      expect(said).toContain("備份裡原本就有 1 筆資料指向不存在的項目，已照原樣還原。");
      expect(code).toBe(0);
    }
  });

  it("serves a project that is gone as paused, after the upgrade and after either restore (#736)", async () => {
    oldDatabase(LOST_PROJECT);
    const paused = expect.objectContaining({ id: GONE, status: "paused" });
    expect(await projectsServed(path)).toContainEqual(paused);
    for (const { target, code, said } of await restoreEveryBackup()) {
      expect(said).not.toContain("指向不存在的項目");
      expect(code).toBe(0);
      expect(await projectsServed(target)).toContainEqual(paused);
    }
  });
});
