import { readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writePrivateFile } from "../../packages/desktop-core/src/shell/private-file.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

describe("a private file written under a brief file lock", () => {
  let directory: string;

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("retries the refused rename", async () => {
    directory = makeTemporaryDirectory("private-lock-");
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error("in use"), { code: "EPERM" }));
    const target = path.join(directory, "state.json");

    await writePrivateFile(target, Buffer.from("synthetic"));

    expect(await readFile(target, "utf8")).toBe("synthetic");
  });
});
