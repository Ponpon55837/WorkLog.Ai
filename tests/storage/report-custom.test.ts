import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentReportFrameLength,
  agentSourceWeight,
  toAgentReport,
} from "../../packages/storage/src/report-agent-view.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

// Storage tests run with TZ=UTC, so calendar days match the ISO dates.
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-custom-report-"));
  tempDirs.push(root);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Apiary", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (title: string, completedAt: string, changedFiles: string[] = []) =>
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: title,
      title,
      summary: "Tended the hives.",
      verification: { status: "passed" },
      changedFiles,
      completedAt,
    });
  return { store, finalize };
}

describe("custom-range reports", () => {
  it("shows the ten most recent completed items in reports, and the synthesis context lists every source", () => {
    const { store, finalize } = setup();
    const titles = Array.from({ length: 12 }, (_, index) => `completed-${index}`);
    for (const [index, title] of titles.entries()) {
      finalize(title, `2030-01-10T00:${String(index).padStart(2, "0")}:00.000Z`);
    }

    const report = store.getReport({ language: "zh-TW", period: "week", date: "2030-01-10" });
    if (report.outcome !== "report") {
      throw new Error("Expected a report");
    }
    expect(report.completedWork.map((session) => session.title)).toEqual(titles.slice(-10).reverse());
    expect(report.totals.sessions).toBe(12);

    const request = store.createReportSynthesisRequest({
      period: "week",
      date: "2030-01-10",
      idempotencyKey: "report-completed-work-ten",
    });
    if (request.outcome !== "report_synthesis_request") {
      throw new Error("Expected a report synthesis request");
    }
    const context = store.getReportSynthesisContext({ requestId: request.request.id, limit: 20 });
    if (context.outcome !== "report_context") {
      throw new Error("Expected report synthesis context");
    }
    // The context pages through the request's sources themselves, so the report block needs no ten-item preview.
    expect(context.report).not.toHaveProperty("completedWork");
    expect(context.sessions.map((session) => session.title).sort()).toEqual([...titles].sort());
    expect(context.completeness).toEqual({ state: "complete" });
  });

  it("covers exactly the given days and compares with the same number of days before", () => {
    const { store, finalize } = setup();
    finalize("before", "2030-01-04T12:00:00.000Z");
    finalize("start", "2030-01-05T12:00:00.000Z");
    finalize("end", "2030-01-18T12:00:00.000Z");
    finalize("after", "2030-01-19T12:00:00.000Z");

    const report = store.getReport({ language: "zh-TW", period: "week", from: "2030-01-05", to: "2030-01-18" });
    if (report.outcome !== "report") {
      throw new Error("Expected a report");
    }
    expect(report.period).toBe("custom");
    expect(report.range).toEqual({ from: "2030-01-05", to: "2030-01-18" });
    expect(report.previousRange).toEqual({ from: "2029-12-22", to: "2030-01-04" });
    expect(report.sessions.map((session) => session.title).sort()).toEqual(["end", "start"]);
    expect(report.comparison.sessions).toMatchObject({ current: 2, previous: 1 });
    expect(report.trendGranularity).toBe("day");
    expect(report.trends).toHaveLength(14);
  });

  it("trends by month past 92 days and names the export after the range", () => {
    const { store } = setup();
    const report = store.getReport({ language: "zh-TW", period: "day", from: "2030-01-01", to: "2030-06-30" });
    expect(report).toMatchObject({ period: "custom", trendGranularity: "month" });
    expect(report.outcome === "report" ? report.trends.map((point) => point.date) : []).toHaveLength(6);

    const exported = store.exportReport({
      language: "zh-TW",
      period: "week",
      from: "2030-01-01",
      to: "2030-01-14",
      format: "markdown",
    });
    expect(exported).toMatchObject({ filename: "work-report-custom-2030-01-01-to-2030-01-14-all-projects.md" });
    expect(exported.outcome === "report_export" ? exported.content : "").toContain("報告類型：自訂期間");
  });

  it("marks the period, not the comparison period, when it exceeds the 200-session report limit", () => {
    const { store, finalize } = setup();
    for (let index = 0; index < 200; index += 1) {
      finalize(`previous-${index}`, "2030-01-01T12:00:00.000Z");
    }
    for (let index = 0; index < 201; index += 1) {
      finalize(`current-${index}`, "2030-01-02T12:00:00.000Z");
    }

    const currentReport = store.getReport({ language: "zh-TW", period: "day", from: "2030-01-02", to: "2030-01-02" });
    if (currentReport.outcome !== "report") {
      throw new Error("Expected a current-period report");
    }
    expect(currentReport.sessions).toHaveLength(200);
    expect(currentReport.sessionTruncation).toEqual({ currentPeriod: true });
    expect(currentReport.completeness).toEqual({
      state: "partial",
      reason: "scan_window",
      unresumable: { window: "report.sessions", examined: 200, limit: 200 },
    });
    // The Agent view says it once, in completeness: no legacy flags beside it.
    const sources = store.getReportSources({
      language: "zh-TW",
      period: "day",
      from: "2030-01-02",
      to: "2030-01-02",
      budget: {
        capacity: 24_000,
        frame: (frame) => agentReportFrameLength(frame, 24_000, store.sessionSources()),
        weigh: agentSourceWeight,
      },
    });
    if (sources.outcome !== "report_sources") throw new Error("Expected report sources");
    const agent = toAgentReport(sources, 24_000, store.sessionSources());
    expect(agent.completeness).toMatchObject({
      state: "partial",
      unresumable:
        currentReport.completeness.state === "partial" && "unresumable" in currentReport.completeness
          ? currentReport.completeness.unresumable
          : {},
    });
    expect(agent).not.toHaveProperty("sessionTruncation");
    expect(agent).not.toHaveProperty("evidencePageInfo");
    expect(currentReport.totals).toMatchObject({ sessions: 201, verification: { passed: 201 } });
    expect(currentReport.comparison.sessions).toMatchObject({ current: 201, previous: 200, delta: 1 });
    expect(currentReport.projects).toMatchObject([{ projectName: "Apiary", sessionCount: 201 }]);
    expect(currentReport.projects[0]?.sourceSessionIds).toHaveLength(200);
    expect(currentReport.periodSummary).toContain("完成 201 個 Session");
    const markdown = store.exportReport({
      language: "zh-TW",
      period: "day",
      from: "2030-01-02",
      to: "2030-01-02",
      format: "markdown",
    });
    expect(markdown.outcome === "report_export" ? markdown.content : "").toContain("Session 清單只列出最新 200 筆");

    const followingReport = store.getReport({ language: "zh-TW", period: "day", from: "2030-01-03", to: "2030-01-03" });
    expect(followingReport).toMatchObject({
      outcome: "report",
      sessionTruncation: { currentPeriod: false },
      completeness: { state: "complete" },
      comparison: { sessions: { current: 0, previous: 201 } },
    });
  });

  it("leaves Sessions listing more than 20 changed files out of the changed-files count", () => {
    const { store, finalize } = setup();
    const files = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, index) => `${prefix}/${index}.ts`);
    finalize("previous", "2030-01-01T12:00:00.000Z", files(3, "comb"));
    finalize("focused", "2030-01-02T10:00:00.000Z", files(20, "hive"));
    finalize("dirty-worktree", "2030-01-02T11:00:00.000Z", files(21, "frame"));
    finalize("no-files", "2030-01-02T12:00:00.000Z");

    const report = store.getReport({ language: "zh-TW", period: "day", from: "2030-01-02", to: "2030-01-02" });
    if (report.outcome !== "report") {
      throw new Error("Expected a report");
    }
    expect(report.totals).toMatchObject({ sessions: 3, changedFiles: 20, changedFilesOversizedSessions: 1 });
    expect(report.comparison.changedFiles).toMatchObject({ current: 20, previous: 3, delta: 17 });
    expect(report.periodSummary).toContain("另有 1 個 Session 列出超過 20 個檔案，未計入");

    const markdown = store.exportReport({
      language: "zh-TW",
      period: "day",
      from: "2030-01-02",
      to: "2030-01-02",
      format: "markdown",
    });
    expect(markdown.outcome === "report_export" ? markdown.content : "").toContain(
      "Changed files 不計入列出超過 20 個檔案的 Session",
    );
  });

  it("leaves voided Sessions and their events out of the totals", () => {
    const { store, finalize } = setup();
    const sessionId = (result: ReturnType<typeof finalize>) => {
      if (result.outcome !== "finalized") throw new Error("Expected finalize");
      return result.session.id;
    };
    const kept = sessionId(finalize("kept", "2030-01-02T10:00:00.000Z"));
    const voided = sessionId(finalize("voided", "2030-01-02T11:00:00.000Z"));
    store.setSessionVoid({ sessionId: voided, voided: true, reason: "Recorded twice." });

    const report = store.getReport({ language: "zh-TW", period: "day", from: "2030-01-02", to: "2030-01-02" });
    if (report.outcome !== "report") {
      throw new Error("Expected a report");
    }
    expect(report.totals.sessions).toBe(1);
    expect(report.totals.verification).toEqual({ passed: 1, failed: 0, in_progress: 0, not_run: 0, not_supplied: 0 });
    const keptEvents = store.getSessionDetail(kept)?.events.length;
    expect(keptEvents).toBeGreaterThan(0);
    expect(report.totals.events).toBe(keptEvents);
  });
});

