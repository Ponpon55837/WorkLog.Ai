import { rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { databaseFingerprint } from "../../apps/desktop/src/main/database-fingerprint.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const refused = vi.hoisted(() => ({ path: "" }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    statSync: ((path: string, options?: never) => {
      if (path === refused.path) throw Object.assign(new Error("synthetic"), { code: "EACCES" });
      return actual.statSync(path, options);
    }) as typeof actual.statSync,
  };
});

const directories: string[] = [];
afterEach(() => {
  refused.path = "";
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function mainFile(): string {
  const directory = makeTemporaryDirectory("wi-fingerprint-");
  directories.push(directory);
  const file = join(directory, "work.sqlite");
  writeFileSync(file, "main");
  return file;
}

describe("database fingerprint", () => {
  it("reads an absent and an empty -wal as the same, and one with content as different", () => {
    const file = mainFile();
    const without = databaseFingerprint(file);
    writeFileSync(`${file}-wal`, "");
    expect(databaseFingerprint(file)).toBe(without);
    const main = statSync(file).mtimeMs;
    writeFileSync(`${file}-wal`, "frames");
    expect(statSync(file).mtimeMs).toBe(main);
    expect(databaseFingerprint(file)).not.toBe(without);
  });

  it("proves nothing when either file cannot be read", () => {
    const file = mainFile();
    expect(databaseFingerprint(`${file}.absent`)).toBeNull();
    refused.path = `${file}-wal`;
    expect(databaseFingerprint(file)).toBeNull();
  });
});
