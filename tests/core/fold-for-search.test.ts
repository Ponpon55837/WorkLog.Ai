import { describe, expect, it } from "vitest";
import { foldForSearch } from "../../packages/core/src/fold-for-search.js";
import { foldedCharacters } from "../helpers/fold-truth.js";

const LAST_CODE_POINT = 0x10ffff;
/** What stands before and after a character: nothing, a letter, a sigma, a wide letter, a mark that lowercasing looks past. */
const NEIGHBOURS = ["", "A", "Σ", "Ａ", "\u0307"];

/** Every code point but the halves of a pair, which no whole text holds. */
function* characters(): Generator<string> {
  for (let code = 0; code <= LAST_CODE_POINT; code += 1) {
    if (code < 0xd800 || code > 0xdfff) yield String.fromCodePoint(code);
  }
}

describe("foldForSearch", () => {
  it("folds every character the same whatever stands beside it, so a piece of a text is found in it", () => {
    const alone = [...characters()].map((character) => ({ character, folded: foldForSearch(character) }));
    const unlike: string[] = [];
    for (const before of NEIGHBOURS) {
      for (const after of NEIGHBOURS) {
        const start = foldForSearch(before);
        const end = foldForSearch(after);
        for (const { character, folded } of alone) {
          const joined = before + character + after;
          if (foldForSearch(joined) !== start + folded + end) unlike.push(joined);
        }
      }
    }
    expect(unlike).toEqual([]);
  }, 60_000);

  it("is one text for the cases of a letter, and for the three sigmas", () => {
    expect(foldForSearch("Исправить ÜBERLAUF")).toBe("исправить überlauf");
    expect(foldForSearch("ΟΔΟΣ")).toBe(foldForSearch("οδος"));
    expect(foldForSearch("Σσς")).toBe("σσσ");
  });

  it("is one text for the two widths of an ASCII character and of a space", () => {
    expect(foldForSearch("閘門２號（二）　Ａ－１")).toBe("閘門2號(二) a-1");
    expect(foldForSearch("！＂，＼～")).toBe('!",\\~');
  });

  it("makes one character of two only by case and by those two widths", () => {
    const unlike = [...characters()].filter((character) => foldForSearch(character) !== foldedCharacters(character));
    expect(unlike).toEqual([]);
    expect(["ｱ", "①", "㎡", "￥", "ﬁ", "e\u0301"].map(foldForSearch)).toEqual(["ｱ", "①", "㎡", "￥", "ﬁ", "e\u0301"]);
  });

  it("keeps the number of code units of a wide character, so a place found is a place in the text", () => {
    const wide = [...characters()].filter((character) => /[\uff01-\uff5e\u3000]/.test(character));
    expect(wide).toHaveLength(95);
    expect(foldForSearch(wide.join(""))).toHaveLength(95);
  });
});
