import { mkdtemp, readFile, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNodeAtomicFileDeps, writeFileAtomic } from "../../packages/desktop-core/src/internal/atomic-file.js";

describe("an atomic write under a brief file lock", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "atomic-lock-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it.each(["EBUSY", "EPERM", "EACCES"])("retries a rename refused with %s", async (code) => {
    let refusals = 2;
    const deps = {
      ...createNodeAtomicFileDeps(),
      rename: async (from: string, to: string) => {
        if (refusals-- > 0) throw Object.assign(new Error("in use"), { code });
        await rename(from, to);
      },
    };
    const target = path.join(directory, "state.json");
    await writeFileAtomic(target, "synthetic", { deps });
    expect(await readFile(target, "utf8")).toBe("synthetic");
  });
});
