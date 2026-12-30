import { describe, expect, it } from "vitest";
import {
  countedVersion,
  isVersionedTable,
  joinVersions,
  parseVersionVector,
  standingOf,
  VERSIONED_TABLES,
  withoutFirstCodes,
  type VersionStanding,
} from "../../packages/core/src/index.js";

// Two computers, and the codes made from what three rows said before changes were counted.
const [A, B] = ["AAAAAAAAAAA", "BBBBBBBBBBB"];
const [F, G, H] = ["~fffffffffff", "~ggggggggggg", "~hhhhhhhhhhh"];
const MOST = 999_999_999_999_999;

const v = (counts: Record<string, number>) => JSON.stringify(counts);

it("knows the tables whose changes are counted from the others", () => {
  expect(VERSIONED_TABLES.every(isVersionedTable)).toBe(true);
  expect(["projects", "tags", "", "toString"].filter(isVersionedTable)).toEqual([]);
});

describe("a vector's text", () => {
  it("is read when a database wrote it", () => {
    expect(parseVersionVector(v({ [A]: 1 }))).toEqual(new Map([[A, 1]]));
    expect(parseVersionVector(v({ [A]: MOST, constructor: 20, [F]: 1 }))).toEqual(
      new Map([
        [A, MOST],
        ["constructor", 20],
        [F, 1],
      ]),
    );
  });

  it.each([
    undefined,
    null,
    1,
    "",
    "[]",
    "null",
    "{}",
    `{"${A}":0}`,
    `{"${A}":-1}`,
    `{"${A}":1.5}`,
    `{"${A}":"1"}`,
    `{"${A}":1,}`,
    `{"${A}":1"${B}":1}`,
    `{"${A}": 1}`,
    `{"short":1}`,
    `{"~${F}":1}`,
    `{"${A}":1,"${A}":2}`,
    `{"${A}":${MOST + 1}}`,
    "{".repeat(100_000),
  ])("is refused otherwise (%#)", (text) => {
    expect(parseVersionVector(text)).toBeUndefined();
  });
});

describe("what two vectors say together", () => {
  it("is the larger count of each author, in the order of their names", () => {
    expect(joinVersions(v({ zzzzzzzzzzz: 2, [A]: 3 }), v({ constructor: 1, [A]: 5, zzzzzzzzzzz: 1 }))).toBe(
      v({ [A]: 5, constructor: 1, zzzzzzzzzzz: 2 }),
    );
    expect(joinVersions(v({ [A]: MOST - 1 }), v({ [A]: MOST }))).toBe(v({ [A]: MOST }));
  });

  it("is the left one as it is written where the right one says no more", () => {
    const left = v({ [B]: 2, [A]: 3 });
    for (const right of [left, v({ [A]: 3 }), v({ [A]: 1, [B]: 2 }), "{}", ""])
      expect(joinVersions(left, right)).toBe(left);
  });

  it("is what the right one says where the left one says nothing", () => {
    expect(joinVersions("{}", v({ [B]: 2, [A]: 3 }))).toBe(v({ [A]: 3, [B]: 2 }));
  });
});

describe("one more change", () => {
  it("adds one to the author's own count and leaves the others", () => {
    expect(countedVersion("", A)).toBe(v({ [A]: 1 }));
    expect(countedVersion(v({ [A]: 1, [F]: 1 }), A)).toBe(v({ [A]: 2, [F]: 1 }));
    expect(countedVersion(v({ [B]: 7 }), A)).toBe(v({ [A]: 1, [B]: 7 }));
  });

  it("is exact up to the largest count, and never writes one that cannot be read", () => {
    expect(countedVersion(v({ [A]: MOST - 1 }), A)).toBe(v({ [A]: MOST }));
    expect(countedVersion(v({ [A]: MOST }), A)).toBe(v({ [A]: MOST }));
  });
});

it("leaves the codes made from content out of a masked row's vector, and says when none is left", () => {
  expect(withoutFirstCodes(v({ [A]: 2, [B]: 1, [F]: 1, [G]: 1 }))).toBe(v({ [A]: 2, [B]: 1 }));
  expect(withoutFirstCodes(v({ [A]: 2 }))).toBe(v({ [A]: 2 }));
  expect(withoutFirstCodes(v({ [F]: 1, [G]: 1 }))).toBeUndefined();
  expect(withoutFirstCodes("{}")).toBeUndefined();
});

describe("where a file's copy stands against the one here", () => {
  const MIRRORED: Record<VersionStanding, VersionStanding> = {
    same: "same",
    newer: "older",
    older: "newer",
    diverged: "diverged",
    unknown: "unknown",
  };

  it.each<[why: string, file: Record<string, number>, here: Record<string, number>, VersionStanding]>([
    ["nothing changed since", { [A]: 1, [B]: 2 }, { [A]: 1, [B]: 2 }, "same"],
    ["the same computer changed it again", { [A]: 2 }, { [A]: 1 }, "newer"],
    ["the same, at the largest count", { [A]: MOST }, { [A]: MOST - 1 }, "newer"],
    ["another computer changed it, knowing all of the other", { [A]: 1, [B]: 1 }, { [A]: 1 }, "newer"],
    ["each changed what both knew", { [A]: 2 }, { [A]: 1, [B]: 1 }, "diverged"],
    ["each knows one change the other lacks", { [A]: 2, [B]: 1 }, { [A]: 1, [B]: 2 }, "diverged"],
    ["nothing says that both knew one state", { [A]: 1 }, { [B]: 1 }, "unknown"],
    ["one side has no count", {}, { [A]: 1 }, "unknown"],
    ["neither side has a count", {}, {}, "unknown"],

    ["both had the same content", { [F]: 1 }, { [F]: 1 }, "same"],
    ["the contents differed", { [F]: 1 }, { [G]: 1 }, "unknown"],
    ["one was changed since the same content", { [A]: 1, [F]: 1 }, { [F]: 1 }, "newer"],
    ["each was changed since the same content", { [A]: 1, [F]: 1 }, { [B]: 1, [F]: 1 }, "diverged"],
    ["the contents differed, and a change is known to both", { [A]: 1, [F]: 1 }, { [A]: 1, [G]: 1 }, "diverged"],
    ["only one ever had uncounted content", { [A]: 1, [F]: 1 }, { [A]: 1 }, "newer"],

    ["one more code beside the common one says nothing", { [F]: 1, [G]: 1 }, { [F]: 1 }, "same"],
    ["what was chosen since is a count, and that is compared", { [F]: 1, [G]: 1 }, { [A]: 1, [F]: 1 }, "older"],
    ["each has a code the other lacks", { [F]: 1, [G]: 1 }, { [F]: 1, [H]: 1 }, "diverged"],
    ["the same, one of them changed since", { [A]: 1, [F]: 1, [G]: 1 }, { [F]: 1, [H]: 1 }, "diverged"],
  ])("%s", (_why, file, here, standing) => {
    expect(standingOf(v(file), v(here))).toBe(standing);
    expect(standingOf(v(here), v(file))).toBe(MIRRORED[standing]);
  });
});
