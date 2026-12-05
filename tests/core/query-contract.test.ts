import { describe, expect, it } from "vitest";
import {
  COMPLETE,
  combineCompleteness,
  isComplete,
  mergeOverWriteLimits,
  omitWhenComplete,
  OVER_WRITE_LIMITS_ID_LIMIT,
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

  it("drops it only at the known places and leaves stored data and untouched parts as they were", () => {
    const partial = cursorPartial("next");
    const details = { completeness: COMPLETE, other: 1 };
    const result = {
      links: { items: [1], completeness: COMPLETE },
      session: { events: [{ details }] },
      relevant: { outstandingItems: { items: [], completeness: COMPLETE }, knowledge: [{ completeness: COMPLETE }] },
      recent: { items: [2], completeness: partial },
      nested: { deeper: { completeness: COMPLETE } },
      history: "not a page",
    };
    const agentForm = omitWhenComplete(result);

    expect(agentForm).toEqual({
      links: { items: [1] },
      session: { events: [{ details }] },
      relevant: { outstandingItems: { items: [] }, knowledge: [{ completeness: COMPLETE }] },
      recent: { items: [2], completeness: partial },
      nested: { deeper: { completeness: COMPLETE } },
      history: "not a page",
    });
    expect(agentForm.session.events[0]!.details).toBe(details);
    expect(agentForm.recent).toBe(result.recent);
    expect(result.links.completeness).toBe(COMPLETE);
  });

  it("walks each element of a listed path and leaves lists elsewhere as they were", () => {
    const partial = cursorPartial("next");
    const kept = { recent: { items: [], completeness: partial } };
    const result = {
      files: [{ recent: { items: [], completeness: COMPLETE } }, kept],
      report: [{ completeness: COMPLETE }],
    };
    const agentForm = omitWhenComplete(result);
    const untouched = { files: [kept], report: { completeness: partial } };
    const notAList = { files: { recent: { completeness: COMPLETE } } };

    expect(agentForm).toEqual({ files: [{ recent: { items: [] } }, kept], report: [{ completeness: COMPLETE }] });
    expect(agentForm.files[1]).toBe(kept);
    expect(agentForm.report).toBe(result.report);
    expect(omitWhenComplete(untouched)).toBe(untouched);
    expect(omitWhenComplete(notAList)).toBe(notAList);
  });
});

describe("Knowledge over the write limits in a completeness (#659 mcp-a round 3, N1)", () => {
  const rows = (...knowledgeIds: string[]) => ({ knowledgeIds, more: false });
  const overLimits = (...knowledgeIds: string[]): ScanCompleteness => ({
    state: "partial",
    reason: "over_write_limits",
    overWriteLimits: rows(...knowledgeIds),
  });

  it("is its own reason, with no window, when nothing else made the answer partial", () => {
    expect(combineCompleteness(COMPLETE, [overLimits("k1")])).toEqual(overLimits("k1"));
    const merged = combineCompleteness(COMPLETE, [overLimits("k1"), overLimits("k1", "k2")]);
    expect(merged).toEqual(overLimits("k1", "k2"));
    expect(windowCut(merged, "knowledge.appliesTo.scan")).toBeUndefined();
  });

  it("rides beside a window's reason and a page cursor, so the query-dependent cause keeps its reason", () => {
    expect(combineCompleteness(COMPLETE, [overLimits("k1"), windowPartial])).toEqual({
      ...windowPartial,
      overWriteLimits: rows("k1"),
    });
    expect(combineCompleteness(overLimits("k1"), [windowPartial])).toEqual({
      ...windowPartial,
      overWriteLimits: rows("k1"),
    });
    expect(combineCompleteness(cursorPartial("c"), [overLimits("k1")])).toEqual({
      ...cursorPartial("c"),
      overWriteLimits: rows("k1"),
    });
  });

  it("names at most OVER_WRITE_LIMITS_ID_LIMIT Knowledge across reads and says that more exist", () => {
    const ids = Array.from({ length: OVER_WRITE_LIMITS_ID_LIMIT + 1 }, (_, index) => `k${index}`);
    const merged = mergeOverWriteLimits([rows(...ids.slice(0, 3)), rows(...ids.slice(2))]);
    expect(merged).toEqual({ knowledgeIds: ids.slice(0, OVER_WRITE_LIMITS_ID_LIMIT), more: true });
    expect(mergeOverWriteLimits([{ knowledgeIds: ["k0"], more: true }])?.more).toBe(true);
    expect(mergeOverWriteLimits([undefined])).toBeUndefined();
  });
});
