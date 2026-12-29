import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { random } from "./fuzz.js";
import { EDITS, playOrigins } from "./origins.js";
import { base, cleanup, first, openPc, twin, type Pc } from "./world.js";

afterAll(cleanup);

/** Histories of `steps` moves by `RT_ORIGINS` = "computers x steps r how many", as "2x3r200,3x5r500". */
const RUNS = (process.env.RT_ORIGINS ?? "2x3r25,3x4r25").split(",").map((run) => run.split(/[xr]/u).map(Number));

describe("who made a decision, in random orders", () => {
  it.each(RUNS)(
    "%i computers, %i moves, %i histories",
    (computers, steps, histories) => {
      const names = ["A", "B", "C"].slice(0, computers);
      const DECISIONS = ["Keep it dry.", "Keep it cold."].map((text) => ({ text, origin: "agent_autonomous" }));
      const a = first("A", {
        diagrams: [],
        workSummary: {
          outcomes: ["The valve holds."],
          scope: ["src"],
          decisions: DECISIONS,
          verification: ["Checked."],
          nextSteps: [],
        },
      });
      const made = [a, ...names.slice(1).map((name) => twin(a, name))];
      for (const pc of made) pc.store.close();
      const kinds = new Map<string, { n: number; text: string }>();
      const [moves, r] = [
        names.flatMap((name) => [
          ...EDITS.map((what) => `${name}:${what}`),
          ...names.filter((to) => to !== name).flatMap((to) => [`${name}>${to}`, `${name}>${to}`]),
        ]),
        random(Number(process.env.RT_FROM ?? 1)),
      ];
      for (let n = 0; n < histories!; n += 1) {
        const pcs = Object.fromEntries(
          made.map((pc) => {
            const path = join(base, `origins-${n % 2}-${pc.name}.sqlite`);
            copyFileSync(pc.path, path);
            return [pc.name, openPc(pc.name, path, pc.projectId)];
          }),
        ) as Record<string, Pc>;
        const history = Array.from({ length: 1 + r(steps!) }, () => moves[r(moves.length)]!);
        for (const { kind, text } of playOrigins(pcs, history)) {
          const had = kinds.get(kind);
          kinds.set(kind, { n: (had?.n ?? 0) + 1, text: !had || text.length < had.text.length ? text : had.text });
        }
        for (const pc of Object.values(pcs)) pc.store.close();
      }
      const found = [...kinds].map(([kind, { n, text }]) => `${kind} ×${n}: ${text}`);
      if (process.env.RT_ORIGINS) console.log(found.join("\n"));
      // "restless" and "asked" are the M of session-writers.test.ts.
      expect(found.filter((one) => /^(?:overwritten|dropped)/u.test(one))).toEqual([]);
    },
    3_000_000,
  );
});
