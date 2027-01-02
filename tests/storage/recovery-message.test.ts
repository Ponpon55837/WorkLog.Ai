import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertNothingLeftAt } from "../../packages/storage/src/database-connection.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Listing the backups folder fails as it would without permission (or with the folder locked on Windows); root, which
// runs these tests here, is never refused.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readdirSync: ((path: Parameters<typeof actual.readdirSync>[0], ...rest: unknown[]) => {
      if (String(path).endsWith("unlistable-backups")) {
        throw Object.assign(new Error("EACCES: permission denied, scandir"), { code: "EACCES" });
      }
      return (actual.readdirSync as (...args: unknown[]) => unknown)(path, ...rest);
    }) as typeof actual.readdirSync,
  };
});

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("the recovery message", () => {
  it("still stops with DATABASE_NEEDS_RECOVERY when the backups folder cannot be listed", () => {
    const root = makeTemporaryDirectory("wi-recovery-message-");
    roots.push(root);
    const databasePath = join(root, "work.sqlite");
    const backupDirectory = join(root, "unlistable-backups");
    mkdirSync(backupDirectory);
    // No database file, a journal left at its name: the look stops before it opens anything.
    writeFileSync(`${databasePath}-journal`, Buffer.alloc(512, 7));
    let failure: unknown;
    try {
      assertNothingLeftAt(databasePath, backupDirectory);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code: "DATABASE_NEEDS_RECOVERY" });
    const lines = (failure as Error).message.split("\n");
    expect(lines[lines.indexOf("停下的資料庫：") + 1]).toBe(databasePath);
    expect(lines).not.toContain("最新的更新前備份：");
  });
});
