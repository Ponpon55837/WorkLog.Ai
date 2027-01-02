import { describe, expect, it } from "vitest";
import {
  normalizeDecisionText,
  pairRewordedItems,
  pairSameWords,
  rankBy,
} from "../../packages/core/src/outstanding-item-matching.js";

interface Row {
  id: string;
  position: number;
  text: string;
  closed?: boolean;
  hidden?: boolean;
}

const row = (id: string, position: number, text: string, state: Pick<Row, "closed" | "hidden"> = {}): Row => ({
  id,
  position,
  text,
  ...state,
});
const pairedIds = (texts: string[], rows: Row[], keep?: (left: Row, right: Row) => number) =>
  pairSameWords(texts, rows, keep).map((paired) => paired?.id);

describe("rankBy", () => {
  const rank = rankBy<Row>(
    (item) => item.closed === true,
    (item) => item.hidden === true,
  );

  it("puts the row a tier holds for after the other, the first tier before the second", () => {
    const rows = [
      row("both", 0, "x", { closed: true, hidden: true }),
      row("closed", 1, "x", { closed: true }),
      row("hidden", 2, "x", { hidden: true }),
      row("open", 3, "x"),
    ];
    expect([...rows].sort(rank).map((item) => item.id)).toEqual(["open", "hidden", "closed", "both"]);
  });

  it("leaves rows no tier tells apart level", () => {
    expect(rank(row("a", 0, "x", { closed: true }), row("b", 1, "y", { closed: true }))).toBe(0);
  });
});

describe("pairSameWords", () => {
  it("gives each text the row of its words, and none where no row has them", () => {
    expect(pairedIds(["second", "new", "first"], [row("a", 0, "first"), row("b", 1, "second")])).toEqual([
      "b",
      undefined,
      "a",
    ]);
  });

  it("pairs the k-th text of some words with their k-th row by position, then id, and no row twice", () => {
    const rows = [row("late", 7, "same"), row("z", 2, "same"), row("b", 2, "same"), row("c", 2, "same")];
    for (const stored of [rows, [...rows].reverse()]) {
      expect(pairedIds(["same", "other", "same", "same", "same", "same"], stored)).toEqual([
        "b",
        undefined,
        "c",
        "z",
        "late",
        undefined,
      ]);
    }
  });

  it("lets the rank choose which rows a shorter list keeps, and the position their order", () => {
    const rows = [
      row("closed", 0, "same", { closed: true }),
      row("second", 2, "same"),
      row("first", 1, "same", { hidden: true }),
    ];
    const keep = rankBy<Row>(
      (item) => item.closed === true,
      (item) => item.hidden === true,
    );
    expect(pairedIds(["same"], rows)).toEqual(["closed"]);
    expect(pairedIds(["same"], rows, keep)).toEqual(["second"]);
    expect(pairedIds(["same", "same"], rows, keep)).toEqual(["first", "second"]);
    expect(pairedIds(["same", "same", "same"], rows, keep)).toEqual(["closed", "first", "second"]);
  });
});

describe("pairRewordedItems between level candidates", () => {
  const text = "Verify the synthetic orbit";

  it("gives a row the first of two texts as far from it", () => {
    const next = [
      { index: 2, text },
      { index: 0, text },
    ];
    expect(pairRewordedItems([{ id: "a", position: 1, text }], next).map((pair) => pair.index)).toEqual([0]);
  });

  it("gives a text the row of the lower id, whichever is stored first", () => {
    const previous = ["a", "b"].map((id) => ({ id, position: 0, text }));
    for (const stored of [previous, [...previous].reverse()])
      expect(pairRewordedItems(stored, [{ index: 0, text }]).map((pair) => pair.id)).toEqual(["a"]);
  });
});

describe("normalizeDecisionText", () => {
  it.each([
    ["the same letter composed or not", "Cafe\u0301 first", "Café first"],
    ["white space around and between", "  Keep \n\t one  ", "Keep one"],
    ["one trailing full stop", "Keep one.", "Keep one"],
    ["one trailing full stop of Chinese", "保留一份。", "保留一份"],
    ["only the last of several", "Wait..", "Wait."],
  ])("drops what writing a text again changes: %s", (_, written, read) => {
    expect(normalizeDecisionText(written)).toBe(read);
  });

  it.each(["Keep v1.2 now", "Keep one!", "keep One", "ＡＢＣ"])("keeps the words and their signs: %s", (text) => {
    expect(normalizeDecisionText(text)).toBe(text);
  });
});
