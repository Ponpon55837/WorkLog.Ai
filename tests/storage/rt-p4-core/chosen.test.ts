import { afterAll, describe, expect, it, vi } from "vitest";
import { CHOSEN_OPS, playChosen } from "./chosen.js";
import { cleanup } from "./world.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../../helpers/seeded-ids.js")).seededIds(await original()));

afterAll(cleanup);
const seeds = Number(process.env.RT_SEEDS ?? 25);
const from = Number(process.env.RT_FROM ?? 1);
const steps = Number(process.env.RT_STEPS ?? 20);
const only = process.env.RT_ONLY?.split(",");
const without = (process.env.RT_WITHOUT ?? "").split(",");

/** Told by the Session, or by the next import of the same file; no change of either side goes unsaid. */
const KNOWN = ["只列出所屬工作 outstanding_items", "重匯才問 outstanding_items", "重匯才問 sessions"];

describe("whole projects, each question answered", () => {
  it.each([2, 3])(
    "%i computers",
    (computers) => {
      const kinds = new Map<string, { n: number; text: string }>();
      const tally = { imports: 0, asked: 0, answered: 0, kept: 0, sides: {} };
      for (let seed = from; seed < from + seeds; seed += 1) {
        const ops = (only ?? Object.keys(CHOSEN_OPS)).filter((name) => !without.includes(name));
        const seen = new Set<string>();
        for (const { kind, text } of playChosen(seed, { computers, steps, ops }, tally)) {
          const key = `${kind} ${/⇒ (\w+)/.exec(text)?.[1] ?? ""}`;
          const had = kinds.get(key);
          const n = (had?.n ?? 0) + (seen.has(key) ? 0 : 1);
          seen.add(key);
          kinds.set(key, { n, text: !had || text.length < had.text.length ? text : had.text });
        }
      }
      expect([...kinds].filter(([kind]) => !KNOWN.some((known) => kind.includes(known)))).toEqual([]);
      expect(tally.answered).toBeGreaterThan(0);
      if (process.env.RT_LOG)
        console.log(
          `CHOSEN ${computers}: ${seeds} ${JSON.stringify(tally)}\n${[...kinds].map(([k, v]) => `${k} ×${v.n}\n    ${v.text}`).join("\n")}`,
        );
    },
    3_000_000,
  );
});
