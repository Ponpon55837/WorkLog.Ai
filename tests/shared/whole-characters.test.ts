import { describe, expect, it } from "vitest";
import { truncateText } from "../../packages/shared/src/index.js";

/** A lone half of a surrogate pair, which is not a character. */
const BROKEN = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const FACE = "\u{1F600}";
const TEXTS = [FACE.repeat(8), `a${FACE.repeat(8)}`];

describe("cutting text that holds characters of two code units", () => {
  it("never keeps half of one", () => {
    for (let limit = 2; limit <= 9; limit += 1) {
      for (const text of TEXTS) {
        expect(truncateText(text, limit)).not.toMatch(BROKEN);
        expect(truncateText(text, limit).length).toBeLessThanOrEqual(limit);
      }
    }
  });
});
