import { describe, expect, it } from "vitest";
import { lowercaseSpans } from "../../packages/core/src/lowercase-offsets.js";
import { windowExcerpt } from "../../packages/storage/src/excerpt-window.js";
import { excerptAround } from "../../packages/storage/src/search-text.js";

/** `İ` is one code unit and its lowercase is two, so every offset after it moves by one in the lowercased text. */
const TEXT = `${"İ".repeat(300)} ${"x ".repeat(100)}needle ${"y ".repeat(100)}`;

describe("excerpts of a text whose lowercase is longer", () => {
  it("maps a span back to the characters it was found in", () => {
    const text = "aİ😀İneedle";
    const lower = text.toLowerCase();
    for (const term of ["a", "i", "😀", "needle", "i\u0307n"]) {
      for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + 1)) {
        const { start, end } = lowercaseSpans(text)(at, at + term.length);
        expect(text.slice(start, end).toLowerCase()).toContain(term);
      }
    }
  });

  it("holds the matched word", () => {
    expect(excerptAround(TEXT, ["needle"], 60)).toContain("needle");
    expect(excerptAround(TEXT, ["needle"], 60, 10)).toContain("needle");
    expect(windowExcerpt(TEXT, ["needle"], 60).text).toContain("needle");
  });
});
