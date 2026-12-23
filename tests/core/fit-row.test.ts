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

  it("keeps what the row itself says is left out when that list is shown whole", () => {
    const row = { later: ["a"], laterOmitted: 7, references: ["b".repeat(80)] };
    const form: RowForm<typeof row> = {
      lists: [
        { key: "later", mark: (own, total, shown) => ({ laterOmitted: own.laterOmitted + total - shown }) },
        { key: "references" },
      ],
    };
    expect(fitRow(row, width(row) - 1, form)).toEqual({ ...row, references: [] });
  });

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

describe("the one width all texts of a row are cut to", () => {
  interface Loose {
    id: string;
    at: string;
    title?: string;
    note: unknown;
    textTruncated?: true;
    titleTruncated?: true;
  }
  const LOOSE: RowForm<Loose> = { lists: [], textMarks: { title: "titleTruncated" } };
  const leaves = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : typeof value === "object" && value !== null
        ? Object.values(value).flatMap(leaves)
        : [];

  it.each(Array.from({ length: 20 }, (_, seed) => seed))(
    "is the widest that fits, for texts at any depth: seed %i",
    (seed) => {
      const random = randomFrom(seed + 1_000);
      for (let round = 0; round < 40; round += 1) {
        // One character of JSON per unit, so a cut text is exactly as wide as it may be.
        const text = () => "x".repeat(random(4) === 0 ? random(3_000) : random(60));
        const row: Loose = {
          id: "0".repeat(36),
          at: "2026-01-01T00:00:00.000Z",
          ...(random(2) === 0 && { title: text() }),
          note: { any: [text(), { deep: text(), count: random(9), none: null }], other: text() },
        };
        const room = 450 + random(2_000);
        const shown = fitRow(row, room, LOOSE);
        if (width(row) <= room) {
          expect(shown).toBe(row);
          continue;
        }
        // L by its definition, one candidate at a time.
        const widths = leaves(row).map(width);
        const marked = width({ ...row, textTruncated: true, titleTruncated: true });
        const taken = (limit: number) => widths.reduce((sum, each) => sum + Math.min(each, limit) - each, marked);
        let limit = 2;
        while (taken(limit + 1) <= room) limit += 1;
        const expected = leaves(row).map((each) =>
          width(each) <= limit ? each : limit < 3 ? "" : `${"x".repeat(limit - 3)}…`,
        );
        expect(leaves(shown)).toEqual(expected);
        expect(width(shown)).toBeLessThanOrEqual(room);
        expect(shown.titleTruncated === true).toBe(shown.title !== row.title);
        expect(shown.textTruncated === true).toBe(JSON.stringify(shown.note) !== JSON.stringify(row.note));
      }
    },
  );

  it("cuts an id only when it is wider than L itself, and says so", () => {
    const row: Loose = { id: "i".repeat(5_000), at: "2026-01-01T00:00:00.000Z", title: "Title", note: null };
    const shown = fitRow(row, 1_000, LOOSE);
    expect(shown).toEqual({ ...row, id: expect.stringMatching(/^i+…$/), textTruncated: true });
    expect(width(shown)).toBe(1_000 - width("titleTruncated") - width(true) - 2);
  });
});

it("empties only what is wider than an id when no width can make the row fit", () => {
  const row = { id: "0".repeat(36), title: "t".repeat(37), body: "b".repeat(900) };
  for (const room of [-5_000, 0, 40]) {
    expect(fitRow(row, room, { lists: [] })).toEqual({ ...row, title: "", body: "", textTruncated: true });
  }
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

  it("takes the room from the page's own frame when the read names no wider one", () => {
    const { budget } = fittedBudget({
      capacity: 1_000,
      frame: () => 100,
      row: (item: { body: string }) => item,
      form: { lists: [] },
    });
    expect(budget.frame({}) + budget.weigh({ body: "b".repeat(2_000) })).toBe(1_000);
  });
});
