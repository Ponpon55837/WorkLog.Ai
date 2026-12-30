import { afterAll, describe, expect, it } from "vitest";
import { cleanup, playAlike } from "./alike-items.js";

afterAll(cleanup);
const seeds = Number(process.env.RT_SEEDS ?? 40);
const from = Number(process.env.RT_FROM ?? 1);
const steps = Number(process.env.RT_STEPS ?? 6);

describe("an item two computers count alike and give another status", () => {
  it.each([2, 3])(
    "is not lost or changed unasked, on %i computers",
    (computers) => {
      const kinds = new Map<string, { n: number; shortest: string }>();
      const tally = new Map<string, number>();
      for (let seed = from; seed < from + seeds; seed += 1) {
        for (const [kind, text] of playAlike(seed, computers, steps, tally)) {
          const had = kinds.get(kind);
          kinds.set(kind, {
            n: (had?.n ?? 0) + 1,
            shortest: !had || text.length < had.shortest.length ? text : had.shortest,
          });
        }
      }
      if (process.env.RT_LOG) {
        const told = [...kinds].map(([kind, { n, shortest }]) => `${kind} ×${n}\n    ${shortest}`);
        console.log(`ALIKE ${computers} ${JSON.stringify(Object.fromEntries(tally))}\n${told.join("\n")}`);
      }
      expect([...kinds]).toEqual([]);
      expect(tally.size).toBeGreaterThan(0);
    },
    3_000_000,
  );
});