describe("work that crosses the report period", () => {
  it("lists earlier starts, later completions and later corrections without counting them twice", () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-spanning-"));
    tempDirs.push(root);
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    stores.push(store);
    const project = store.addProject("Apiary", root);
    store.updateProject(project.id, { status: "tracked" });
    vi.useFakeTimers({ toFake: ["Date"] });
    const finalize = (key: string, now: string, startedAt: string | undefined, completedAt: string) => {
      vi.setSystemTime(new Date(now));
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: key,
        summary: "Tended the hives.",
        verification: { status: "passed" },
        changedFiles: [],
        ...(startedAt ? { startedAt } : {}),
        completedAt,
      });
      if (result.outcome !== "finalized") {
        throw new Error("Expected finalize");
      }
      return result.session.id;
    };
    finalize("started-earlier", "2030-01-06T12:00:00.000Z", "2030-01-03T09:00:00.000Z", "2030-01-06T12:00:00.000Z");
    finalize("continued-later", "2030-01-13T12:00:00.000Z", "2030-01-10T09:00:00.000Z", "2030-01-13T12:00:00.000Z");
    const corrected = finalize("corrected", "2030-01-02T12:00:00.000Z", undefined, "2030-01-02T12:00:00.000Z");
    finalize("imported", "2030-01-08T12:00:00.000Z", undefined, "2029-12-20T12:00:00.000Z");
    vi.setSystemTime(new Date("2030-01-09T12:00:00.000Z"));
    store.updateSessionSummary({
      sessionId: corrected,
      idempotencyKey: "correct-summary",
      summary: "Tended the hives, corrected.",
      mode: "replace",
    });

    const report = store.getReport({ language: "zh-TW", period: "week", from: "2030-01-05", to: "2030-01-11" });
    if (report.outcome !== "report") {
      throw new Error("Expected a report");
    }
    expect(report.totals.sessions).toBe(1);
    expect(report.spanning.startedEarlier.map((session) => session.title)).toEqual(["started-earlier"]);
    expect(report.spanning.continuedLater.map((session) => session.title)).toEqual(["continued-later"]);
    expect(report.spanning.updatedInPeriod.map((session) => session.title)).toEqual(["corrected"]);
  });

  it("lists a record as updated from the first millisecond past a minute", () => {
    const { store, finalize } = setup();
    const db = (store as unknown as { db: DatabaseSync }).db;
    // The first instant is one whose day fraction rounds a gap of exactly 60 s up.
    for (const created of ["2029-12-01T09:00:23.757Z", "2029-12-01T09:00:11.000Z"]) {
      for (const gap of [59_999, 60_000, 60_001]) {
        const session = finalize(`${created} +${gap}`, "2029-11-01T09:00:00.000Z");
        if (session.outcome !== "finalized") throw new Error("Expected a finalized Session");
        db.prepare("UPDATE sessions SET created_at = ?, updated_at = ? WHERE id = ?").run(
          created,
          new Date(Date.parse(created) + gap).toISOString(),
          session.session.id,
        );
      }
    }
    const report = store.getReport({ language: "zh-TW", period: "day", date: "2029-12-01" });
    if (report.outcome !== "report") throw new Error("Expected a report");
    expect(report.spanning.updatedInPeriod.map((session) => session.title).sort()).toEqual([
      "2029-12-01T09:00:11.000Z +60001",
      "2029-12-01T09:00:23.757Z +60001",
    ]);
  });
});
