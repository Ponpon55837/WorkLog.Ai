// The two one-pass matchers of relatedPending against the plain comparisons they stand for.
import { describe, expect, it } from "vitest";
import { createPathQueryCounter } from "../../packages/storage/src/path-query-counter.js";
import { createTermCounter } from "../../packages/storage/src/term-counter.js";

const ROUNDS = 20_000;

function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 8) % below;
  };
}

const fold = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

describe("terms counted in one pass", () => {
  const byIncludes = (terms: string[], text: string) => terms.filter((term) => fold(text).includes(term)).length;

  it.each([
    ["one term inside another, at its start, middle and end", ["he", "she", "hers", "e", "er"], "ushers"],
    ["a term found only by falling back", ["abcd", "bc", "c"], "xabcx"],
    ["a term that repeats", ["aa", "aaa"], "aaaa aaaa"],
    ["one and two characters", ["a", "ab", "測", "測試"], "測 B a"],
    ["surrogate pairs and their halves", ["𠮷野", "野", "\ud842"], "𠮷𠮷野"],
    ["ASCII capitals only", ["é", "ab", "i\u0307"], "É AB İ"],
    ["a capital in a term, which no folded text holds", ["Ab"], "Ab ab AB"],
    ["no text", ["a"], ""],
    ["no terms", [], "a"],
    ["a NUL", ["b"], "a\u0000B"],
  ])("agree with includes: %s", (_, terms, text) => {
    expect(createTermCounter(terms)(text)).toBe(byIncludes(terms, text));
  });

  it("agree with includes over random texts of a small alphabet", () => {
    const pick = random(11);
    const letters = ["a", "b", "A", "B", "c", "測", "試", "𠮷", "\ud842", "é", "É", " "];
    const text = (longest: number) => Array.from({ length: 1 + pick(longest) }, () => letters[pick(12)]!).join("");
    let hits = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      const terms = [...new Set(Array.from({ length: 1 + pick(24) }, () => fold(text(4))))];
      const searched = text(30);
      const wanted = byIncludes(terms, searched);
      hits += wanted;
      expect(createTermCounter(terms)(searched), JSON.stringify([terms, searched])).toBe(wanted);
    }
    expect(hits).toBeGreaterThan(ROUNDS);
  });

  it("refuse more terms than a number has bits", () => {
    const terms = Array.from({ length: 32 }, (_, index) => `t${index}.`);
    expect(createTermCounter(terms.slice(1))(terms.join(""))).toBe(31);
    expect(() => createTermCounter(terms)).toThrow(RangeError);
  });
});

describe("paths counted from both ends", () => {
  const byComparison = (queries: string[], stored: string[]) => {
    const paths = stored.map((path) => fold(path.split("\\").join("/")));
    return queries.filter((q) =>
      paths.some((p) => p === q || p.startsWith(`${q}/`) || p.endsWith(`/${q}`) || q.endsWith(`/${p}`)),
    ).length;
  };

  it.each([
    ["equal", ["src/a.ts"], ["src/a.ts"], 1],
    ["a directory above it", ["src"], ["src/a.ts"], 1],
    ["its tail", ["a.ts"], ["src/a.ts"], 1],
    ["a tail of the query", ["pkg/src/a.ts"], ["src/a.ts"], 1],
    ["half a segment", ["src", "a.ts"], ["src-old/ba.ts"], 0],
    ["a segment in the middle", ["src"], ["pkg/src/a.ts"], 0],
    ["two spellings of one path", ["src/a.ts"], ["SRC\\A.ts", "src/a.ts"], 1],
    ["empty and doubled segments", ["src", "/a.ts", "a.ts"], ["src//a.ts", "", "/"], 3],
    ["only ASCII capitals fold", ["é.ts"], ["É.ts"], 0],
    ["no stored path", ["src"], [], 0],
    ["a very long segment", ["b".repeat(1_500)], [`src/${"B".repeat(1_500)}`], 1],
  ])("%s", (_, queries, stored, wanted) => {
    expect(byComparison(queries, stored)).toBe(wanted);
    expect(createPathQueryCounter(queries)(stored)).toBe(wanted);
  });

  it("take room for the longest queries of all-different characters", () => {
    const queries = Array.from({ length: 20 }, (_, query) =>
      String.fromCharCode(...Array.from({ length: 1_000 }, (_, at) => 0x4e00 + query * 1_000 + at)),
    );
    const count = createPathQueryCounter(queries);
    expect(count(queries.map((query) => `src/${query}`))).toBe(20);
    expect(count(["src/a.ts"])).toBe(0);
  });

  it("agree with the four comparisons over random paths", () => {
    const pick = random(23);
    const segments = ["a", "b", "ab", "a.ts", "A", "測試", "", "é"];
    const path = (separators: string[]) =>
      Array.from({ length: 1 + pick(4) }, () => segments[pick(8)]!).join(separators[pick(separators.length)]);
    let hits = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      const queries = [
        ...new Set(
          Array.from({ length: pick(20) }, () => fold(path(["/"])).replace(/\/+$/, "")).filter((query) => query),
        ),
      ];
      const stored = Array.from({ length: pick(4) }, () => path(["/", "/", "\\"]));
      const wanted = byComparison(queries, stored);
      hits += wanted;
      expect(createPathQueryCounter(queries)(stored), JSON.stringify([queries, stored])).toBe(wanted);
    }
    expect(hits).toBeGreaterThan(ROUNDS / 2);
  });
});
