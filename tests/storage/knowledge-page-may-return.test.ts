import { describe, expect, it } from "vitest";
import { candidateUnder, mayReturn, type ReviewBasis } from "../../packages/storage/src/knowledge-page-progress.js";

const subsets = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: 1 << items.length }, (_, mask) => items.filter((_, index) => mask & (1 << index)));

describe("whether a passed Session can have come back", () => {
  it("is true exactly when some Session is a candidate now and was none before", () => {
    // Two ids a page can cite or link, two it never names; a Session with no file list, or any of two files.
    const ids = ["a", "b", "c", "d"];
    const fileLists = [undefined, ...subsets(["f", "g"]).map((files) => new Set(files))];
    const bases: ReviewBasis[] = [false, true].flatMap((lack) =>
      subsets(["a", "b"]).flatMap((cited) =>
        subsets(["a", "b"])
          .filter((linked) => !linked.some((id) => cited.includes(id)))
          .flatMap((linked) => subsets(["f", "g"]).map((files) => ({ lack, cited, linked, files }))),
      ),
    );
    const wrong: Array<{ now: ReviewBasis; before: ReviewBasis; truth: boolean }> = [];
    for (const now of bases) {
      const isCandidate = candidateUnder(now);
      for (const before of bases) {
        const wasCandidate = candidateUnder(before);
        const truth = ids.some((id) => fileLists.some((files) => isCandidate(id, files) && !wasCandidate(id, files)));
        if (mayReturn(now, before) !== truth) wrong.push({ now, before, truth });
      }
    }

    expect(bases).toHaveLength(72);
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});
