import { describe, expect, it } from "vitest";
import { COMPLETE, combineCompleteness, isComplete, type Completeness } from "../../packages/core/src/index.js";

const cursorPartial = (nextCursor: string): Completeness => ({ state: "partial", reason: "page_limit", nextCursor });
const windowPartial: Completeness = {
  state: "partial",
  reason: "scan_window",
  unresumable: { window: "knowledge.appliesTo.scan", examined: 2000, limit: 2000 },
};
const pending: Completeness = { state: "pending", projection: "search" };

describe("completeness contract", () => {
  it("treats an absent marker and complete as complete", () => {
    expect(isComplete(undefined)).toBe(true);
    expect(isComplete(COMPLETE)).toBe(true);
    expect(isComplete(cursorPartial("a"))).toBe(false);
    expect(isComplete(pending)).toBe(false);
  });

  it("freezes the shared complete value", () => {
    expect(Object.isFrozen(COMPLETE)).toBe(true);
  });

  it("combines nothing and all-complete parts to complete", () => {
    expect(combineCompleteness([])).toBe(COMPLETE);
    expect(combineCompleteness([COMPLETE, COMPLETE])).toBe(COMPLETE);
  });

  it("ranks pending above partial above complete", () => {
    expect(combineCompleteness([COMPLETE, cursorPartial("a"), pending])).toBe(pending);
    expect(combineCompleteness([COMPLETE, cursorPartial("a")])).toEqual(cursorPartial("a"));
    expect(combineCompleteness([windowPartial, COMPLETE])).toBe(windowPartial);
  });

  it("keeps the single cursor and never invents one", () => {
    expect(combineCompleteness([COMPLETE, cursorPartial("only"), COMPLETE])).toEqual(cursorPartial("only"));
    expect(combineCompleteness([windowPartial, windowPartial])).toBe(windowPartial);
  });

  it("refuses to merge two cursors", () => {
    expect(() => combineCompleteness([cursorPartial("a"), cursorPartial("b")])).toThrow(/one at a time/);
  });

  it("refuses to hide an unresumable window behind a cursor", () => {
    expect(() => combineCompleteness([cursorPartial("a"), windowPartial])).toThrow(/one at a time/);
  });
});
