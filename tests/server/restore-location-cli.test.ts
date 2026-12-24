import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";

/*
 * #666: `restore` of an old backup where a database may not be upgraded is refused, and what the message says to do
 * works. The second name of a hard link is the one such place this machine's own classifier finds without a stand-in.
 */
const OLD_DATABASE = join(import.meta.dirname, "..", "fixtures", "upgrade", "schema-46.sqlite");
const directories: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function sandbox() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-cli-location-")));
  directories.push(root);
  const synced = join(root, "synced");
  mkdirSync(synced);
  const databasePath = join(synced, "work-intelligence.sqlite");
  const backup = join(root, "old-backup.sqlite");
  copyFileSync(OLD_DATABASE, databasePath);
  copyFileSync(OLD_DATABASE, backup);
  linkSync(databasePath, join(synced, "second-name.sqlite"));
  return { root, synced, databasePath, backup };
}

/** The command with `WORK_INTELLIGENCE_DB` set to `databasePath`, which it reads once, when its modules load. */
async function run(root: string, databasePath: string, args: string[]) {
  vi.resetModules();
  vi.stubEnv("WORK_INTELLIGENCE_DB", databasePath);
  vi.stubEnv("WORK_INTELLIGENCE_BACKUP_DIR", join(root, "backups"));
  const { runDatabaseCli } = await import("../../apps/server/src/cli-core.js");
  const errors: string[] = [];
  const lines: string[] = [];
  const code = await runDatabaseCli(args, {
    log: (message) => lines.push(message),
    error: (message) => errors.push(message),
  });
  return { code, error: errors.join("\n"), output: lines.join("\n") };
}

async function restore(root: string, databasePath: string, backup: string) {
  const { code, error } = await run(root, databasePath, ["restore", backup]);
  return { code, error };
}

function versionOf(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }).version;
  } finally {
    db.close();
  }
}

describe("restore from the command line, by location", () => {
  it("refuses an old backup where no upgrade is allowed, says why first, and changes nothing", async () => {
    const { root, synced, databasePath, backup } = sandbox();
    const before = readFileSync(databasePath);
    const names = readdirSync(synced);
    const { code, error } = await restore(root, databasePath, backup);
    expect(code).toBe(1);
    const said = error.split("\n\n")[0]!;
    expect(said).toContain(databasePath);
    expect(said).toContain("WORK_INTELLIGENCE_DB");
    expect(said).toContain("請先建立一個本機資料夾");
    expect(said).toContain("Create a local folder first");
    expect(said).toContain("把這份備份檔複製進去");
    expect(said).toContain("copy this backup file into it");
    expect(readFileSync(databasePath).equals(before)).toBe(true);
    expect(readdirSync(synced)).toEqual(names);
  });

  it("the steps of the message work: the backup copied to a new local folder, WORK_INTELLIGENCE_DB in it", async () => {
    const { root, databasePath, backup } = sandbox();
    const kept = readFileSync(databasePath);
    const local = join(root, "local");
    mkdirSync(local);
    const moved = join(local, "work-intelligence.sqlite");
    const copied = join(local, "old-backup.sqlite");
    copyFileSync(backup, copied);
    expect(await restore(root, moved, copied)).toEqual({ code: 0, error: "" });
    expect(versionOf(moved)).toBe(LATEST_SCHEMA_VERSION);
    expect(versionOf(backup)).toBe(46);
    expect(readFileSync(databasePath).equals(kept)).toBe(true);
  });
});

describe("repair-instants from the command line, by location", () => {
  const text = "2026-02-30T12:00:00.000Z";

  it("names a local copy as the place to repair, and those steps work", async () => {
    const { root, databasePath } = sandbox();
    const db = new DatabaseSync(databasePath);
    db.prepare("UPDATE projects SET created_at = ? WHERE rowid = (SELECT MIN(rowid) FROM projects)").run(text);
    db.close();
    const kept = readFileSync(databasePath);
    const listed = await run(root, databasePath, ["repair-instants"]);
    expect(listed.code).toBe(0);
    expect(listed.output).toContain(text);
    expect(listed.output).toContain("請先停止 API server、桌面 App 與 Agent");
    expect(listed.output).toContain("Stop the API server, the desktop App and Agents first");

    const local = join(root, "local");
    mkdirSync(local);
    const copy = join(local, "work-intelligence.sqlite");
    copyFileSync(databasePath, copy);
    const asked = await run(root, copy, ["repair-instants"]);
    expect(asked.output).toContain(text);
    expect(asked.output).not.toContain("WORK_INTELLIGENCE_DB");
    const readings = [`--read=${text}`, "--as=2026-03-02T12:00:00.000Z"];
    expect(await run(root, copy, ["repair-instants", ...readings])).toMatchObject({ code: 0, error: "" });
    expect(versionOf(copy)).toBe(LATEST_SCHEMA_VERSION);
    expect(readFileSync(databasePath).equals(kept)).toBe(true);
  });
});
