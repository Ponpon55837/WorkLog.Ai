import { describe, expect, it } from "vitest";
import { sliceWholeCharacters } from "../../packages/core/src/index.js";

describe("a slice at any two offsets", () => {
  it("is the plain slice without the pair a cut falls inside", () => {
    const text = "a\u{1F600}b\u{1F600}";
    expect(sliceWholeCharacters(text, 0)).toBe(text);
    expect(sliceWholeCharacters(text, 1, 3)).toBe("\u{1F600}");
    expect(sliceWholeCharacters(text, 0, 2)).toBe("a");
    expect(sliceWholeCharacters(text, 2, 5)).toBe("b");
  });
});
