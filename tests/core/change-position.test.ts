import { describe, expect, it } from "vitest";
import { changedSince, changePosition } from "../../packages/core/src/change-position.js";

const at = (databaseId: string, dataRevision: number, auditRevision: number) =>
  changePosition({ databaseId, dataRevision, auditRevision });

describe("the change position of a database", () => {
  it("names the database and counts both of its revisions", () => {
    expect(at("synthetic-a", 5, 7)).toBe("synthetic-a:12");
  });

  it.each([
    ["nothing was written", at("a", 5, 7), at("a", 5, 7), false],
    ["the data changed", at("a", 5, 7), at("a", 6, 7), true],
    ["only the audit grew", at("a", 5, 7), at("a", 5, 8), true],
    ["the number gained a digit", at("a", 4, 5), at("a", 5, 5), true],
    ["the other answer is the older one", at("a", 5, 5), at("a", 4, 5), false],
    ["another database stands at the same number", at("a", 5, 7), at("b", 5, 7), true],
    ["another database stands at a lower number", at("a", 5, 7), at("b", 0, 1), true],
  ])("tells whether something can have changed: %s", (_, from, to, changed) => {
    expect(changedSince(from, to)).toBe(changed);
  });
});
