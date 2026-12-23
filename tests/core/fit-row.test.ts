import { describe, expect, it } from "vitest";
import { fitRow, fittedBudget, type RowForm } from "../../packages/core/src/index.js";
import { randomFrom, randomText } from "../helpers/random-text.js";

// `fitRow`: row = f + the longest prefix of its lists, k = max{ j : f + w1 + ... + wj <= R }.
//   I2  W(row) <= R     I4  a mark if and only if something was cut, and the mark tells how much there was

interface Row {
  id: string;
  title: string;
  body: string;
  first: string[];
  second?: Array<{ path: string }>;
  secondCount?: number;
  third: string[];
  thirdCount: number;
  textTruncated?: true;
}
const FORM: RowForm<Row> = {
  lists: [
    { key: "first", mark: (_row, total) => ({ firstCount: total }) as Partial<Row> },
    { key: "second", mark: (_row, total) => ({ secondCount: total }) },
    { key: "third" },
  ],
  textMarks: { textTruncated: true },
  texts: (row, cut) => ({ ...row, body: cut(row.body), title: cut(row.title), textTruncated: true }),
};
const width = (value: unknown): number => JSON.stringify(value).length;

function randomRow(random: (bound: number) => number): Row {
  const list = (most: number, units: number) =>
    Array.from({ length: random(most) }, () => randomText(random, random(units)));
  const third = list(12, 60);
  return {
    id: "row",
    title: randomText(random, random(40)),
    body: randomText(random, random(5) === 0 ? 900 : random(120)),
    first: list(8, 40),
    ...(random(4) > 0 && { second: list(8, 60).map((path) => ({ path })) }),
    third,
    thirdCount: third.length,
  };
}

/** What a cut text shows: all of it, or a prefix that ends between code points with "…" after it. */
function expectText(shown: string, stored: string): boolean {
  if (shown === stored) return false;
  if (shown !== "") {
    expect(shown.endsWith("…")).toBe(true);
    const prefix = shown.slice(0, -1);
    expect(stored.startsWith(prefix)).toBe(true);
    expect(/[\ud800-\udbff]$/.test(prefix)).toBe(false);
  }
  return true;
}

describe("a row wider than its room", () => {
  it.each(Array.from({ length: 40 }, (_, seed) => seed))(
    "fits, keeps the longest prefix and says so: seed %i",
    (seed) => {
      const random = randomFrom(seed);
      for (let round = 0; round < 40; round += 1) {
        const row = randomRow(random);
        const before = structuredClone(row);
        const room = 160 + random(1_800);
        const shown = fitRow(row, room, FORM) as Row & { firstCount?: number };
        expect(row).toEqual(before);
        if (width(row) <= room) {
          expect(shown).toBe(row);
          continue;
        }
        expect(width(shown)).toBeLessThanOrEqual(room);
        const cutText = [expectText(shown.body, row.body), expectText(shown.title, row.title)].includes(true);
        expect(shown.textTruncated === true).toBe(cutText);

        const items = [...row.first, ...(row.second ?? []), ...row.third];
        const kept = [...shown.first, ...(shown.second ?? []), ...shown.third];
        expect(kept).toEqual(items.slice(0, kept.length));
        expect(shown.firstCount).toBe(shown.first.length < row.first.length ? row.first.length : undefined);
        expect(shown.secondCount).toBe(
          (shown.second?.length ?? 0) < (row.second?.length ?? 0) ? row.second!.length : undefined,
        );
        expect(shown.thirdCount).toBe(row.third.length);

        // The longest prefix: with every mark counted, the row one item longer does not fit. A cut text left no room.
        const prefix = (count: number) => {
          const second = row.first.length;
          const third = second + (row.second?.length ?? 0);
          return {
            ...shown,
            first: items.slice(0, Math.min(count, second)),
            firstCount: row.first.length,
            ...(row.second && { second: items.slice(second, Math.min(count, third)), secondCount: row.second.length }),
            third: items.slice(third, count),
          };
        };
        expect(kept.length < items.length || cutText).toBe(true);
        if (kept.length < items.length) expect(width(prefix(kept.length + 1))).toBeGreaterThan(room);
        if (kept.length > 0) expect(width(prefix(kept.length))).toBeLessThanOrEqual(room);
      }
    },
  );

  it("fills its room to the last character, separators counted", () => {
    const first = ["a", "b", "c".repeat(40)];
    const row: Row = { id: "row", title: "", body: "", first, third: [], thirdCount: 0 };
    const marked = (shown: string[]) => width({ ...row, first: shown, firstCount: 3 });
    expect(fitRow(row, marked(["a", "b"]), FORM).first).toEqual(["a", "b"]);
    expect(fitRow(row, marked(["a", "b"]) - 1, FORM).first).toEqual(["a"]);
  });

  it("cuts a text by no more than what is over", () => {
    const row: Row = { id: "row", title: "title", body: "b".repeat(500), first: ["a"], third: [], thirdCount: 0 };
    const shown = fitRow(row, 400, FORM);
    expect(shown.title).toBe("title");
    expect(shown.body.endsWith("…")).toBe(true);
    // The list keeps what is left beside the cut text: nothing.
    expect(shown.first).toEqual([]);
    expect(width(shown)).toBe(400);
  });
});

describe("a budget whose rows are fitted", () => {
  it("gives a row the same room on a page with a wider frame (I3)", () => {
    const frame = ({ total }: { total?: number }) => 100 + (total === undefined ? 0 : 20);
    const row = { id: "row", title: "", body: "b".repeat(2_000), first: [], third: [], thirdCount: 0 } as Row;
    const read = (total?: number) => {
      const fitted = fittedBudget({
        capacity: 1_000,
        frame,
        rowFrame: () => frame({ total: 1 }),
        row: (item: Row) => item,
        form: { ...FORM, lists: [] },
      });
      const used = fitted.budget.frame(total === undefined ? {} : { total });
      const weight = fitted.budget.weigh(row);
      // On the widest frame the cut row fills the answer to its last character.
      expect(used + weight).toBe(total === undefined ? 980 : 1_000);
      return fitted.row(row);
    };
    expect(read(7)).toEqual(read());
  });
});
