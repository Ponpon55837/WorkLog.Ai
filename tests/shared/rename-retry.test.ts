import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renameSyncWithRetry, renameWithRetry } from "../../packages/shared/src/rename-retry.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** How often a rename that always fails with `code` is tried. */
async function attemptsFor(code: string): Promise<number> {
  let attempts = 0;
  const failure = Object.assign(new Error("synthetic"), { code });
  const rename = async () => {
    attempts += 1;
    throw failure;
  };
  await expect(renameWithRetry("from", "to", { rename, sleep: async () => undefined })).rejects.toBe(failure);
  return attempts;
}

describe("which refused renames are tried again", () => {
  it.each(["EBUSY", "EPERM", "EACCES"])("tries %s five times in all", async (code) => {
    expect(await attemptsFor(code)).toBe(5);
  });

  it.each(["ENOENT", "ENOSPC", "EXDEV", "EISDIR"])("gives up on %s at once", async (code) => {
    expect(await attemptsFor(code)).toBe(1);
  });
});

describe("a file that is moved", () => {
  const directory = makeTemporaryDirectory("rename-retry-");
  const [from, to] = [join(directory, "from"), join(directory, "to")];
  afterEach(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));

  it("replaces the target, also after a refusal", async () => {
    writeFileSync(from, "first");
    renameSyncWithRetry(from, to);
    expect(readFileSync(to, "utf8")).toBe("first");
    writeFileSync(from, "second");
    await renameWithRetry(from, to);
    expect(readFileSync(to, "utf8")).toBe("second");
    writeFileSync(from, "third");
    let refused = false;
    await renameWithRetry(from, to, {
      delays: [1],
      rename: async (source, target) => {
        if (refused) return rename(source, target);
        refused = true;
        throw Object.assign(new Error("synthetic"), { code: "EBUSY" });
      },
    });
    expect(readFileSync(to, "utf8")).toBe("third");
    expect(() => renameSyncWithRetry(from, to)).toThrow(/ENOENT/);
  });
});
