import { describe, expect, it } from "vitest";
import { compareLinks, mergeLink, type LinkRow } from "../../packages/storage/src/session-link-merge.js";
import { RULES, walk } from "../helpers/session-link-model.js";

const LENGTH = 6;

describe("the rule of a pair's link on two computers, over every history", () => {
  it.each([0, -25, 25, -20, 20])(`breaks nothing in up to ${LENGTH} steps, with the second clock %i off`, (skew) => {
    const { states, steps, violations } = walk(RULES["in force"], LENGTH, skew);
    expect([...violations]).toEqual([]);
    // Not by walking nothing. A clock 20 off gives both computers writes of one time.
    expect(states).toBeGreaterThan(20_000);
    expect(steps).toBeGreaterThan(400_000);
  });

  it.each([
    ["R0 before", ["two rows for one pair", "a finalize changed a decision", "a finalize sent again changed the link"]],
    ["R1 time only", ["a finalize changed a decision", "an import undid a decision"]],
    ["R2 web over Agent", ["a decision did not take effect", "a finalize changed a decision"]],
    ["R3 later automatic wins", ["a finalize sent again changed the link"]],
    ["R5 no advanced time", ["a decision did not take effect"]],
    ["R6 no counts", ["an import dropped a decision it did not know"]],
    ["R7 specific over decided", ["a finalize changed a decision"]],
    ["R8 first automatic stays", ["a finalize did not say more of an automatic link"]],
  ] as const)("finds what is wrong with %s", (name, expected) => {
    const { violations } = walk(RULES[name], 3, 25);
    expect([...violations.keys()]).toEqual(expect.arrayContaining([...expected]));
  });
});

describe("compareLinks", () => {
  const times = ["2030-01-01T00:00:00.000Z", "2030-01-02T00:00:00.000Z"];
  const rows = times.flatMap((time) =>
    (["related", "continues"] as const).flatMap((relation) =>
      [["a", "b"] as const, ["b", "a"] as const].flatMap(([session_id, related_session_id]) => {
        const row: LinkRow = {
          id: `${session_id}-${relation}`,
          session_id,
          related_session_id,
          relation,
          source: "agent",
          created_at: time,
          removed_at: null,
          changed_at: null,
        };
        return [row, { ...row, changed_at: time }, { ...row, removed_at: time, changed_at: time }];
      }),
    ),
  );

  it("is a total order, so the merge is commutative, associative and idempotent", () => {
    for (const a of rows) {
      for (const b of rows) {
        expect(Math.sign(compareLinks(a, b)) + Math.sign(compareLinks(b, a))).toBe(0);
        expect(compareLinks(a, b) === 0).toBe(a === b);
        const ab = mergeLink(a, b);
        expect(mergeLink(b, a)).toBe(ab);
        for (const c of rows) expect(mergeLink(ab, c)).toBe(mergeLink(a, mergeLink(b, c)));
      }
    }
  });
});
