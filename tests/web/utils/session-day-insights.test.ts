import { describe, expect, it } from "vitest";
import type { TimelineResult } from "@work-intelligence/core";
import { buildSessionDayInsights, sessionDayRange } from "../../../apps/web/src/utils/session-day-insights.js";

const now = new Date(2030, 9, 20, 15);
const at = (month: number, day: number, hour: number) => new Date(2030, month - 1, day, hour).toISOString();

function timeline(overrides: Partial<Extract<TimelineResult, { outcome: "timeline" }>> = {}): TimelineResult {
  return {
    outcome: "timeline",
    from: "2030-10-01",
    to: "2030-10-20",
    timeZone: "UTC",
    projects: [],
    sessions: [],
    knowledgeEvents: [],
    links: [],
    completeness: { state: "complete" },
    truncated: false,
    ...overrides,
  };
}

describe("session day insights", () => {
  it("runs from the oldest day on the page to today", () => {
    expect(sessionDayRange([at(10, 8, 9), at(10, 5, 9)], now)).toEqual({ from: "2030-10-05", to: "2030-10-20" });
    expect(sessionDayRange([at(10, 18, 9), at(10, 19, 9)], now)).toEqual({ from: "2030-10-18", to: "2030-10-20" });
    expect(sessionDayRange([], now)).toBeNull();
  });

  it("gives up when the page spans more than the API allows", () => {
    expect(sessionDayRange([at(10, 19, 9), new Date(2028, 0, 1).toISOString()], now)).toBeNull();
  });

  it("takes days and created Knowledge per Session from the range totals, not from the listed rows", () => {
    const result = timeline({
      // A page of one row: the totals still cover the whole range.
      sessions: [{ id: "a", projectId: "p", title: "A", completedAt: at(10, 8, 9), verificationStatus: "passed" }],
      completeness: { state: "partial", reason: "page_limit", nextCursor: "next" },
      truncated: true,
      totals: {
        days: [
          { date: "2030-10-07", sessions: 1, passed: 0, failed: 0, partial: 0 },
          { date: "2030-10-08", sessions: 2, passed: 1, failed: 1, partial: 1 },
        ],
        knowledgeEvents: { created: 3, confirmed: 1, contradicted: 0, superseded: 0 },
        createdBySession: [{ sessionId: "a", created: 2 }],
      },
    });
    const insights = buildSessionDayInsights(result)!;
    expect(insights.days.get("2030-10-08")).toEqual({ total: 2, passed: 1, failed: 1, partial: 1 });
    expect(insights.days.get("2030-10-07")).toEqual({ total: 1, passed: 0, failed: 0, partial: 0 });
    expect([...insights.createdBySession]).toEqual([["a", 2]]);
  });

  it("returns nothing for a timeline page without totals, a skipped or a missing timeline", () => {
    expect(buildSessionDayInsights(timeline())).toBeNull();
    expect(buildSessionDayInsights(undefined)).toBeNull();
    expect(
      buildSessionDayInsights({ outcome: "skipped", projectRoot: "x", projectStatus: "ignored", reason: "r" } as never),
    ).toBeNull();
  });
});
