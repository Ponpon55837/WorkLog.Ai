import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportSynthesisContextResult, WorkReport } from "../../packages/core/src/index.js";
import { HotspotRepository, type HotspotOptions } from "../../packages/storage/src/hotspot-repository.js";
import { runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";

type VerificationInput = NonNullable<Parameters<WorkIntelligenceStore["finalizeSession"]>[0]["verification"]>;

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2031-03-10T09:00:00.000Z"));
  const root = mkdtempSync(join(tmpdir(), "wi-report-in-progress-"));
  directories.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const project = store.addProject("Fictional progress orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  function finalize(
    key: string,
    verification: VerificationInput | undefined,
    extra: {
      decisions?: Array<{ text: string; origin: "agent_autonomous" }>;
      summary?: string;
      changedFiles?: string[];
    } = {},
  ) {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: extra.summary ?? `Fictional ${key} summary.`,
      changedFiles: extra.changedFiles ?? [],
      workSummary: { outcomes: [], scope: [], decisions: extra.decisions ?? [], verification: [], nextSteps: [] },
      events: [{ type: "note", summary: `note of ${key}` }],
      ...(verification ? { verification } : {}),
    });
    if (result.outcome !== "finalized") throw new Error("Expected tracked fixture");
    return result.session.id;
  }
  function report(period: "day" | "week", date: string): WorkReport {
    const result = store.getReport({ language: "zh-TW", period, date, projectId: project.id });
    if (result.outcome !== "report") throw new Error("Expected report");
    return result;
  }
  function request(key: string, date: string): { id: string; sourceSessionIds: string[] } {
    const result = store.createReportSynthesisRequest({
      period: "day",
      date,
      projectId: project.id,
      idempotencyKey: key,
    });
    if (result.outcome !== "report_synthesis_request") throw new Error("Expected request");
    return result.request;
  }
  function context(requestId: string): Extract<ReportSynthesisContextResult, { outcome: "report_context" }> {
    const result = store.getReportSynthesisContext({ requestId });
    if (result.outcome !== "report_context") throw new Error("Expected context");
    return result;
  }
  function summaryInput(requestId: string, sourceSessionIds: string[]) {
    return {
      requestId,
      title: "Fictional daily report",
      executiveSummary: "Fictional executive summary.",
      highlights: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds,
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    };
  }
  const advance = (iso: string) => vi.setSystemTime(new Date(iso));
  return { store, db, project, finalize, report, request, context, summaryInput, advance };
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("start records in reports", () => {
  it("leaves the timeline's week, without the work in progress, at the weekly report's number", () => {
    const { store, finalize, report, advance } = setup();
    advance("2031-03-12T09:00:00.000Z");
    finalize("done", { status: "passed" });
    finalize("unchecked", undefined);
    finalize("open", { status: "in_progress" });
    const week = report("week", "2031-03-12");
    const timeline = store.getTimeline({ from: "2031-03-10", to: "2031-03-16", limit: 1 });
    if (timeline.outcome !== "timeline") throw new Error("Expected timeline");
    expect(week.totals.sessions).toBe(2);
    const { days } = timeline.totals!;
    expect(sum(days.map((day) => day.sessions - (day.inProgress ?? 0)))).toBe(week.totals.sessions);
    expect(sum(days.map((day) => day.sessions))).toBe(week.totals.sessions + 1);
  });

  it("counts only the finished Session and lists the start record separately", () => {
    const { finalize, report, request, advance } = setup();
    const done = finalize("done", { status: "passed" });
    finalize("start", { status: "in_progress" });

    const day = report("day", "2031-03-10");
    expect(day.totals.sessions).toBe(1);
    expect(day.totals.events).toBe(2);
    expect(day.sourceSessionIds).toEqual([done]);
    expect(day.sessions.map((session) => session.id)).toEqual([done]);
    expect(day.projects[0]?.sessionCount).toBe(1);
    expect(sum(day.timeSlots.map((slot) => slot.sessions))).toBe(1);
    expect(sum(day.trends.map((point) => point.sessions))).toBe(1);
    expect(day.totals.verification).toEqual({ passed: 1, failed: 0, in_progress: 0, not_run: 0, not_supplied: 0 });
    expect(day.risks.find((risk) => risk.label === "Verification 進行中")).toBeUndefined();
    expect(day.inProgress.total).toBe(1);
    expect(day.inProgress.sessions.map((session) => session.title)).toEqual(["Fictional start"]);
    expect(day.periodSummary).toContain("完成 1 個 Session");
    expect(day.periodSummary).toContain("另有 1 筆進行中的工作記錄，未計入完成。");

    advance("2031-03-10T10:00:00.000Z");
    expect(request("fresh", "2031-03-10").sourceSessionIds).toEqual([done]);
  });

  it("counts a hotspot from the finished Sessions alone, and the hotspots page from all of them", () => {
    const { store, finalize, report } = setup();
    buildProjections(store);
    const on = (file: string) => ({ changedFiles: [file] });
    finalize("one", { status: "passed" }, on("src/busy.ts"));
    for (const key of ["start-1", "start-2"]) finalize(key, { status: "in_progress" }, on("src/busy.ts"));
    const done = [1, 2].map((n) => finalize(`twice-${n}`, { status: "failed" }, on("src/twice.ts")));
    finalize("start-3", { status: "in_progress" }, on("src/twice.ts"));

    // One finished Session is no hotspot; two are, and neither the number nor the sources hold the start records.
    const hotspots = report("day", "2031-03-10").risks.filter((risk) => risk.kind === "hotspot");
    expect(hotspots).toHaveLength(1);
    expect(hotspots[0]!.label).toBe("常改的檔案：src/twice.ts");
    expect(hotspots[0]!.detail).toContain("2 筆 Session");
    expect([...hotspots[0]!.sourceSessionIds].sort()).toEqual([...done].sort());

    const countsOf = (options: Pick<HotspotOptions, "groupBy" | "finishedOnly">) =>
      runReadTransaction(store.databaseHandle, () =>
        new HotspotRepository(store.databaseHandle).hotspots({ limit: 5, ...options }),
      ).items.map(({ path, sessionCount, recentSessions }) => [path, sessionCount, recentSessions.length]);
    expect(countsOf({ groupBy: "file", finishedOnly: true })).toEqual([
      ["src/twice.ts", 2, 2],
      ["src/busy.ts", 1, 1],
    ]);
    expect(countsOf({ groupBy: "directory", finishedOnly: true })).toEqual([["src", 3, 3]]);
    expect(countsOf({ groupBy: "directory" })).toEqual([["src", 6, 5]]);
    const page = store.getHotspots({});
    if (page.outcome !== "hotspots") throw new Error("Expected the hotspots");
    expect(page.items.map(({ path, sessionCount }) => [path, sessionCount]).sort()).toEqual([
      ["src/busy.ts", 3],
      ["src/twice.ts", 3],
    ]);
  });

  it("exports the start record in its own Markdown section without an In progress verification row", () => {
    const { store, project, finalize } = setup();
    finalize("done", { status: "passed" });
    finalize("start", { status: "in_progress" });

    const exported = store.exportReport({
      language: "zh-TW",
      period: "day",
      date: "2031-03-10",
      projectId: project.id,
      format: "markdown",
    });
    if (exported.outcome !== "report_export") throw new Error("Expected export");
    expect(exported.content).toContain("## 進行中（未計入完成）");
    expect(exported.content).toContain("- Fictional start");
    expect(exported.content).not.toContain("| In progress |");
  });

  it("says nothing was completed when a day only has a start record", () => {
    const { finalize, report } = setup();
    finalize("start", { status: "in_progress" });

    const day = report("day", "2031-03-10");
    expect(day.totals.sessions).toBe(0);
    expect(day.timeSlots.every((slot) => slot.sessions === 0)).toBe(true);
    expect(day.inProgress.total).toBe(1);
    expect(day.periodSummary).toBe(
      "2031-03-10 至 2031-03-10 沒有可彙整的完成工作。另有 1 筆進行中的工作記錄，未計入完成。",
    );
    const week = report("week", "2031-03-10");
    expect(week.totals.sessions).toBe(0);
    expect(week.inProgress.total).toBe(1);
  });

  it("caps the in-progress list at 20 and keeps the real total", () => {
    const { finalize, report } = setup();
    for (let index = 0; index < 23; index++) finalize(`start-${index}`, { status: "in_progress" });

    const day = report("day", "2031-03-10");
    expect(day.inProgress.total).toBe(23);
    expect(day.inProgress.sessions).toHaveLength(20);
    expect(day.totals.sessions).toBe(0);
  });

  it("counts a start record completed on the same day once", () => {
    const { finalize, report, advance } = setup();
    const id = finalize("work", { status: "in_progress" });
    advance("2031-03-10T11:00:00.000Z");
    expect(finalize("work", { status: "passed" }, { summary: "Fictional work finished." })).toBe(id);

    const day = report("day", "2031-03-10");
    expect(day.totals.sessions).toBe(1);
    expect(day.sourceSessionIds).toEqual([id]);
    expect(day.inProgress).toEqual({ total: 0, sessions: [] });
    expect(day.periodSummary).not.toContain("進行中");
  });

  it("moves a start record to the completion day and keeps it out of the start day", () => {
    const { finalize, report, request, advance } = setup();
    advance("2031-03-10T23:00:00.000Z");
    const id = finalize("overnight", { status: "in_progress" });
    const done = finalize("steady", { status: "passed" });

    expect(report("day", "2031-03-10").totals.sessions).toBe(1);
    expect(report("day", "2031-03-10").inProgress.total).toBe(1);
    advance("2031-03-10T23:30:00.000Z");
    expect(request("start-day", "2031-03-10").sourceSessionIds).toEqual([done]);

    advance("2031-03-11T01:00:00.000Z");
    finalize("overnight", { status: "passed" }, { summary: "Fictional overnight work finished." });

    const startDay = report("day", "2031-03-10");
    expect(startDay.totals.sessions).toBe(1);
    expect(startDay.inProgress.total).toBe(0);
    const completionDay = report("day", "2031-03-11");
    expect(completionDay.totals.sessions).toBe(1);
    expect(completionDay.sourceSessionIds).toEqual([id]);
    expect(completionDay.spanning.startedEarlier.map((session) => session.id)).toEqual([id]);
    expect(request("completion-day", "2031-03-11").sourceSessionIds).toEqual([id]);
  });

  it("keeps passed, failed, not run, missing and legacy verification counted and ignores voided start records", () => {
    const { store, db, finalize, report } = setup();
    finalize("passed", { status: "passed" });
    finalize("failed", { status: "failed" });
    finalize("not-run", { status: "not_run" });
    const legacy = finalize("legacy", { status: "passed" });
    db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(legacy);
    finalize("missing", undefined);
    const voidedStart = finalize("voided-start", { status: "in_progress" });
    store.setSessionVoid({ sessionId: voidedStart, voided: true, reason: "Fictional void" });

    const day = report("day", "2031-03-10");
    expect(day.totals.sessions).toBe(5);
    expect(day.totals.verification).toEqual({ passed: 1, failed: 1, in_progress: 0, not_run: 1, not_supplied: 2 });
    expect(day.inProgress).toEqual({ total: 0, sessions: [] });
    expect(day.periodSummary).not.toContain("進行中");
  });

  it("does not count decisions of a start record", () => {
    const { finalize, report, advance } = setup();
    const decisions = [{ text: "Fictional autonomous choice", origin: "agent_autonomous" as const }];
    finalize("start", { status: "in_progress" }, { decisions });
    expect(report("day", "2031-03-10").agentAutonomousDecisions).toMatchObject({ total: 0, pending: 0 });

    advance("2031-03-10T12:00:00.000Z");
    finalize("start", { status: "passed" }, { decisions, summary: "Fictional start finished." });
    expect(report("day", "2031-03-10").agentAutonomousDecisions).toMatchObject({ total: 1, pending: 1 });
  });

  it("ignores a start record of the previous period in the comparison", () => {
    const { finalize, report, advance } = setup();
    advance("2031-03-09T10:00:00.000Z");
    finalize("yesterday-done", { status: "passed" });
    finalize("yesterday-start", { status: "in_progress" });
    advance("2031-03-10T10:00:00.000Z");
    finalize("today-done", { status: "passed" });

    const day = report("day", "2031-03-10");
    expect(day.comparison.sessions).toMatchObject({ current: 1, previous: 1, delta: 0 });
  });

  it("does not throw on a malformed verification column", () => {
    const { db, finalize, report, request, advance } = setup();
    const broken = finalize("broken", { status: "passed" });
    db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run("{not json", broken);

    const day = report("day", "2031-03-10");
    expect(day.totals.sessions).toBe(1);
    expect(day.inProgress.total).toBe(0);
    advance("2031-03-10T10:00:00.000Z");
    expect(request("broken", "2031-03-10").sourceSessionIds).toEqual([broken]);
  });
});

