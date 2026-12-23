import { describe, expect, it } from "vitest";
import { clipToJsonWidth } from "../../packages/core/src/index.js";
import { randomFrom, randomText } from "../helpers/random-text.js";

const width = (text: string): number => JSON.stringify(text).length;
const isSplit = (text: string): boolean =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

describe("clipToJsonWidth", () => {
  it("prices what JSON writes, not what the string holds", () => {
    expect(clipToJsonWidth("abcdef", 8)).toEqual({ text: "abcdef", truncated: false });
    expect(clipToJsonWidth("abcdef", 7)).toEqual({ text: "abcd…", truncated: true });
    expect(clipToJsonWidth("\u0001\u0001\u0001", 20)).toEqual({ text: "\u0001\u0001\u0001", truncated: false });
    expect(clipToJsonWidth("\u0001\u0001\u0001", 19)).toEqual({ text: "\u0001\u0001…", truncated: true });
    expect(clipToJsonWidth('""""', 9)).toEqual({ text: '"""…', truncated: true });
  });

  it("never splits a surrogate pair", () => {
    // Room for one unit after "a": half a pair would fit by length.
    expect(clipToJsonWidth("a\u{1F333}\u{1F333}", 5)).toEqual({ text: "a…", truncated: true });
    expect(clipToJsonWidth("a\u{1F333}\u{1F333}", 6)).toEqual({ text: "a\u{1F333}…", truncated: true });
  });

  it("is empty when nothing fits, and an empty text is whole at any width", () => {
    expect(clipToJsonWidth("abc", 2)).toEqual({ text: "", truncated: true });
    expect(clipToJsonWidth("", 0)).toEqual({ text: "", truncated: false });
  });

  // For every text and width: within the width, whole exactly when it fits, else the longest prefix by code points.
  it.each(Array.from({ length: 8 }, (_, seed) => seed))("holds for random texts, seed %i", (seed) => {
    const random = randomFrom(seed);
    for (let round = 0; round < 400; round += 1) {
      const text = randomText(random, random(60));
      const limit = 3 + random(120);
      const cut = clipToJsonWidth(text, limit);
      expect(width(cut.text)).toBeLessThanOrEqual(limit);
      expect(cut.truncated).toBe(width(text) > limit);
      if (!cut.truncated) {
        expect(cut.text).toBe(text);
        continue;
      }
      const prefix = cut.text.slice(0, -1);
      expect(cut.text.endsWith("…") && text.startsWith(prefix)).toBe(true);
      if (!isSplit(text)) expect(isSplit(prefix)).toBe(false);
      const next = [...text.slice(prefix.length)][0]!;
      expect(width(`${prefix}${next}…`)).toBeGreaterThan(limit);
    }
  });
});
