import { describe, expect, it } from "vitest";
import { windowExcerpt } from "../../packages/storage/src/excerpt-window.js";
import { excerptAround } from "../../packages/storage/src/search-text.js";

/** `İ` is one code unit and its lowercase is two, so every offset after it moves by one in the lowercased text. */
const TEXT = `${"İ".repeat(300)} ${"x ".repeat(100)}needle ${"y ".repeat(100)}`;

describe("excerpts of a text whose lowercase is longer", () => {
  it("holds the matched word", () => {
    expect(excerptAround(TEXT, ["needle"], 60)).toContain("needle");
    expect(excerptAround(TEXT, ["needle"], 60, 10)).toContain("needle");
    expect(windowExcerpt(TEXT, ["needle"], 60).text).toContain("needle");
  });
});

describe("the excerpt of a search hit", () => {
  // The words are those of the search's own index, which has read the wide forms as plain ones.
  it.each([
    ["v2", "ｖ２"],
    ["δρομος", "ΔΡΟΜΟΣΑ"],
    ["閘門", "閘門"],
  ])("is cut where %s stands as %s", (word, written) => {
    const text = `${"x ".repeat(200)}${written} ${"y ".repeat(200)}`;
    expect(excerptAround(text, [word], 60)).toContain(written);
    expect(excerptAround(text, [word], 60, 10)).toContain(written);
  });
});