describe("synthesis requests that pinned a start record", () => {
  it("leaves the pinned start record out of the context and out of saved summaries", () => {
    const { db, finalize, request, context, summaryInput, store, advance } = setup();
    const done = finalize("done", { status: "passed" });
    const start = finalize("start", { status: "in_progress" });
    advance("2031-03-10T10:00:00.000Z");
    const legacy = request("legacy", "2031-03-10");
    db.prepare("UPDATE report_synthesis_requests SET source_session_ids_json = ? WHERE id = ?").run(
      JSON.stringify([done, start]),
      legacy.id,
    );

    const whileRunning = context(legacy.id);
    expect(whileRunning.sessions.map((session) => session.id)).toEqual([done]);
    expect(whileRunning.coverage).toMatchObject({ requestedSessions: 2, eligibleSessions: 1, unavailableSessions: 1 });

    advance("2031-03-10T10:10:00.000Z");
    finalize("start", { status: "passed" }, { summary: "Fictional start finished." });

    const afterCompletion = context(legacy.id);
    expect(afterCompletion.sessions.map((session) => session.id)).toEqual([done]);
    expect(afterCompletion.coverage).toMatchObject({ eligibleSessions: 1, unavailableSessions: 1 });
    expect(store.saveReportSummary(summaryInput(legacy.id, [done, start]))).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      invalidSources: [{ sessionId: start, problem: "after_request" }],
    });
    expect(store.saveReportSummary(summaryInput(legacy.id, [done]))).toMatchObject({ outcome: "report_summary_saved" });
  });

  it("keeps a Session that was finished before the request eligible", () => {
    const { finalize, request, context, advance } = setup();
    const done = finalize("done", { status: "passed" });
    advance("2031-03-10T10:00:00.000Z");
    const created = request("normal", "2031-03-10");
    advance("2031-03-10T11:00:00.000Z");

    expect(created.sourceSessionIds).toEqual([done]);
    expect(context(created.id).coverage).toMatchObject({ eligibleSessions: 1, unavailableSessions: 0 });
  });
});
