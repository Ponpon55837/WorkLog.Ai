import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { listDatabaseBackups, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Before the CLI's configuration is read: the setting every process that rotates backups has to honor (#700).
vi.hoisted(() => {
  process.env.WORK_INTELLIGENCE_BACKUP_KEEP = "10";
});

const { restoreFromBackup } = await import("../../apps/server/src/backup-restore.js");
const { maintainForApp } = await import("../../apps/server/src/database-maintenance-app.js");
const { runDatabaseCli } = await import("../../apps/server/src/cli-core.js");
const { databasePath: cliDatabasePath } = await import("../../apps/server/src/config.js");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A database with six manual backups beside it, more than the default of three. */
function withSixBackups(databasePath?: string): { databasePath: string; directory: string; oldest: string } {
  let path = databasePath;
  if (path === undefined) {
    const root = makeTemporaryDirectory("wi-retention-entries-");
    roots.push(root);
    path = join(root, "work-intelligence.sqlite");
  }
  const directory = join(dirname(path), "backups");
  const store = new WorkIntelligenceStore(path, { backup: { directory, keep: 10 } });
  try {
    for (let index = 0; index < 6; index += 1) store.createBackup();
  } finally {
    store.close();
  }
  const oldest = listDatabaseBackups(path, directory).at(-1)!.fileName;
  return { databasePath: path, directory, oldest };
}

const count = (place: { databasePath: string; directory: string }): number =>
  listDatabaseBackups(place.databasePath, place.directory).length;

describe("with ten backups kept, no entry point rotates down to three", () => {
  it("the App's restore", () => {
    const place = withSixBackups();
    const answer = restoreFromBackup({
      source: join(place.directory, place.oldest),
      databasePath: place.databasePath,
      upgradeAllowedAt: databaseName(place.databasePath),
    });

    expect(answer).toMatchObject({ status: "ok" });
    expect(count(place)).toBe(7);
  });

  it("the App's maintenance", async () => {
    const place = withSixBackups();

    expect(await maintainForApp({ mode: "maintain", databasePath: place.databasePath })).toMatchObject({
      status: "ok",
    });
    expect(count(place)).toBe(7);
  });

  it("db:restore", async () => {
    const place = withSixBackups(cliDatabasePath);
    const errors: string[] = [];

    const exitCode = await runDatabaseCli(["restore", join(place.directory, place.oldest)], {
      log: () => undefined,
      error: (message) => errors.push(message),
    });

    expect({ exitCode, errors }).toEqual({ exitCode: 0, errors: [] });
    expect(count(place)).toBe(7);
  });
});
