import { describe, expect, it } from "vitest";
import { boundedEditDistance } from "../../packages/shared/src/edit-distance.js";

describe("boundedEditDistance", () => {
  it("counts insertions, deletions and substitutions", () => {
    expect(boundedEditDistance("kitten", "kitten", 3)).toBe(0);
    expect(boundedEditDistance("kitten", "sitten", 3)).toBe(1);
    expect(boundedEditDistance("kitten", "sittin", 3)).toBe(2);
    expect(boundedEditDistance("abc", "", 3)).toBe(3);
  });

  it("returns limit + 1 once the distance is beyond the limit", () => {
    expect(boundedEditDistance("kitten", "sitting", 1)).toBe(2);
    expect(boundedEditDistance("a", "abcdefgh", 2)).toBe(3);
  });
});
