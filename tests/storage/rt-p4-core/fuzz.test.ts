import { afterAll, describe, expect, it, vi } from "vitest";
import { OPS, play } from "./fuzz.js";
import { cleanup } from "./world.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../../helpers/seeded-ids.js")).seededIds(await original()));

afterAll(cleanup);
const seeds = Number(process.env.RT_SEEDS ?? 40);
const from = Number(process.env.RT_FROM ?? 1);
/** Two people decided one link alike, one of them after the other's file was made (#659). */
const KEPT_SEEDS = [80];
const steps = Number(process.env.RT_STEPS ?? 25);
const without = (process.env.RT_WITHOUT ?? "").split(",");
const ops = Object.keys(OPS).filter((name) => !without.includes(name));

describe("whole projects", () => {
  it.each([2, 3])(
    "%i computers: each import does what the edits allow, the same file again writes nothing, and the exchange ends",
    (computers) => {
      const asked = Array.from({ length: seeds }, (_, at) => from + at);
      const played = [...asked, ...KEPT_SEEDS].map((seed) => play(seed, { computers, steps, ops }));
      expect(played.flatMap(({ found }) => found.map(({ kind, text }) => `${kind} ${text}`))).toEqual([]);
      expect(played.reduce((sum, { imports }) => sum + imports, 0)).toBeGreaterThan(seeds);
    },
    3_000_000,
  );
});
