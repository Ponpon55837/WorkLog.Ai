// Reproduction of C2 must-fix 4: a report summary was "current" per range only, so a summary of 2026-01-02 written
// for Taipei days replaced the current summary of 2026-01-02 written for UTC days, although they cover other Sessions.
import { describe, expect, it } from "vitest";
import { fixture } from "../../helpers/repro-fixture.js";

describe("review C2 MF4: report summary currency per zone", () => {
  it("review C2 MF4: the same dates in Taipei and UTC stay current independently", () => {
    const f = fixture();
    const owner = f.project("zone");
    // 13:00 in Taipei and 05:00 in UTC, both on 2026-01-02.
    const shared = f.finalize(owner, "midday", { completedAt: "2026-01-02T05:00:00.000Z", files: ["src/zone.ts"] });
    const summarize = (timeZone: string | undefined, title: string) => {
      const created = f.store.createReportSynthesisRequest({
        period: "day",
        date: "2026-01-02",
        ...(timeZone ? { timeZone } : {}),
      });
      if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request.");
      f.store.getReportSynthesisContext({ requestId: created.request.id });
      const saved = f.store.saveReportSummary({
        requestId: created.request.id,
        title,
        executiveSummary: "A fictional day.",
        highlights: [],
        risks: [],
        decisions: [],
        nextSteps: [],
        sourceSessionIds: [shared],
        generatedByAgent: "claude",
        promptVersion: "report-synthesis-v2",
      });
      if (saved.outcome !== "report_summary_saved") throw new Error(`Expected a saved summary, got ${saved.outcome}.`);
      return saved.summary.id;
    };
    const utc = summarize("UTC", "UTC day");
    const taipei = summarize("Asia/Taipei", "Taipei day");
    const current = f.store.listReportSummaries({ period: "day", date: "2026-01-02" });
    if (current.outcome !== "report_summaries") throw new Error("Expected summaries.");
    const byId = new Map(current.summaries.map((summary) => [summary.id, summary] as const));
    expect(byId.get(utc)).toMatchObject({ isCurrent: true });
    expect(byId.get(taipei)).toMatchObject({ isCurrent: true });
    // The zone is part of what a summary says, as stored on its request.
    expect(byId.get(utc)).toHaveProperty("timeZone", "UTC");
    expect(byId.get(taipei)).toHaveProperty("timeZone", "Asia/Taipei");
    // A second Taipei summary replaces the first Taipei one only.
    const taipeiAgain = summarize("Asia/Taipei", "Taipei day, again");
    const all = f.store.listReportSummaries({ period: "day", date: "2026-01-02", currentOnly: false });
    if (all.outcome !== "report_summaries") throw new Error("Expected summaries.");
    const currentIds = all.summaries.filter((summary) => summary.isCurrent).map((summary) => summary.id);
    expect(currentIds.sort()).toEqual([utc, taipeiAgain].sort());
  });
});
