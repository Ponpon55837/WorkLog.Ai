// #675: the one set of rules for where a private block lies in a Session's text. Every expected value is written out.
import { describe, expect, it } from "vitest";
import {
  cutToItems,
  isPrivateBlock,
  listItemsOfText,
  listTextOf,
  listTextRange,
  PRIVATE_SELECTION_FIELDS,
  privateBlocksOf,
  privateSelectionFieldOf,
  privateStretchesOf,
  projectListRow,
} from "../../packages/core/src/private-selection.js";

describe("privateSelectionFieldOf", () => {
  it("names the nine fields a selection can point at", () => {
    expect([...PRIVATE_SELECTION_FIELDS]).toEqual([
      "title",
      "summary",
      "workSummary.outcomes",
      "workSummary.scope",
      "workSummary.decisions",
      "workSummary.verification",
      "workSummary.nextSteps",
      "verification.summary",
      "verification.gaps",
    ]);
  });

  it("takes a name that is a field, the fallback for no name, and nothing for a name that is no field", () => {
    expect(privateSelectionFieldOf("workSummary.scope")).toBe("workSummary.scope");
    expect(privateSelectionFieldOf(undefined, "summary")).toBe("summary");
    expect(privateSelectionFieldOf(undefined)).toBeUndefined();
    expect(privateSelectionFieldOf("workSummary.nothing", "summary")).toBeUndefined();
  });
});

describe("the text of a list field", () => {
  it("is one item per trimmed non-empty line, and the items joined by a line break", () => {
    expect(listItemsOfText("  a \n\n b\n   \nc")).toEqual(["a", "b", "c"]);
    expect(listItemsOfText("")).toEqual([]);
    expect(listTextOf(["a", "b", "c"])).toBe("a\nb\nc");
    expect(listTextOf([])).toBe("");
  });
});

describe("listTextRange", () => {
  // "  ab \n\n cd" lists as "ab\ncd": 'a' is at 2 in the editor and 0 in the list, 'c' at 8 and 3.
  const text = "  ab \n\n cd";
  it("moves the offsets of a stretch into the text of the list", () => {
    expect(listTextRange(text, 2, 4)).toEqual({ start: 0, end: 2 });
    expect(listTextRange(text, 8, 10)).toEqual({ start: 3, end: 5 });
    expect(listTextRange(text, 3, 9)).toEqual({ start: 1, end: 4 });
  });

  it("moves an edge in dropped characters inward, and the list's line break is not in a stretch of its own", () => {
    expect(listTextRange(text, 0, 4)).toEqual({ start: 0, end: 2 });
    expect(listTextRange(text, 4, 10)).toEqual({ start: 3, end: 5 });
  });

  it("is undefined for a stretch with no character the list keeps", () => {
    expect(listTextRange(text, 4, 8)).toBeUndefined();
    expect(listTextRange(text, 5, 6)).toBeUndefined();
    expect(listTextRange("", 0, 0)).toBeUndefined();
    expect(listTextRange(text, 20, 30)).toBeUndefined();
  });
});

describe("isPrivateBlock", () => {
  const block = "<private>a</private>";
  it("accepts exactly one whole block, in any letter case", () => {
    expect(isPrivateBlock(block, 0, 20)).toBe(true);
    expect(isPrivateBlock(`x ${block} y`, 2, 22)).toBe(true);
    expect(isPrivateBlock("<PRIVATE>a</Private>", 0, 20)).toBe(true);
    expect(isPrivateBlock("<private>a<private>b</private>c</private>", 0, 41)).toBe(true);
  });

  it("refuses a stretch that is no integer range inside the text", () => {
    expect(isPrivateBlock(block, 0.5, 20)).toBe(false);
    expect(isPrivateBlock(block, 0, 20.5)).toBe(false);
    expect(isPrivateBlock(block, -1, 20)).toBe(false);
    expect(isPrivateBlock(block, 0, 21)).toBe(false);
    expect(isPrivateBlock(block, 5, 5)).toBe(false);
    expect(isPrivateBlock(block, 6, 2)).toBe(false);
  });

  it("refuses a stretch that does not begin with an opening tag or cuts a tag", () => {
    expect(isPrivateBlock(block, 9, 20)).toBe(false);
    expect(isPrivateBlock(`x${block}`, 0, 21)).toBe(false);
    expect(isPrivateBlock(block, 1, 20)).toBe(false);
    expect(isPrivateBlock(block, 0, 19)).toBe(false);
    expect(isPrivateBlock("<private>a", 0, 10)).toBe(false);
  });

  it("refuses a stretch whose closing tag is not the one that pairs with its opening tag", () => {
    expect(isPrivateBlock("<private>a<private>b</private>", 0, 30)).toBe(false);
    expect(isPrivateBlock(`${block}${block}`, 0, 40)).toBe(false);
    expect(isPrivateBlock("<private>a</private>b</private>", 0, 31)).toBe(false);
  });
});

