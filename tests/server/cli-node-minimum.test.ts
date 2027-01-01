import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runDatabaseCli, type DatabaseCliDependencies } from "../../apps/server/src/cli-core.js";
import { databasePath } from "../../apps/server/src/config.js";
import { isolatedEnvironment } from "../helpers/isolated-environment.js";
import { SUPPORTED_NODE_RANGE } from "../../packages/shared/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** The lowest supported release, read from the range. */
const MINIMUM_NODE_VERSION = /^>=(\d+\.\d+\.\d+)/.exec(SUPPORTED_NODE_RANGE)![1]!;

const RUNNING_NODE_VERSION = process.versions.node;
const scratch = makeTemporaryDirectory("wi-cli-node-minimum-");
const restoreSource = join(scratch, "synthetic-backup.sqlite");

/** The check reads `process.versions.node`, so a supported Node.js stands in for an older one by overriding it. */
function runAs(version: string): void {
  Object.defineProperty(process.versions, "node", { value: version, configurable: true, enumerable: true });
}

/** Every file and folder under a directory (backups included) with each file's bytes and mtime, so any write, new file or
 * new empty folder shows up. */
function folderState(directory: string): Record<string, string> {
  const state: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        state[`${relative(directory, path)}/`] = "directory";
        walk(path);
        continue;
      }
      const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
      state[relative(directory, path)] = `${digest}:${statSync(path).mtimeMs}`;
    }
  };
  walk(directory);
  return state;
}

beforeAll(() => {
  // A synthetic database at the path the CLI resolves (WORK_INTELLIGENCE_DB, which the isolation setup points into its temp
  // root), plus a copy to restore from.
  if (databasePath !== isolatedEnvironment.databasePath) {
    throw new Error(`The CLI resolves ${databasePath}, not the isolated test database.`);
  }
  mkdirSync(dirname(databasePath), { recursive: true });
  const store = new WorkIntelligenceStore(databasePath);
  store.addProject("合成專案", join(scratch, "synthetic-project"));
  store.close();
  copyFileSync(databasePath, restoreSource);
});

afterAll(() => {
  runAs(RUNNING_NODE_VERSION);
  rmSync(scratch, { recursive: true, force: true });
});

describe("the database CLI on a Node.js below the minimum", () => {
  // Commands that write (redact --apply, restore, maintain, repair-instants, import, track) and ones that only read
  // all stop at the same dispatch check.
  it.each(
    [
      ["maintain"],
      ["repair-instants"],
      ["redact", "--apply"],
      ["redact", "--dry-run"],
      ["restore", restoreSource],
      ["backup"],
      ["backups"],
      ["export", join(scratch, "export.sqlite")],
      ["export", "--all", "--out", join(scratch, "export.json")],
      ["import", join(scratch, "missing.json")],
      ["track", join(scratch, "synthetic-project"), "--yes"],
      ["usage", "--json"],
    ].map((argv) => ({ command: argv.slice(0, 2).join(" "), argv })),
  )("refuses $command before touching the database or its backups", async ({ argv }) => {
    const before = { database: folderState(dirname(databasePath)), scratch: folderState(scratch) };
    const messages = { log: [] as string[], error: [] as string[] };
    const untouched = vi.fn(() => {
      throw new Error("reached storage");
    });
    const dependencies: DatabaseCliDependencies = {
      invocationDirectory: scratch,
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
      runMaintenance: untouched,
      runRedaction: untouched,
      runStoredTimeRepair: untouched,
    };

    runAs("24.22.2");
    let exitCode: number;
    try {
      exitCode = await runDatabaseCli(argv, dependencies);
    } finally {
      runAs(RUNNING_NODE_VERSION);
    }

    expect(exitCode).toBe(1);
    expect(messages.error.join("\n")).toContain(`需要 Node.js ${SUPPORTED_NODE_RANGE}`);
    expect(untouched).not.toHaveBeenCalled();
    // No backup, checkpoint, -wal or -shm, staging file or folder, or export: both folders are as they were.
    expect({ database: folderState(dirname(databasePath)), scratch: folderState(scratch) }).toEqual(before);
  });

  it("still prints the help", async () => {
    const messages: string[] = [];
    runAs("24.14.0");
    try {
      expect(await runDatabaseCli(["--help"], { log: (message) => messages.push(message) })).toBe(0);
    } finally {
      runAs(RUNNING_NODE_VERSION);
    }
    expect(messages.join("\n")).toContain("db:redact --apply");
  });

  it.each([
    ["track", "--help"],
    ["usage", "--help"],
    ["restore", "--help"],
    ["maintain", "-h"],
    ["export", "--all", "--help"],
  ])("still prints the help of %s", async (...argv) => {
    const before = folderState(dirname(databasePath));
    const messages = { log: [] as string[], error: [] as string[] };
    runAs("24.14.0");
    try {
      const exitCode = await runDatabaseCli(argv, {
        invocationDirectory: scratch,
        log: (message) => messages.log.push(message),
        error: (message) => messages.error.push(message),
      });
      expect(exitCode).toBe(0);
    } finally {
      runAs(RUNNING_NODE_VERSION);
    }
    expect(messages.error).toEqual([]);
    expect(messages.log.join("\n")).toMatch(/用法/);
    expect(folderState(dirname(databasePath))).toEqual(before);
  });

  it("runs on the minimum", async () => {
    const messages = { log: [] as string[], error: [] as string[] };
    runAs(MINIMUM_NODE_VERSION);
    const exitCode = await runDatabaseCli(["backups"], {
      log: (message) => messages.log.push(message),
      error: (message) => messages.error.push(message),
    });
    expect(messages.error).toEqual([]);
    expect(exitCode).toBe(0);
  });
});
