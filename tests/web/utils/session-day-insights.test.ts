import { describe, expect, it } from "vitest";
import type { TimelineResult } from "@work-intelligence/core";
import { buildSessionDayInsights, sessionDayRange } from "../../../apps/web/src/utils/session-day-insights.js";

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
    totals: {
      days: [],
      completedAfterRange: { sessions: 0, passed: 0, failed: 0, partial: 0 },
      knowledgeEvents: { created: 0, confirmed: 0, contradicted: 0, superseded: 0 },
    },
    ...overrides,
  };
}

describe("session day insights", () => {
  it("runs from the oldest to the newest day on the page", () => {
    expect(sessionDayRange([at(10, 8, 9), at(10, 5, 9)])).toEqual({ from: "2030-10-05", to: "2030-10-08" });
    expect(sessionDayRange([at(10, 18, 9), at(10, 19, 9)])).toEqual({ from: "2030-10-18", to: "2030-10-19" });
    expect(sessionDayRange([])).toBeNull();
  });

  it("gives up when the page spans more than the API allows", () => {
    expect(sessionDayRange([at(10, 19, 9), new Date(2028, 0, 1).toISOString()])).toBeNull();
  });

  it("takes the days from the range totals, not from the listed rows", () => {
    const result = timeline({
      // A page of one row: the totals still cover the whole range.
      sessions: [{ id: "a", projectId: "p", title: "A", completedAt: at(10, 8, 9), verificationStatus: "passed" }],
      completeness: { state: "partial", reason: "page_limit", nextCursor: "next" },
      totals: {
        days: [
          { date: "2030-10-07", sessions: 1, passed: 0, failed: 0, partial: 0 },
          { date: "2030-10-08", sessions: 2, passed: 1, failed: 1, partial: 1 },
        ],
        completedAfterRange: { sessions: 0, passed: 0, failed: 0, partial: 0 },
        knowledgeEvents: { created: 3, confirmed: 1, contradicted: 0, superseded: 0 },
      },
    });
    const insights = buildSessionDayInsights(result)!;
    expect(insights.days.get("2030-10-08")).toEqual({ total: 2, passed: 1, failed: 1, partial: 1 });
    expect(insights.days.get("2030-10-07")).toEqual({ total: 1, passed: 0, failed: 0, partial: 0 });
  });

  it("returns nothing for a skipped or a missing timeline", () => {
    expect(buildSessionDayInsights(undefined)).toBeNull();
    expect(
      buildSessionDayInsights({ outcome: "skipped", projectRoot: "x", projectStatus: "ignored", reason: "r" } as never),
    ).toBeNull();
  });
});
