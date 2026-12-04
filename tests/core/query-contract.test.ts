import { describe, expect, it } from "vitest";
import {
  COMPLETE,
  combineCompleteness,
  isComplete,
  omitWhenComplete,
  windowCut,
  type Completeness,
  type ScanCompleteness,
} from "../../packages/core/src/index.js";

const cursorPartial = (nextCursor: string): Completeness => ({ state: "partial", reason: "page_limit", nextCursor });
const windowPartial = {
  state: "partial" as const,
  reason: "scan_window" as const,
  unresumable: { window: "knowledge.appliesTo.scan", examined: 2000, limit: 2000 },
} satisfies ScanCompleteness;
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

  it("returns the page completeness when no scan window was hit", () => {
    expect(combineCompleteness(COMPLETE, [])).toBe(COMPLETE);
    expect(combineCompleteness(COMPLETE, [COMPLETE])).toBe(COMPLETE);
    expect(combineCompleteness(cursorPartial("a"), [COMPLETE])).toEqual(cursorPartial("a"));
  });

  it("ranks pending above partial above complete", () => {
    expect(combineCompleteness(pending, [windowPartial])).toBe(pending);
    expect(combineCompleteness(COMPLETE, [windowPartial])).toBe(windowPartial);
  });

  it("carries a scan window next to the page cursor instead of throwing", () => {
    const merged = combineCompleteness(cursorPartial("only"), [COMPLETE, windowPartial]);
    expect(merged).toEqual({ ...cursorPartial("only"), unresumable: windowPartial.unresumable });
  });

  it("carries every scan window, the first one as the main window", () => {
    const other = {
      state: "partial" as const,
      reason: "scan_window" as const,
      unresumable: { window: "candidates.overlap", examined: 1000, limit: 1000 },
    } satisfies ScanCompleteness;
    const alone = combineCompleteness(COMPLETE, [windowPartial, COMPLETE, other]);
    expect(alone).toEqual({
      state: "partial",
      reason: "scan_window",
      unresumable: windowPartial.unresumable,
      alsoUnresumable: [other.unresumable],
    });
    const withCursor = combineCompleteness(cursorPartial("c"), [windowPartial, other]);
    expect(withCursor).toEqual({
      ...cursorPartial("c"),
      unresumable: windowPartial.unresumable,
      alsoUnresumable: [other.unresumable],
    });
    expect(combineCompleteness(alone, [other])).toEqual(alone);
  });

  it("keeps the first window and never invents a cursor", () => {
    expect(combineCompleteness(COMPLETE, [windowPartial, windowPartial])).toBe(windowPartial);
    expect(combineCompleteness(windowPartial, [windowPartial])).toBe(windowPartial);
    const merged = combineCompleteness(COMPLETE, [windowPartial]);
    expect("nextCursor" in merged).toBe(false);
  });

  it("finds one window's cut among every window of a completeness", () => {
    const breadth = { window: "knowledge.breadth", examined: 200, limit: 200 } as const;
    const both = combineCompleteness(cursorPartial("next"), [
      windowPartial,
      { ...windowPartial, unresumable: breadth },
    ]);

    expect(windowCut(both, "knowledge.breadth")).toEqual(breadth);
    expect(windowCut(both, "knowledge.appliesTo.scan")).toEqual(windowPartial.unresumable);
    expect(windowCut(both, "report.sessions")).toBeUndefined();
    expect(windowCut(cursorPartial("next"), "knowledge.breadth")).toBeUndefined();
    expect(windowCut(COMPLETE, "knowledge.breadth")).toBeUndefined();
    expect(windowCut(undefined, "knowledge.breadth")).toBeUndefined();
  });
});

describe("omitWhenComplete (the Agent form, D3)", () => {
  it("drops a complete completeness at the top and inside each embedded page, and keeps a partial one", () => {
    const partial = cursorPartial("next");
    const result = {
      outcome: "x",
      completeness: COMPLETE,
      history: { items: [1], completeness: COMPLETE },
      feedback: { items: [2], completeness: partial },
      plain: [3],
    };
    expect(omitWhenComplete(result)).toEqual({
      outcome: "x",
      history: { items: [1] },
      feedback: { items: [2], completeness: partial },
      plain: [3],
    });
    const open = { outcome: "x", completeness: partial, other: null };
    expect(omitWhenComplete(open)).toBe(open);
  });

  it("drops a complete completeness at any depth, inside lists too, and leaves untouched parts shared", () => {
    const partial = cursorPartial("next");
    const untouched = { id: "b", related: { items: [2], completeness: partial } };
    const result = {
      hits: [{ id: "a", related: { items: [1], completeness: COMPLETE } }, untouched],
      nested: { deeper: { completeness: COMPLETE, value: 1 } },
    };
    const agentForm = omitWhenComplete(result);
    expect(agentForm).toEqual({
      hits: [{ id: "a", related: { items: [1] } }, untouched],
      nested: { deeper: { value: 1 } },
    });
    expect(agentForm.hits[1]).toBe(untouched);
    expect(result.hits[0]!.related.completeness).toBe(COMPLETE);
  });
});
