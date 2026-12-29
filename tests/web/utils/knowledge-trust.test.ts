import { describe, expect, it } from "vitest";
import {
  appliesToBreadthNotice,
  broadAppliesToNote,
  laterChangeNotes,
  trustCells,
} from "../../../apps/web/src/utils/knowledge-trust.js";
import { t } from "../../../apps/web/src/i18n/index.js";

const count = (cells: string[], kind: string) => cells.filter((cell) => cell === kind).length;

describe("knowledge trust cells", () => {
  it("draws nothing without feedback, and one cell per count when small", () => {
    expect(trustCells(0, 0)).toEqual([]);
    expect(trustCells(3, 1)).toEqual(["confirmed", "confirmed", "confirmed", "contradicted"]);
  });

  it("scales large counts to the cell limit and keeps a minority visible", () => {
    const cells = trustCells(100, 1);
    expect(cells).toHaveLength(12);
    expect(count(cells, "contradicted")).toBe(1);
    const mostlyContradicted = trustCells(1, 100);
    expect(mostlyContradicted).toHaveLength(12);
    expect(count(mostlyContradicted, "confirmed")).toBe(1);
    expect(trustCells(50, 0)).toHaveLength(12);
  });
});

describe("knowledge stale notes", () => {
  const stale = (
    reason: "applies_to_changed" | "broad_applies_to",
    breadth?: { share: number; sessions: number; windowLimit: number },
  ) => ({
    sessionId: "s1",
    sessionTitle: "Change",
    completedAt: "2026-01-01T00:00:00.000Z",
    paths: ["src/a.ts"],
    reason,
    ...(breadth ? { appliesToBreadth: breadth } : {}),
  });

  it("explains a broad appliesTo as a weak signal with rounded percent and sessions", () => {
    const note = broadAppliesToNote({
      possiblyStale: stale("broad_applies_to", { share: 0.333, sessions: 12, windowLimit: 200 }),
    });
    expect(note).toBe(t("knowledge.broadAppliesToWeakSignal", { sessions: 12, percent: 33 }));
    expect(note).toContain("33%");
  });

  it("adds no weak-signal note for an ordinary applies_to_changed reason, or without a flag", () => {
    expect(broadAppliesToNote({ possiblyStale: stale("applies_to_changed") })).toBeNull();
    expect(broadAppliesToNote({})).toBeNull();
  });

  it("builds a save-time notice only when the backend measured the appliesTo as broad", () => {
    expect(appliesToBreadthNotice({ appliesToBreadth: { share: 0.1, sessions: 20, broad: false } })).toBeNull();
    expect(appliesToBreadthNotice({ warnings: ["x"] })).toBeNull();
    expect(
      appliesToBreadthNotice({ warnings: ["x"], appliesToBreadth: { share: 0.1, sessions: 20, broad: false } }),
    ).toBeNull();
    expect(appliesToBreadthNotice({ appliesToBreadth: { share: 0.4, sessions: 20, broad: true } })).toContain("40%");
  });
});

describe("later changes of an opened record", () => {
  const stale = (counts: { sessionCount?: number; directSessions?: number; areaSessions?: number }) => ({
    possiblyStale: {
      sessionId: "s1",
      sessionTitle: "Change",
      completedAt: "2026-01-01T00:00:00.000Z",
      paths: ["src/a.ts"],
      reason: "applies_to_changed" as const,
      ...counts,
    },
  });

  it("lists every Session, the direct ones, those of the area, then the broad changes", () => {
    const record = { ...stale({ sessionCount: 3, directSessions: 1, areaSessions: 2 }), broadChangesSince: 4 };
    expect(laterChangeNotes(record)).toEqual([
      t("knowledge.sessionsChangedThesePathsSince", { sessionCount: 3 }),
      t("knowledge.directSessions", { count: 1 }),
      t("knowledge.areaSessions", { count: 2 }),
      t("knowledge.broadChangesSince", { count: 4 }),
    ]);
  });

  it("shows the broad change count without any possiblyStale marker", () => {
    expect(laterChangeNotes({ broadChangesSince: 3 })).toEqual([t("knowledge.broadChangesSince", { count: 3 })]);
  });

  it("leaves out an empty group, and lists nothing without counts or a flag", () => {
    expect(laterChangeNotes(stale({ sessionCount: 3, directSessions: 0, areaSessions: 3 }))).toHaveLength(2);
    expect(laterChangeNotes(stale({}))).toEqual([]);
    expect(laterChangeNotes({ broadChangesSince: 0 })).toEqual([]);
    expect(laterChangeNotes({})).toEqual([]);
  });
});
