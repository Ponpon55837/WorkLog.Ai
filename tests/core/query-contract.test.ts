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
  unresumable: { window: "knowledge.appliesTo.match", examined: 2000, limit: 2000 },
} satisfies ScanCompleteness;
const pending: Completeness = { state: "pending", projection: "search", reason: "behind" };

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
    expect(combineCompleteness(pending, [windowPartial])).toEqual({
      ...pending,
      unresumable: windowPartial.unresumable,
    });
    expect(combineCompleteness(COMPLETE, [windowPartial])).toBe(windowPartial);
  });

  it("is complete only when every part is, and keeps every window and the cursor of a pending merge", () => {
    const reasons = ["newer_version", "rebuilding", "behind", "skipped"] as const;
    const window = (side: number, index: number) => ({ window: `w${side}.${index}`, examined: 1, limit: 1 });
    // Every kind a side can be: its own projection name, its own windows and, for the page, a cursor.
    const kinds = (side: number, paged: boolean): Completeness[] => {
      const windows = [
        {},
        { unresumable: window(side, 1) },
        { unresumable: window(side, 1), alsoUnresumable: [window(side, 2)] },
      ];
      const cursors = paged ? [{}, { nextCursor: "c" }] : [{}];
      return [
        COMPLETE,
        ...windows.slice(1).map((cut) => ({ state: "partial" as const, reason: "scan_window" as const, ...cut })),
        ...(paged ? windows.map((cut) => ({ ...cursorPartial("c"), ...cut })) : []),
        ...reasons.flatMap((reason) =>
          windows.flatMap((cut) =>
            cursors.map((cursor) => ({
              state: "pending" as const,
              projection: `p${side}.${reason}`,
              reason,
              ...(reason === "behind" ? { alsoPending: [{ projection: "shared", reason: "skipped" as const }] } : {}),
              ...cursor,
              ...cut,
            })),
          ),
        ),
      ] as Completeness[];
    };
    const windowsIn = (value: Completeness) =>
      value.state === "complete" || !("unresumable" in value) || !value.unresumable
        ? []
        : [value.unresumable, ...(value.alsoUnresumable ?? [])].map((cut) => cut.window);
    const pendingIn = (value: Completeness) => (value.state === "pending" ? [value, ...(value.alsoPending ?? [])] : []);
    const cursorIn = (value: Completeness) => ("nextCursor" in value ? value.nextCursor : undefined);
    const check = (paged: Completeness, scans: Completeness[]) => {
      const parts = [paged, ...scans];
      const merged = combineCompleteness(paged, scans as ScanCompleteness[]);
      const label = JSON.stringify(parts);
      expect(isComplete(merged), label).toBe(parts.every(isComplete));
      expect(windowsIn(merged).sort(), label).toEqual([...new Set(parts.flatMap(windowsIn))].sort());
      expect(cursorIn(merged), label).toBe(cursorIn(paged));
      const pendingParts = parts.filter((part) => part.state === "pending");
      expect(merged.state === "pending", label).toBe(pendingParts.length > 0);
      if (merged.state !== "pending") return;
      // Every projection of every part once, the most severe reason first.
      const named = pendingIn(merged);
      const all = new Set(pendingParts.flatMap(pendingIn).map(({ projection, reason }) => `${projection} ${reason}`));
      expect(new Set(named.map(({ projection, reason }) => `${projection} ${reason}`)), label).toEqual(all);
      expect(named.length, label).toBe(all.size);
      const severity = named.map(({ reason }) => reasons.indexOf(reason));
      expect(severity, label).toEqual([...severity].sort((a, b) => a - b));
    };
    for (const paged of kinds(0, true)) {
      check(paged, []);
      for (const first of kinds(1, false)) {
        check(paged, [first]);
        for (const second of kinds(2, false)) check(paged, [first, second]);
      }
    }
  });

  it("names a projection once, with its most severe reason", () => {
    const flags = (reason: "rebuilding" | "skipped") => ({
      state: "pending" as const,
      projection: "session_paths",
      reason,
    });
    const merged = combineCompleteness(pending, [flags("skipped"), flags("rebuilding"), pending as ScanCompleteness]);
    expect(merged).toEqual({ ...flags("rebuilding"), alsoPending: [{ projection: "search", reason: "behind" }] });
  });

  it("keeps how many records a projection passed over", () => {
    const skipped: Completeness = { state: "pending", projection: "search", reason: "skipped", skippedRecords: 2 };
    expect(combineCompleteness(COMPLETE, [skipped as ScanCompleteness])).toEqual(skipped);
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
    expect(windowCut(both, "knowledge.appliesTo.match")).toEqual(windowPartial.unresumable);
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
