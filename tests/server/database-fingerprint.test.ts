import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "@work-intelligence/storage";
import { databaseFingerprint } from "../../apps/desktop/src/main/database-fingerprint.js";
import { maintainForApp } from "../../apps/server/src/database-maintenance-app.js";
import { preflightDatabase } from "../../apps/server/src/database-preflight.js";
import { startApi } from "../../apps/server/src/start-api.js";
import { freePort } from "../helpers/old-writer-barrier.js";
import { appendToRootSql } from "../helpers/project-rows.js";

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A closed, current database with one project: what maintenance finds once the backend has stopped. */
function setup(): { file: string; root: string } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-server-fingerprint-")));
  directories.push(root);
  const file = join(root, "work.sqlite");
  const store = new WorkIntelligenceStore(file);
  store.addProject("Alpha", "/work/alpha");
  store.close();
  return { file, root };
}

describe("the fingerprint around a refused maintenance", () => {
  it("changes when the start after it repairs the same version, while the store stays open", async () => {
    const { file, root } = setup();
    const writer = new DatabaseSync(file);
    writer.exec(appendToRootSql("/"));
    writer.close();
    const before = databaseFingerprint(file);
    const backupDirectory = join(root, "backups");
    expect(await maintainForApp({ mode: "maintain", databasePath: file, backupDirectory })).toMatchObject({
      status: "needs-migration",
    });
    expect(databaseFingerprint(file)).toBe(before);
    const store = new WorkIntelligenceStore(file);
    expect(databaseFingerprint(file)).not.toBe(before);
    store.close();
  });

  it.each([
    ["is moved from the -wal into the main file", "PRAGMA wal_checkpoint(TRUNCATE)", "wal"],
    ["is written with a rollback journal", "", "delete"],
  ])("changes when a committed write %s, read while the database is open", (_name, after, mode) => {
    const { file } = setup();
    const writer = new DatabaseSync(file);
    try {
      expect(writer.prepare(`PRAGMA journal_mode = ${mode}`).get()).toEqual({ journal_mode: mode });
      // Setting the mode wrote the file just now, perhaps within the same tick of its clock as the write below.
      utimesSync(file, 1, 1);
      const before = databaseFingerprint(file);
      expect(before).not.toBeNull();
      writer.exec("UPDATE projects SET name = 'Beta'");
      if (after) writer.exec(after);
      expect(databaseFingerprint(file)).not.toBe(before);
    } finally {
      writer.close();
    }
  });

  it("stays when there was nothing to repair", async () => {
    const { file, root } = setup();
    const before = databaseFingerprint(file);
    const notADirectory = join(root, "backups");
    writeFileSync(notADirectory, "");
    expect(
      await maintainForApp({ mode: "maintain", databasePath: file, backupDirectory: notADirectory }),
    ).toMatchObject({ status: "backup-failed" });
    const store = new WorkIntelligenceStore(file);
    expect(databaseFingerprint(file)).toBe(before);
    store.close();
  });

  it("stays when the API itself starts on a healthy database", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { file } = setup();
    const before = databaseFingerprint(file);
    const preflight = await preflightDatabase(file);
    if (!preflight.identity) throw new Error("expected an identity");
    const api = startApi({ database: { path: file, identity: preflight.identity }, port: await freePort() });
    try {
      await api.listening;
      expect(databaseFingerprint(file)).toBe(before);
    } finally {
      await api.shutdown();
    }
  });
});
