import { describe, expect, it } from "vitest";
import {
  outstandingTextSimilarity,
  pairRewordedItems,
  REWORD_SIMILARITY_THRESHOLD,
} from "../../packages/storage/src/outstanding-item-matching.js";
import { referencesIn, referencesWithin } from "../../packages/storage/src/outstanding-item-relevance.js";

describe("outstandingTextSimilarity", () => {
  it("is 1 for texts identical after normalization", () => {
    expect(outstandingTextSimilarity("尚未驗證。", "尚未驗證")).toBe(1);
    expect(outstandingTextSimilarity("Run  CI, then Merge!", "run ci then merge")).toBe(1);
  });

  it("keeps a close CJK rewording above the threshold and different items below it", () => {
    expect(outstandingTextSimilarity("PR #12 尚未合併", "PR #12 已開啟但尚未合併")).toBeGreaterThanOrEqual(
      REWORD_SIMILARITY_THRESHOLD,
    );
    expect(outstandingTextSimilarity("Windows 尚未驗證", "macOS 尚未驗證")).toBeLessThan(REWORD_SIMILARITY_THRESHOLD);
  });

  it("works for Latin text", () => {
    expect(
      outstandingTextSimilarity("Verify Orbit cache lock", "Verify the Orbit cache lock behavior"),
    ).toBeGreaterThan(REWORD_SIMILARITY_THRESHOLD);
    expect(outstandingTextSimilarity("Verify Orbit cache lock", "Rotate the signing certificate")).toBeLessThan(
      REWORD_SIMILARITY_THRESHOLD,
    );
  });

  it("never matches empty or punctuation-only text", () => {
    expect(outstandingTextSimilarity("", "")).toBe(0);
    expect(outstandingTextSimilarity("。。。 !!", "…… ??")).toBe(0);
    expect(outstandingTextSimilarity("。。。", "尚未驗證")).toBe(0);
  });

  it("treats a one-character text as its own bigram", () => {
    expect(outstandingTextSimilarity("A", "a!")).toBe(1);
    expect(outstandingTextSimilarity("A", "B")).toBe(0);
  });
});

describe("pairRewordedItems", () => {
  it("pairs the best candidates one to one", () => {
    const pairs = pairRewordedItems(
      [
        { id: "a", position: 0, text: "Verify Orbit cache lock" },
        { id: "b", position: 1, text: "Rotate signing certificate" },
      ],
      [
        { index: 0, text: "Rotate the signing certificate before release" },
        { index: 1, text: "Verify the Orbit cache lock behavior" },
      ],
    );
    expect(pairs.map(({ id, index }) => ({ id, index }))).toEqual(
      expect.arrayContaining([
        { id: "a", index: 1 },
        { id: "b", index: 0 },
      ]),
    );
    expect(pairs).toHaveLength(2);
  });

  it("lets two candidates compete for one entry deterministically", () => {
    const previous = [
      { id: "far", position: 5, text: "PR #12 尚未合併" },
      { id: "near", position: 0, text: "PR #12 尚未合併" },
    ];
    const next = [{ index: 0, text: "PR #12 已開啟但尚未合併" }];
    const first = pairRewordedItems(previous, next);
    expect(first).toEqual([expect.objectContaining({ id: "near", index: 0 })]);
    expect(pairRewordedItems([...previous].reverse(), next)).toEqual(first);
  });

  it("breaks full ties by id", () => {
    const pairs = pairRewordedItems(
      [
        { id: "b", position: 0, text: "同一件事 尚未處理" },
        { id: "a", position: 0, text: "同一件事 尚未處理" },
      ],
      [{ index: 0, text: "同一件事 尚未處理完成" }],
    );
    expect(pairs[0]?.id).toBe("a");
  });

  it("returns nothing for empty input, empty text, or oversized input", () => {
    expect(pairRewordedItems([], [{ index: 0, text: "尚未驗證" }])).toEqual([]);
    expect(pairRewordedItems([{ id: "a", position: 0, text: "。" }], [{ index: 0, text: "。" }])).toEqual([]);
    const many = Array.from({ length: 60 }, (_, index) => ({
      id: `i${index}`,
      position: index,
      text: "same text here",
    }));
    expect(
      pairRewordedItems(
        many,
        many.map((item) => ({ index: item.position, text: item.text })),
      ),
    ).toEqual([]);
  });
});

