import { describe, expect, it } from "vitest";
import { lowercaseSpans } from "../../packages/core/src/index.js";

/** `İ` is one code unit and its lowercase is two, so every offset after it moves by one in the lowercased text. */
describe("a span of the lowercased text", () => {
  it("maps back to the characters it was found in", () => {
    const text = "aİ\u{1F600}İneedle";
    const lower = text.toLowerCase();
    for (const term of ["a", "i", "\u{1F600}", "needle", "i\u0307n"]) {
      for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + 1)) {
        const { start, end } = lowercaseSpans(text)(at, at + term.length);
        expect(text.slice(start, end).toLowerCase()).toContain(term);
      }
    }
  });

  it("is itself when lowercasing keeps the length", () => {
    expect(lowercaseSpans("Needle")(2, 4)).toEqual({ start: 2, end: 4 });
  });

  it("ends at the end of the text when it runs past it", () => {
    expect(lowercaseSpans("aİ")(9, 12)).toEqual({ start: 2, end: 2 });
  });
});
