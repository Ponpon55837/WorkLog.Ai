// The path projection over random histories of the product's writers, with bad rows written by SQL between them (#659):
// whenever it is current it equals what the facts give. The other file of this pair runs another hash and time zone.
import { afterEach, describe, expect, it, vi } from "vitest";
import { runHistories } from "../helpers/session-paths-world.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

const zone = process.env.TZ;
afterEach(() => {
  process.env.TZ = zone;
});

describe("the path projection over random histories", () => {
  it("equals the facts with a 48-bit hash in UTC", { timeout: 120_000 }, () => {
    process.env.TZ = "UTC";
    const { checks, missing } = runHistories(48);
    expect(missing).toEqual([]);
    expect(checks).toBeGreaterThan(100);
  });
});
