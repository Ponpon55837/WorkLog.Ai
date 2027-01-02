import { describe, expect, it } from "vitest";
import type { TimelineResult } from "../../../packages/core/src/index.js";
import { timelineDate, timelineDayStacks } from "../../../apps/web/src/utils/timeline-days.js";

type Timeline = Extract<TimelineResult, { outcome: "timeline" }>;

const at = (day: number) => new Date(2031, 2, day, 12).toISOString();

const timeline: Timeline = {
  outcome: "timeline",
  from: "2031-03-01",
  to: "2031-03-03",
  timeZone: "UTC",
  projects: [],
  sessions: [
    { id: "s1", projectId: "p", title: "one", completedAt: at(2), verificationStatus: "passed" },
    { id: "s2", projectId: "p", title: "two", completedAt: at(2), verificationStatus: "not_run" },
    { id: "s3", projectId: "p", title: "three", completedAt: at(2), verificationStatus: "in_progress" },
  ],
  knowledgeEvents: [
    { knowledgeId: "k1", projectId: "p", title: "a", kind: "created", at: at(3) },
    { knowledgeId: "k2", projectId: "p", title: "b", kind: "created", at: at(3) },
  ],
  links: [],
  completeness: { state: "complete" },
  totals: {
    days: [{ date: "2031-03-02", sessions: 9, passed: 4, failed: 2, partial: 3, inProgress: 1 }],
    completedAfterRange: { sessions: 0, passed: 0, failed: 0, partial: 0 },
    knowledgeEvents: { created: 2, confirmed: 0, contradicted: 0, superseded: 0 },
  },
};

describe("timelineDayStacks", () => {
  it("gives every day of the period one stack, also an empty one", () => {
    expect(timelineDayStacks(timeline).map((day) => [day.date, day.total])).toEqual([
      ["2031-03-01", 0],
      ["2031-03-02", 9],
      ["2031-03-03", 0],
    ]);
    expect(timelineDayStacks(null)).toEqual([]);
  });

  it("counts a pass with gaps once, as partly verified, from the totals of the whole range", () => {
    const day = timelineDayStacks(timeline)[1]!;
    expect(day).toMatchObject({ passed: 1, partial: 3, failed: 2, unverified: 2, inProgress: 1 });
    expect(day.passed + day.partial + day.failed + day.unverified + day.inProgress).toBe(day.total);
  });

  it("names what was not verified from the loaded rows and says how many are not loaded", () => {
    expect(timelineDayStacks(timeline)[1]).toMatchObject({
      unverifiedStatuses: [{ status: "not_run", count: 1 }],
      unverifiedUnread: 1,
    });
  });

  it("sets apart what nobody can read from what nobody reported, and counts it on no page to come", () => {
    const row = {
      id: "s4",
      projectId: "p",
      title: "four",
      completedAt: at(2),
      verificationStatus: "not_supplied",
    } as const;
    const day = { date: "2031-03-02", sessions: 2, passed: 0, failed: 0, partial: 0, unreadable: 1 };
    const [, stack] = timelineDayStacks({
      ...timeline,
      sessions: [row, { ...row, id: "s5", verificationStatus: "unreadable" }],
      totals: { ...timeline.totals!, days: [day] },
    });
    expect(stack).toMatchObject({
      unverified: 2,
      unreadable: 1,
      unverifiedStatuses: [{ status: "not_supplied", count: 1 }],
      unverifiedUnread: 0,
    });
  });

  it("does not call work in progress unverified, also when its page is not loaded", () => {
    const days = [{ date: "2031-03-01", sessions: 2, passed: 0, failed: 0, partial: 0, inProgress: 2 }];
    const [first] = timelineDayStacks({ ...timeline, totals: { ...timeline.totals!, days } });
    expect(first).toMatchObject({ inProgress: 2, unverified: 0, unverifiedStatuses: [], unverifiedUnread: 0 });
  });

  it("marks each kind of Knowledge event once, on its own day", () => {
    expect(timelineDayStacks(timeline).map((day) => day.eventKinds)).toEqual([[], [], ["created"]]);
    expect(timelineDate(at(3))).toBe("2031-03-03");
  });
});