describe("privateBlocksOf", () => {
  it("is every outermost whole block, in order", () => {
    expect(privateBlocksOf("a <private>b</private> c <private>d</private>")).toEqual([
      { start: 2, end: 22 },
      { start: 25, end: 45 },
    ]);
    expect(privateBlocksOf("<private>a<private>b</private>c</private>")).toEqual([{ start: 0, end: 41 }]);
    expect(privateBlocksOf("no block")).toEqual([]);
  });

  it("ignores a tag that pairs with nothing", () => {
    expect(privateBlocksOf("</private>a<private>b</private>")).toEqual([{ start: 11, end: 31 }]);
    expect(privateBlocksOf("<private>a<private>b</private>")).toEqual([]);
    expect(privateBlocksOf("<private>a")).toEqual([]);
  });

  it("offers only blocks that pass isPrivateBlock", () => {
    const text = "x <private>a<private>b</private>c</private> y <private>d</private> </private>";
    for (const { start, end } of privateBlocksOf(text)) expect(isPrivateBlock(text, start, end)).toBe(true);
  });
});

describe("cutToItems", () => {
  it("is the intersection of each block with each item of the joined text, empty ones left out", () => {
    const items = ["ab", "", "c\nd", "efg"];
    // o = 0, 3, 4, 8 in "ab\n\nc\nd\nefg".
    expect(
      cutToItems(items, [
        [1, 6],
        [9, 10],
      ]),
    ).toEqual([[[1, 2, 0]], [], [[0, 2, 0]], [[1, 2, 1]]]);
    expect(cutToItems(items, [])).toEqual([[], [], [], []]);
  });
});

describe("projectListRow", () => {
  const before = ["one", "two", "two"];
  const after = ["ONE", "TWO", "2"];

  it("gives a row the item now at its own place, also where two items hold the same words", () => {
    expect(before.map((text, position) => projectListRow(before, after, { position, text }))).toEqual(after);
  });

  it("is undefined for a row whose words are not those of its place", () => {
    expect(projectListRow(before, after, { position: 0, text: "two" })).toBeUndefined();
  });

  it("is undefined for a place the list does not have", () => {
    for (const position of [-1, 3, 0.5]) {
      expect(projectListRow(before, after, { position, text: "one" }), String(position)).toBeUndefined();
    }
  });

  it("refuses a list whose length changed", () => {
    expect(() => projectListRow(before, ["ONE"], { position: 0, text: "one" })).toThrow(RangeError);
  });
});

describe("privateStretchesOf", () => {
  const stretches = (text: string) => privateStretchesOf(text).map(({ start, end }) => text.slice(start, end));

  it.each<[string, string[]]>([
    ["", []],
    ["no tag", []],
    ["a <private>b</private> c <PRIVATE>d</private>", ["<private>b</private>", "<PRIVATE>d</private>"]],
    ["<private>a <private>b</private> c</private> d", ["<private>a <private>b</private> c</private>"]],
    ["a <private>b", ["<private>b"]],
    ["a</private> b", ["a</private>"]],
    ["<private>a</private> b</private> c", ["<private>a</private> b</private>"]],
    [
      "<private>a</private> <private>b <private>c</private>",
      ["<private>a</private>", "<private>b <private>c</private>"],
    ],
    ["a</private><private>b</private><private>c", ["a</private>", "<private>b</private>", "<private>c"]],
  ])("covers what the tags of %j may have been meant to cover", (text, expected) => {
    expect(stretches(text)).toEqual(expected);
  });

  it("holds every range a person can select, for every order of five tags", () => {
    for (let order = 0; order < 2 ** 5; order += 1) {
      const text = [0, 1, 2, 3, 4].map((at) => `${at}${(order >> at) % 2 ? "<private>" : "</private>"}`).join("");
      const found = privateStretchesOf(text);
      for (let start = 0; start < text.length; start += 1)
        for (let end = start + 1; end <= text.length; end += 1)
          if (isPrivateBlock(text, start, end))
            expect(
              found.filter((stretch) => stretch.start <= start && end <= stretch.end),
              text,
            ).toHaveLength(1);
      for (let at = 1; at < found.length; at += 1) expect(found[at]!.start).toBeGreaterThanOrEqual(found[at - 1]!.end);
    }
  });
});
