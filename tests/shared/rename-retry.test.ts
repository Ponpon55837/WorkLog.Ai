import { describe, expect, it } from "vitest";
import { renameWithRetry } from "../../packages/shared/src/rename-retry.js";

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
