// The path projection over random histories of the product's writers, with bad rows written by SQL between them (#659):
// whenever it is current it equals what the facts give. The other file of this pair runs another hash and time zone.
import { afterEach, describe, expect, it } from "vitest";
import { runHistories } from "../helpers/session-paths-world.js";

const zone = process.env.TZ;
afterEach(() => {
  process.env.TZ = zone;
});

describe("the path projection over random histories", () => {
  it("equals the facts with a 3-bit hash, which collides all the time, in Asia/Kathmandu", { timeout: 120_000 }, () => {
    process.env.TZ = "Asia/Kathmandu";
    const { checks, missing } = runHistories(3);
    expect(missing).toEqual([]);
    expect(checks).toBeGreaterThan(100);
  });
});
