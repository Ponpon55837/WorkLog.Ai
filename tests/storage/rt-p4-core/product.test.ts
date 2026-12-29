import { afterAll, describe, expect, it } from "vitest";
import { alphabet, histories, type Letter } from "./model.js";
import { SUBJECTS, walk } from "./product.js";
import { cleanup } from "./world.js";
afterAll(cleanup);
/** `RT_FULL=1` walks every history; without it one of each `RT_EVERY`. */
const names = (process.env.RT_SUBJECTS ?? Object.keys(SUBJECTS).join(",")).split(",");
const every = Number(process.env.RT_EVERY ?? (process.env.RT_FULL ? 1 : 40));
/** `RT_STREAM=1` hands the store the streaming reader's rows instead of the whole bundle. */
const streamed = process.env.RT_STREAM === "1";
const sets = (process.env.RT_SETS ?? "2x7,2x5m,3x5").split(",");
describe("the product against the sets of edits", () => {
  for (const name of names)
    for (const set of sets) {
      const [, computers, steps, merges] = /^(\d)x(\d)(m?)$/.exec(set)!;
      // The Knowledge a decision was made into is not counted: finding H1.
      (name === "promotions" ? it.fails : it)(
        `${name} ${set}`,
        () => {
          const all: Letter[][] = [
            ...histories(alphabet(Number(computers), merges === "m"), Number(steps), Number(computers)),
          ].filter((_, i) => i % every === 0);
          const total = { histories: 0, steps: 0, edits: 0, wrong: [] as string[] };
          for (let at = 0; at < all.length; at += 1000) {
            const part = walk(name, all.slice(at, at + 1000), Number(computers), streamed);
            for (const key of ["histories", "steps", "edits"] as const) total[key] += part[key];
            total.wrong.push(...part.wrong);
          }
          const kinds = new Map<string, [number, string]>();
          for (const w of total.wrong) {
            const kind = w
              .replace(/^.*?: /, "")
              .replace(/\d+/g, "#")
              .slice(0, 60);
            const had = kinds.get(kind);
            kinds.set(kind, [(had?.[0] ?? 0) + 1, !had || w.length < had[1].length ? w : had[1]]);
          }
          console.log(
            `PRODUCT ${name} ${set}: ${total.histories} histories, ${total.steps} steps, ${total.edits} edits, ${total.wrong.length} mismatches ${JSON.stringify([...kinds.values()].slice(0, 6))}`,
          );
          expect(total.wrong.slice(0, 5)).toEqual([]);
        },
        3_000_000,
      );
    }
});
