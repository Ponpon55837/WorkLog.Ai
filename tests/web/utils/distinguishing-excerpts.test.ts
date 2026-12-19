import { describe, expect, it } from "vitest";
import { distinguishingExcerpts } from "../../../apps/web/src/utils/distinguishing-excerpts";

// The editor's list of private blocks is read at 375 px, where the start of every block is the same `<private>` and
// the same value stem: the text shown for a block must therefore be a window that tells it from the others (#675).

const stem = "FICTIONAL-VALUE-THAT-IS-LONG-ENOUGH-TO-BE-CUT-";

/** Every pair of distinct texts shows distinct excerpts, whatever the floor. */
function pairwiseDistinct(texts: string[], floor: number): void {
  const shown = distinguishingExcerpts(texts, floor);
  expect(new Set(shown).size).toBe(new Set(texts).size);
}

describe("distinguishingExcerpts", () => {
  it("shows the differing end of two blocks that share a long beginning", () => {
    const texts = [`<private>${stem}ALPHA</private>`, `<private>${stem}BETA</private>`];
    const [first, second] = distinguishingExcerpts(texts, 8);
    expect(first).not.toBe(second);
    // The shared beginning is cut and the differing end is kept: the shorter of the two windows (the end is
    // `HA</private>` and `TA</private>`, the one letter before the shared `A</private>` being what differs).
    expect(first).toBe("…HA</private>");
    expect(second).toBe("…TA</private>");
  });

  it("shows the differing beginning of two blocks that share their end", () => {
    const texts = [`<private>A-${stem}</private>`, `<private>B-${stem}</private>`];
    const [first, second] = distinguishingExcerpts(texts, 8);
    expect(first).toBe("<private>A…");
    expect(second).toBe("<private>B…");
  });

  it("shows a single text whole when it is within the floor, and the floor's start of it otherwise", () => {
    expect(distinguishingExcerpts(["<private>x</private>"], 24)).toEqual(["<private>x</private>"]);
    const long = `<private>${stem}${stem}</private>`;
    expect(distinguishingExcerpts([long], 24)).toEqual([`${long.slice(0, 24)}…`]);
  });

  it("never shows fewer characters than the floor, even when one is enough to tell the texts apart", () => {
    const shown = distinguishingExcerpts([`<private>1${stem}</private>`, `<private>2${stem}</private>`], 12);
    for (const text of shown) expect(Array.from(text.replaceAll("…", "")).length).toBeGreaterThanOrEqual(12);
  });

  it("tells a text from one that continues it, and from one it continues", () => {
    pairwiseDistinct(["<private>ab</private>", "<private>ab</private> and <private>cd</private>"], 4);
    pairwiseDistinct(["a", "ab", "abc", "abcd", "xabcd"], 1);
  });

  it("agrees with comparing every pair, on random texts over a small alphabet (the sorted-neighbour claim)", () => {
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed;
    };
    for (let round = 0; round < 300; round += 1) {
      const texts = Array.from({ length: 2 + (next() % 6) }, () =>
        Array.from({ length: 1 + (next() % 12) }, () => "ab"[next() % 2]).join(""),
      );
      const floor = 1 + (next() % 3);
      const shown = distinguishingExcerpts(texts, floor);
      texts.forEach((text, index) => {
        const characters = Array.from(text);
        const others = texts.filter((_, other) => other !== index);
        const shared = (cut: (value: string) => string[]) =>
          Math.max(
            0,
            ...others.map((other) => {
              const a = cut(text);
              const b = cut(other);
              let at = 0;
              while (at < a.length && at < b.length && a[at] === b[at]) at += 1;
              return at;
            }),
          );
        const prefix = Math.max(floor, shared((value) => Array.from(value)) + 1);
        const suffix = Math.max(floor, shared((value) => Array.from(value).reverse()) + 1);
        const window = Math.min(prefix, suffix);
        const expected =
          window >= characters.length
            ? text
            : prefix <= suffix
              ? `${characters.slice(0, window).join("")}…`
              : `…${characters.slice(characters.length - window).join("")}`;
        expect(shown[index], JSON.stringify({ texts, floor, index })).toBe(expected);
      });
    }
  });
});
