import { fsyncSync } from "node:fs";
import { expect, it, vi } from "vitest";

// A test file's own mock of node:fs must not bring the real fsync back (tests/helpers/skip-fsync.ts).
vi.mock("node:fs", async (importOriginal) => ({ ...(await importOriginal<typeof import("node:fs")>()) }));

it("skips fsync even in a test file that mocks node:fs itself", () => {
  // The real call rejects a descriptor that was never opened.
  expect(() => fsyncSync(1_000_000)).not.toThrow();
});
