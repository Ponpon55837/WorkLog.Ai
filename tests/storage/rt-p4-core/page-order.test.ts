import { describe, expect, it } from "vitest";
import { walkPageOrder, WRONGS, type Setting, type Wrong } from "./page-order.js";

/** Every choice of a clock far behind, right or far ahead. */
const clocksOf = (computers: number) =>
  Array.from({ length: 3 ** computers }, (_, code) =>
    Array.from({ length: computers }, (_unused, i) => [-50, 0, 50][Math.floor(code / 3 ** i) % 3]!),
  );
const PROPOSED = { save: "after the last", compare: "current" } as const;
const TRIED = { save: "after every one", compare: "history" } as const;

function walk(
  computers: number,
  depth: number,
  rules: Pick<Setting, "save" | "compare">,
  start: Partial<Setting> = {},
) {
  const total = Object.fromEntries(WRONGS.map((name) => [name, 0])) as Record<Wrong, number>;
  let shortest = Infinity;
  for (const clocks of clocksOf(computers)) {
    for (const laterIdLast of [true, false]) {
      const { wrong } = walkPageOrder({ clocks, released: [], laterIdLast, ...rules, ...start }, depth);
      for (const name of WRONGS) {
        total[name] += wrong[name].count;
        if (wrong[name].count > 0) shortest = Math.min(shortest, wrong[name].shortest.split("，").length);
      }
    }
  }
  return { total, shortest };
}
const NONE = Object.fromEntries(WRONGS.map((name) => [name, 0]));

describe("the order of a page's versions proposed in 75d594355", () => {
  it("is right where every version was saved by it, however far the clocks are off", () => {
    expect(walk(2, 7, PROPOSED).total).toEqual(NONE);
    expect(walk(3, 5, PROPOSED).total).toEqual(NONE);
  });

  it("puts back a text of 1.7 dated before the one it was saved over, in three steps", () => {
    const { total, shortest } = walk(3, 5, PROPOSED, { legacy: true });
    expect(shortest).toBe(3);
    for (const name of WRONGS) expect(total[name]).toBeGreaterThan(0);
  });

  it("does not where the latest time of each history is compared first", () => {
    expect(walk(3, 5, TRIED, { legacy: true }).total).toEqual(NONE);
    expect(walk(3, 5, TRIED).total).toEqual(NONE);
  });

  it("puts back fewer that way beside a computer still at 1.7, and none saved by a computer that is not", () => {
    const start = { legacy: true, released: [2] };
    const [proposed, tried] = [walk(3, 5, PROPOSED, start), walk(3, 5, TRIED, start)];
    expect(proposed.total["text saved by the proposal lost"]).toBeGreaterThan(0);
    expect(tried.total["text saved by the proposal lost"]).toBe(0);
    expect(tried.total[WRONGS[0]]).toBeLessThan(proposed.total[WRONGS[0]]);
  });
});
