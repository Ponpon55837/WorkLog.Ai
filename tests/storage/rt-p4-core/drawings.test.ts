import { appendFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { drawingHistories, randomDrawings, walkDrawings, type DrawingWalk } from "./drawings.js";
import { cleanup } from "./world.js";
afterAll(cleanup);

/** `RT_DRAWN=2x4,2x5` names the sets, `3x8r500` five hundred by chance, `RT_EVERY` takes one history of so many. */
const sets = (process.env.RT_DRAWN ?? "2x3,2x4").split(",");
const every = Number(process.env.RT_EVERY ?? (process.env.RT_DRAWN ? 1 : 10));
describe("the drawings of a Session against the edits each place was made knowing", () => {
  it.each(sets)(
    "%s",
    (set) => {
      const [computers, steps, chance] = set.split(/[xr]/).map(Number) as [number, number, number?];
      const all = chance
        ? randomDrawings(computers, steps, chance, Number(process.env.RT_SEED ?? 1))
        : drawingHistories(computers, steps).filter((_, i) => i % every === 0);
      const total: DrawingWalk = {
        histories: 0,
        imports: 0,
        told: 0,
        asked: { apart: 0, crossed: 0, untrue: 0 },
        wrong: [],
      };
      for (let at = 0; at < all.length; at += 500) {
        const part = walkDrawings(all.slice(at, at + 500), computers);
        for (const key of ["histories", "imports", "told"] as const) total[key] += part[key];
        for (const key of ["apart", "crossed", "untrue"] as const) total.asked[key] += part.asked[key];
        total.wrong.push(...part.wrong);
      }
      const kinds = new Map<string, DrawingWalk["wrong"]>();
      for (const found of total.wrong) kinds.set(found.kind, [...(kinds.get(found.kind) ?? []), found]);
      const shortest = [...kinds].map(([kind, found]) => {
        const [least] = found.sort((a, b) => a.steps - b.steps || a.text.length - b.text.length);
        return `${kind} ×${found.length}：${least!.text}`;
      });
      if (process.env.RT_LOG)
        appendFileSync(
          process.env.RT_LOG,
          `${set} 歷史 ${total.histories} 匯入 ${total.imports} 列出 ${JSON.stringify(total.asked)}\n${shortest.join("\n")}\n`,
        );
      expect(shortest).toEqual([]);
    },
    7_200_000,
  );
});