describe("pairRewordedItems and the references a text names", () => {
  const pairsOf = (before: string, after: string) =>
    pairRewordedItems([{ id: "a", position: 0, text: before }], [{ index: 0, text: after }]).length;

  it.each([
    ["等 PR #123 合併後驗證", "等 PR #124 合併後驗證"],
    ["等 #123 與 #200 合併後驗證", "等 #124 與 #200 合併後驗證"],
    ["等 #123 合併後驗證上線", "等 #123 與 #124 合併後驗證上線"],
    ["等 PR 123 合併後驗證", "等 PR 124 合併後驗證"],
    ["等 example/orbit#123 合併後驗證", "等 example/atlas#123 合併後驗證"],
    ["等 ＃123 合併後驗證", "等 ＃124 合併後驗證"],
    ["等 issue 123 處理後驗證", "等 issue 124 處理後驗證"],
    ["等 #120-#125 合併後驗證", "等 #120-#130 合併後驗證"],
  ])("keeps %s apart from %s", (before, after) => {
    expect(pairsOf(before, after)).toBe(0);
  });

  it.each([
    ["等上游合併後再驗證上線流程", "等上游 PR #123 合併後再驗證上線流程"],
    ["等上游 PR #123 合併後再驗證上線流程", "等上游合併後再驗證上線流程"],
    ["等 #123 與 #124 合併後驗證", "等 #124 合併後驗證"],
    ["等 PR #123 合併後驗證", "等 PR 123 合併後，再驗證。"],
    ["等 #123 合併後驗證上線流程", "等 example/orbit#123 合併後驗證上線流程"],
    ["等 https://github.com/Example/Orbit/pull/123 合併後驗證", "等 example/orbit#123 合併後驗證"],
    [
      "等 https://github.com/example/orbit/issues/123 處理完成後，再到測試環境驗證整個上線流程與回復步驟",
      "等 #123 處理完成後，再到測試環境驗證整個上線流程與回復步驟",
    ],
    ["等 #120-#125 合併後驗證", "等 #123 合併後驗證"],
    ["發布 1.7.19 後驗證上線流程", "發布 1.7.20 後驗證上線流程"],
  ])("pairs %s with %s", (before, after) => {
    expect(pairsOf(before, after)).toBe(1);
  });

  it("leaves a text to the next row when the closest row names another reference", () => {
    const pairs = pairRewordedItems(
      [
        { id: "other", position: 0, text: "等 PR #123 合併後再驗證上線流程" },
        { id: "plain", position: 1, text: "合併後再驗證上線流程" },
      ],
      [{ index: 0, text: "等 PR #124 合併後再驗證上線流程" }],
    );
    expect(pairs.map((pair) => pair.id)).toEqual(["plain"]);
  });
});

/** `value` with every read of it and of what it holds counted; a Map or Set iterated costs its size. */
function watched<T>(value: T, read: (reads: number) => void): T {
  if (typeof value !== "object" || value === null) return value;
  return new Proxy(value as T & object, {
    get(target, key) {
      read(key === Symbol.iterator && !Array.isArray(target) ? (target as unknown as Set<unknown>).size : 1);
      const member: unknown = Reflect.get(target, key);
      if (typeof member !== "function") return watched(member, read);
      // Array methods read their elements through the proxy; Map and Set methods only work on the real object.
      if (Array.isArray(target)) return member;
      return (...args: unknown[]) => watched(Reflect.apply(member, target, args) as unknown, read);
    },
  });
}

describe("the work of comparing references", () => {
  const cut = (text: string, length: number) => text.slice(0, text.lastIndexOf(" ", length));
  const ranges = (length: number) => `${cut("#1-#51 ".repeat(length), length - 11)} #101-#151`;
  const lateRanges = (length: number) => cut("#101-#151 ".repeat(length), length);
  const numbers = (length: number) =>
    cut(Array.from({ length }, (_, index) => `o/r#${index} #${index + 5_000}`).join(" "), length);

  it.each([
    ["ranges", ranges, lateRanges],
    ["distinct numbers", numbers, numbers],
  ])("grows with the length of the texts, not with their product: %s", (_name, before, after) => {
    for (const length of [1_000, 4_000]) {
      let left = 10 * length;
      const read = (reads: number) => {
        left -= reads;
        if (left < 0) throw new Error(`More than 10 reads a character at ${length} characters.`);
      };
      const outer = watched(referencesIn(before(length)), read);
      referencesWithin(watched(referencesIn(after(length)), read), outer);
      expect(left).toBeLessThan(10 * length);
    }
  });
});
