import { describe, expect, it } from "vitest";
import { blockSourceNoticesOf } from "../../packages/core/src/index.js";

const notice = (sessionId: string, reason: "changed" | "voided" | "missing" | "untracked" | "unknown") => ({
  sessionId,
  reason,
});

describe("blockSourceNoticesOf (#567)", () => {
  it("marks each block that cites a notice and only those", () => {
    const noticesOf = blockSourceNoticesOf([notice("a", "changed"), notice("top-only", "voided")]);
    expect(noticesOf({ sourceSessionIds: ["a"] })).toEqual([notice("a", "changed")]);
    expect(noticesOf({ sourceSessionIds: ["b", "a", "a"] })).toEqual([notice("a", "changed")]);
    expect(noticesOf({ sourceSessionIds: ["b"] })).toEqual([]);
    expect(noticesOf({ sourceSessionIds: [] })).toEqual([]);
  });

  it.each(["changed", "voided", "missing", "untracked"] as const)("keeps the reason %s", (reason) => {
    expect(blockSourceNoticesOf([notice("a", reason)])({ sourceSessionIds: ["a"] })).toEqual([notice("a", reason)]);
  });

  it("says unknown of no block, and still says what is known of a voided source beside it", () => {
    const noticesOf = blockSourceNoticesOf([notice("a", "unknown"), notice("b", "voided")]);
    expect(noticesOf({ sourceSessionIds: ["a"] })).toEqual([]);
    expect(noticesOf({ sourceSessionIds: ["a", "b"] })).toEqual([notice("b", "voided")]);
  });

  it.each([{ notices: [] }, { notices: [notice("a", "unknown")] }])(
    "marks no block of a report with nothing known of its sources ($notices.length notices)",
    ({ notices }) => {
      expect(blockSourceNoticesOf(notices)({ sourceSessionIds: ["a"] })).toEqual([]);
    },
  );
});
