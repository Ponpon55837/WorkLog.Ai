import { describe, expect, it } from "vitest";
import {
  mayReturn,
  movedBasis,
  parseBasis,
  returnsUnder,
  type ReviewBasis,
} from "../../packages/storage/src/knowledge-page-progress.js";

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
      for (const before of bases) {
        const returns = returnsUnder(now, before);
        const truth = ids.some((id) => fileLists.some((files) => returns(id, files).possible));
        if (mayReturn(now, before) !== truth) wrong.push({ now, before, truth });
      }
    }

    expect(bases).toHaveLength(72);
    expect(wrong.slice(0, 3)).toEqual([]);
  });

  it("is possible of a Session whose files nobody can read wherever some files would bring it back, and sure only where all would", () => {
    const lists = [undefined, ...subsets(["f", "g"]).map((files) => new Set(files))];
    const bases: ReviewBasis[] = [false, true].flatMap((lack) =>
      subsets(["a", "b"]).flatMap((cited) =>
        subsets(["a", "b"])
          .filter((linked) => !linked.some((id) => cited.includes(id)))
          .flatMap((linked) => subsets(["f", "g"]).map((files) => ({ lack, cited, linked, files }))),
      ),
    );
    const wrong: unknown[] = [];
    let moved = 0;
    for (const now of bases)
      for (const before of bases) {
        const returns = returnsUnder(now, before);
        for (const id of ["a", "b", "c"]) {
          const each = lists.map((files) => returns(id, files).possible);
          const { sure, possible } = returns(id, "unreadable");
          if (each.includes(true)) moved += 1;
          if ((each.includes(true) && !possible) || (sure && each.includes(false))) wrong.push({ now, before, id });
        }
      }
    expect(moved).toBeGreaterThan(1_000);
    expect(wrong.slice(0, 3)).toEqual([]);
  });

  it("stays possible of what was passed under a basis of which a part was unknown, after a write moved that basis", () => {
    const now: ReviewBasis = { lack: false, cited: ["a"], files: ["f"], linked: [] };
    const passedUnder: ReviewBasis = { ...now, unknown: true };
    const moved = (base: ReviewBasis) => parseBasis(movedBasis(base, base, now, new Set(), undefined, undefined))!;
    expect(mayReturn(now, moved(now))).toBe(false);
    expect(mayReturn(now, moved(passedUnder))).toBe(true);
  });
});
