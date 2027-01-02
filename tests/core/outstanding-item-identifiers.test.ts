import { describe, expect, it } from "vitest";
import {
  compareBinary,
  identifiersIn,
  referencesIn,
  referencesWithin,
  sharesIdentifier,
} from "../../packages/core/src/outstanding-item-relevance.js";

describe("the identifiers a text names", () => {
  it("are its numbers without leading zeros, those inside a range, and its versions without a v", () => {
    expect([...identifiersIn("#0571, #3–#6 and v1.20.3, then 2.0.0")].sort()).toEqual([
      "#3",
      "#4",
      "#5",
      "#571",
      "#6",
      "1.20.3",
      "2.0.0",
    ]);
  });

  it.each([
    ["a number inside the range", "Finish #3–#6", "Closes #5", true],
    ["the version alone", "Check #9 in v1.2.3", "Released 1.2.3", true],
    ["a longer number", "Verify #481", "Closes #48", false],
    ["no identifier on either side", "Verify it", "Closed it", false],
  ])("are shared by %s", (_, text, other, shared) => {
    expect(sharesIdentifier(text, identifiersIn(other))).toBe(shared);
  });

  it("costs no scan of the text when there is nothing to share", () => {
    const text = { matchAll: () => expect.unreachable("the text was scanned") } as unknown as string;
    expect(sharesIdentifier(text, new Set())).toBe(false);
  });
});

it("keeps every repository a text names one number of", () => {
  const both = referencesIn("example/orbit#7 and example/atlas#7");
  for (const named of ["example/orbit#7", "example/atlas#7"])
    expect(referencesWithin(referencesIn(named), both), named).toBe(true);
  expect(referencesWithin(referencesIn("example/comet#7"), both)).toBe(false);
  expect(referencesWithin(both, referencesIn("example/orbit#7"))).toBe(false);
});

it("orders texts by code unit, as SQLite's BINARY does for these, not as a language would", () => {
  expect(["é", "a", "Z", "b", "a"].sort(compareBinary)).toEqual(["Z", "a", "a", "b", "é"]);
  expect(compareBinary("a", "a")).toBe(0);
});
