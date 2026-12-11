import { describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  LIGHTEST_OUTSTANDING_ITEM,
  OUTSTANDING_ITEMS_PAGE_LIMIT,
  countedSources,
  cursorLength,
  itemWeight,
  listFrameLength,
  serializedLength,
  widestCompleteness,
} from "../../packages/core/src/index.js";

const shape = KEYSET_CURSOR_SHAPES.outstandingIds;

/** The answer the MCP serializes, at the longest cursor of the list. */
function answer(items: unknown[], frame: { project?: { id: string; name: string }; total?: number }) {
  return {
    outcome: "outstanding_items",
    ...(frame.project ? { project: frame.project } : {}),
    items,
    completeness: { state: "partial", reason: "response_budget", nextCursor: "x".repeat(cursorLength(shape)) },
    ...(frame.total === undefined ? {} : { total: frame.total }),
  };
}

describe("an Agent answer's size (F + w1 + ... + wk)", () => {
  it.each([
    ["no frame", {}],
    ["a project", { project: { id: "p", name: "Billing" } }],
    ["a total", { total: 121 }],
    ["a project and a total", { project: { id: "p", name: "Billing" }, total: 0 }],
  ])("adds up to the serialized answer exactly with %s", (_name, frame) => {
    for (const items of [[{ id: "a" }], [{ id: "a" }, { id: "bb", text: "x" }], [1, 2, 3]]) {
      const sum = items.reduce<number>(
        (total, item) => total + itemWeight(item),
        listFrameLength("outstanding_items", shape, frame),
      );
      expect(sum).toBe(serializedLength(answer(items, frame)));
    }
  });

  it("bounds limit by the lightest item: L items fit one answer, L + 1 do not", () => {
    const frame = listFrameLength("outstanding_items", shape);
    const lightest = itemWeight(LIGHTEST_OUTSTANDING_ITEM);
    expect(frame + OUTSTANDING_ITEMS_PAGE_LIMIT * lightest).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    expect(frame + (OUTSTANDING_ITEMS_PAGE_LIMIT + 1) * lightest).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
  });
});

describe("widestCompleteness", () => {
  it("bounds every completeness a page can carry, one widest entry per window it may hit", () => {
    expect(widestCompleteness(shape)).not.toHaveProperty("unresumable");
    const one = widestCompleteness(shape, ["a.window"]);
    expect(one).toMatchObject({ unresumable: { window: "a.window" } });
    expect(one).not.toHaveProperty("alsoUnresumable");
    const two = widestCompleteness(shape, ["a.window", "b.window"]);
    expect(two).toMatchObject({ unresumable: { window: "a.window" }, alsoUnresumable: [{ window: "b.window" }] });
    // Any real count is no wider than the widest integer the bound writes.
    const real = { window: "a.window", examined: 9_007_199_254_740_991, limit: 1 };
    expect(serializedLength({ ...one, unresumable: real })).toBeLessThanOrEqual(serializedLength(one));
  });
});

describe("countedSources", () => {
  it("answers a request's Session count in place of its IDs and keeps every other field", () => {
    const request = { id: "r1", status: "pending", sourceSessionIds: ["s1", "s2", "s3"] };
    expect(countedSources(request)).toEqual({ id: "r1", status: "pending", sourceSessionCount: 3 });
    expect(countedSources({ id: "r2", sourceSessionIds: [] })).toEqual({ id: "r2", sourceSessionCount: 0 });
  });
});
