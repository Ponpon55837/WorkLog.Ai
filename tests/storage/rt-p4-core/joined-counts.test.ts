import { afterAll, describe, expect, it, vi } from "vitest";
import { playJoined } from "./joined-counts.js";
import { cleanup } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

afterAll(cleanup, 300_000);
const seeds = Number(process.env.RT_SEEDS ?? 25);
const from = Number(process.env.RT_FROM ?? 1);
const steps = Number(process.env.RT_STEPS ?? 20);
/** The one that `makers.test.ts` holds by its shortest histories, until it is mended. */
const KNOWN = /^session_decisions joined .*: apart in ([\w,]+,)?origin.*, still in ([\w,]+,)?origin/;

describe("an import adds counts to a row only where it knows what they stand for", () => {
  it.each([2, 3, 4])(
    "over random histories of whole projects on %i computers",
    (computers) => {
      const kinds = new Map<string, { n: number; shortest: string }>();
      let changed = 0;
      for (let seed = from; seed < from + seeds; seed += 1) {
        const { faults, tally } = playJoined(seed, computers, steps);
        changed += tally.grown;
        for (const [fault, trail] of faults) {
          const had = kinds.get(fault);
          const shortest = !had || trail.length < had.shortest.length ? trail : had.shortest;
          kinds.set(fault, { n: (had?.n ?? 0) + 1, shortest });
        }
      }
      if (process.env.RT_LOG)
        console.log([...kinds].map(([kind, { n, shortest }]) => `${kind} ×${n}\n    ${shortest}`).join("\n"));
      expect(changed).toBeGreaterThan(0);
      expect([...kinds].filter(([kind]) => !KNOWN.test(kind))).toEqual([]);
    },
    3_000_000,
  );
});
