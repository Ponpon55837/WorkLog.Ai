import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { maintainForApp } from "../../apps/server/src/database-maintenance-app.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { appendToRootSql } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Runs after every look maintenance takes before its lock: what another process does in that gap.
const gap = vi.hoisted(() => ({ run: undefined as (() => void) | undefined }));

vi.mock("../../packages/storage/src/database-initialization.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/storage/src/database-initialization.js")>();
  return {
    ...actual,
    acquireMaintenanceLock: (...args: Parameters<typeof actual.acquireMaintenanceLock>) => {
      gap.run?.();
      actual.acquireMaintenanceLock(...args);
    },
  };
});

const directories: string[] = [];
afterEach(() => {
  gap.run = undefined;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup(): { file: string; backups: string } {
  const base = makeTemporaryDirectory("wi-server-needs-migration-");
  directories.push(base);
  return { file: join(base, "work.sqlite"), backups: join(base, "backups") };
}

function write(file: string, sql: string): void {
  const database = new DatabaseSync(file);
  database.exec(sql);
  database.close();
}

function state(file: string, backups: string) {
  const bytes = createHash("sha256").update(readFileSync(file)).digest("hex");
  const database = new DatabaseSync(file, { readOnly: true });
  const { version } = database.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()!;
  database.close();
  return { bytes, version, backups: existsSync(backups) ? readdirSync(backups) : [] };
}

function current(file: string): void {
  const store = new WorkIntelligenceStore(file);
  store.addProject("Alpha", "/work/alpha");
  store.close();
}

async function maintain(file: string, backups: string) {
  return maintainForApp({ mode: "maintain", databasePath: file, backupDirectory: backups });
}

const needsMigration = { mode: "maintain", status: "needs-migration" };

describe("maintenance in the App never upgrades", () => {
  it("leaves the version, the bytes and the backups of an older database as they were", async () => {
    const { file, backups } = setup();
    copyFileSync(new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url), file);
    const before = state(file, backups);
    expect(await maintain(file, backups)).toEqual(needsMigration);
    expect(state(file, backups)).toEqual(before);
  });

  it("judges by what is pending, not by the highest version recorded", async () => {
    const { file, backups } = setup();
    current(file);
    // A project root with a trailing separator is a repair the next upgrade makes; the version number does not move.
    write(file, appendToRootSql("/"));
    const before = state(file, backups);
    expect(await maintain(file, backups)).toEqual(needsMigration);
    expect(state(file, backups)).toEqual(before);
  });

  it("sees a change made after its earlier looks, under the maintenance lock", async () => {
    const { file, backups } = setup();
    current(file);
    gap.run = () => write(file, appendToRootSql("/"));
    expect(await maintain(file, backups)).toEqual(needsMigration);
    // The other process's write sits in the WAL until the last close, so the rows are compared and not the bytes.
    const database = new DatabaseSync(file, { readOnly: true });
    const { path } = database.prepare("SELECT root_path AS path FROM projects").get() as { path: string };
    database.close();
    expect(path.endsWith("/")).toBe(true);
    expect(state(file, backups).backups).toEqual([]);
  });

  it("still maintains a current database that is not in WAL mode", async () => {
    const { file, backups } = setup();
    current(file);
    write(file, "PRAGMA journal_mode = DELETE");
    expect(await maintain(file, backups)).toMatchObject({ status: "ok" });
    const database = new DatabaseSync(file, { readOnly: true });
    expect(database.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    database.close();
  });
});
