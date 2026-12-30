import { afterAll, describe, it } from "vitest";
import { OPS, play } from "./fuzz.js";
import { cleanup } from "./world.js";
afterAll(cleanup);
const seeds = Number(process.env.RT_SEEDS ?? 40),
  from = Number(process.env.RT_FROM ?? 1);
const without = (process.env.RT_WITHOUT ?? "").split(",");
describe("whole projects", () => {
  for (const computers of [2, 3])
    it(`${computers} computers`, () => {
      const kinds = new Map<string, { n: number; text: string }>();
      let imports = 0,
        edits = 0;
      for (let seed = from; seed < from + seeds; seed += 1) {
        const out = play(seed, {
          computers,
          steps: Number(process.env.RT_STEPS ?? 25),
          ops: Object.keys(OPS).filter((o) => !without.includes(o)),
        });
        imports += out.imports;
        edits += out.edits;
        for (const { kind, text } of out.found) {
          const key = `${kind} ${/⇒ (\w+)/.exec(text)?.[1] ?? ""}`,
            had = kinds.get(key);
          kinds.set(key, { n: (had?.n ?? 0) + 1, text: !had || text.length < had.text.length ? text : had.text });
        }
      }
      console.log(
        `FUZZ ${computers}: ${seeds} histories, ${imports} imports, ${edits} edited rows\n${[...kinds].map(([k, v]) => `${k} ×${v.n}\n    ${v.text}`).join("\n")}`,
      );
    }, 3_000_000);
});
