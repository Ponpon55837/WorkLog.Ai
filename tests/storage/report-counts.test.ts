import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ReportPage, WorkReport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { capture } from "../helpers/query-plan.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function setup() {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const addProject = (name: string, status: "tracked" | "paused" = "tracked") => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-report-counts-"));
    tempDirs.push(root);
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status });
    return { project, root };
  };
  let counter = 0;
  const finalize = (root: string, completedAt: string, eventCount = 2) =>
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `counts-${(counter += 1)}`,
      title: `Session ${counter}`,
      summary: "Tended the hives.",
      verification: { status: "passed" },
      completedAt,
      events: Array.from({ length: eventCount }, (_, index) => ({ type: "note" as const, summary: `event ${index}` })),
    });
  return { store, addProject, finalize };
}

function expectReport(result: ReturnType<WorkIntelligenceStore["getReport"]>): WorkReport {
  if (result.outcome !== "report") {
    throw new Error("Expected a report");
  }
  return result;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

describe("report counts beyond the 200-Session detail limit", () => {
  it.each([200, 201, 202])("keeps day trend buckets and time slots equal to the totals with %i Sessions", (total) => {
    const { store, addProject, finalize } = setup();
    const { root } = addProject("Apiary");
    finalize(root, "2030-01-01T00:30:00.000Z");
    finalize(root, "2030-01-01T01:00:00.000Z");
    for (let index = 2; index < total; index += 1) {
      finalize(root, "2030-01-02T20:30:00.000Z");
    }

    const range = expectReport(
      store.getReport({ language: "zh-TW", period: "week", from: "2030-01-01", to: "2030-01-31" }),
    );
    expect(range.trendGranularity).toBe("day");
    expect(range.totals.sessions).toBe(total);
    expect(range.sessions).toHaveLength(Math.min(total, 200));
    expect(sum(range.trends.map((point) => point.sessions))).toBe(total);
    expect(sum(range.trends.map((point) => point.events))).toBe(range.totals.events);
    expect(range.trends[0]).toMatchObject({ date: "2030-01-01", sessions: 2, events: 6 });
    expect(range.trends[1]).toMatchObject({ date: "2030-01-02", sessions: total - 2 });
    expect(range.timeSlots).toEqual([]);

    const day = expectReport(store.getReport({ language: "zh-TW", period: "day", date: "2030-01-02" }));
    expect(day.timeSlots.map((slot) => slot.startHour)).toEqual([0, 4, 8, 12, 16, 20]);
    expect(sum(day.timeSlots.map((slot) => slot.sessions))).toBe(day.totals.sessions);
    expect(sum(day.timeSlots.map((slot) => slot.events))).toBe(day.totals.events);
    expect(day.timeSlots[5]?.sessions).toBe(total - 2);

    const firstDay = expectReport(store.getReport({ language: "zh-TW", period: "day", date: "2030-01-01" }));
    expect(firstDay.timeSlots[0]).toMatchObject({ sessions: 2, events: 6 });
    expect(sum(firstDay.timeSlots.map((slot) => slot.sessions))).toBe(2);
  });

  it("keeps month trend buckets equal to the totals when the earlier month is beyond the detail limit", () => {
    const { store, addProject, finalize } = setup();
    const { root } = addProject("Apiary");
    finalize(root, "2030-02-28T23:30:00.000Z");
    finalize(root, "2030-02-28T23:45:00.000Z");
    for (let index = 0; index < 200; index += 1) {
      finalize(root, "2030-03-01T00:30:00.000Z");
    }

    const report = expectReport(store.getReport({ language: "zh-TW", period: "quarter", date: "2030-03-15" }));
    expect(report.trendGranularity).toBe("month");
    expect(report.totals.sessions).toBe(202);
    expect(report.sessions).toHaveLength(200);
    expect(Object.fromEntries(report.trends.map((point) => [point.date, point.sessions]))).toMatchObject({
      "2030-02-01": 2,
      "2030-03-01": 200,
    });
    expect(sum(report.trends.map((point) => point.sessions))).toBe(202);
    expect(sum(report.trends.map((point) => point.events))).toBe(report.totals.events);
  });

  it("reads the Sessions and events of a period in one statement, and each decision once", () => {
    const { store, addProject, finalize } = setup();
    const { root } = addProject("Apiary");
    const { db } = store as unknown as { db: DatabaseSync };
    const months = ["2030-01-31T10:00:00.000Z", "2030-02-10T10:00:00.000Z", "2030-02-10T10:00:00.000Z"];
    const [, bare, busy] = months.map((completedAt) => {
      const saved = finalize(root, completedAt);
      if (saved.outcome !== "finalized") throw new Error("Expected a finalized Session");
      return saved.session.id;
    });
    db.prepare("DELETE FROM work_events WHERE session_id = ?").run(bare!);
    const statuses = [...Array.from({ length: 23 }, () => "pending"), "confirmed", "rejected", "promoted"];
    const insert = db.prepare(
      `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
       SELECT ?, id, project_id, ?, 'Move a hive.', 'agent_autonomous', ? FROM sessions WHERE id = ?`,
    );
    statuses.forEach((status, index) => insert.run(`decision-${index}`, index, status, busy!));

    let report: ReportPage | undefined;
    // The page: an Agent's report also reads the lists of decisions.
    const reads = capture(db, /work_events e|session_decisions d/, () => {
      const page = store.getReportPage({ language: "zh-TW", period: "month", date: "2030-02-10" });
      if (page.outcome !== "report") throw new Error("Expected a report");
      report = page;
    });
    expect(report!.totals).toMatchObject({ sessions: 2, events: 3 });
    expect(report!.trends.find((point) => point.date === "2030-02-10")).toMatchObject({ sessions: 2, events: 3 });
    expect(report!.comparison).toMatchObject({ sessions: { previous: 1 }, events: { previous: 3 } });
    expect(report!.agentAutonomousDecisions).toMatchObject({ total: 26, pending: 23 });
    expect(report!.agentAutonomousDecisions.pendingItems).toHaveLength(20);
    // The month and the one before it, one statement each, besides the events of the listed Sessions.
    expect(reads.filter((read) => read.sql.includes("GROUP BY project_id"))).toHaveLength(2);
    expect(reads.filter((read) => /COUNT\(\*\) FROM work_events/.test(read.sql))).toHaveLength(2);
    const decisions = reads.filter((read) => read.sql.includes("session_decisions d"));
    expect(decisions.map((read) => /review_status (?:IN \(([^)]*)\)|= ('\w+'))/.exec(read.sql)?.slice(1))).toEqual([
      ["'confirmed', 'rejected', 'promoted'", undefined],
      [undefined, "'pending'"],
    ]);
  });

  it("reads a report date by core's calendar rules: years 0000 to 0099 are taken as written", () => {
    const { store, addProject, finalize } = setup();
    const { root } = addProject("Antiquity");
    finalize(root, "0050-02-10T12:00:00.000Z");
    const report = expectReport(
      store.getReport({ language: "zh-TW", period: "month", date: "0050-02-10", timeZone: "UTC" }),
    );
    expect(report.range).toMatchObject({ from: "0050-02-01", to: "0050-02-28" });
    expect(report.totals.sessions).toBe(1);
    expect(store.getReport({ language: "zh-TW", period: "month", date: "0050-02-30" }).outcome).not.toBe("report");
  });

  it("scopes the counts to one project and leaves out voided Sessions and paused projects", () => {
    const { store, addProject, finalize } = setup();
    const alpha = addProject("Alpha");
    const beta = addProject("Beta");
    const paused = addProject("Paused");
    finalize(alpha.root, "2030-01-02T01:00:00.000Z");
    finalize(beta.root, "2030-01-02T05:00:00.000Z");
    finalize(beta.root, "2030-01-02T06:00:00.000Z", 0);
    const voided = finalize(alpha.root, "2030-01-02T09:00:00.000Z");
    finalize(paused.root, "2030-01-02T13:00:00.000Z");
    store.updateProject(paused.project.id, { status: "paused" });
    if (voided.outcome !== "finalized") {
      throw new Error("Expected a finalized Session");
    }
    store.setSessionVoid({ sessionId: voided.session.id, voided: true, reason: "test fixture" });

    const all = expectReport(store.getReport({ language: "zh-TW", period: "day", date: "2030-01-02" }));
    expect(all.totals).toMatchObject({ sessions: 3, events: 7 });
    expect(all.timeSlots.map((slot) => slot.sessions)).toEqual([1, 2, 0, 0, 0, 0]);

    const scoped = expectReport(
      store.getReport({ language: "zh-TW", period: "day", date: "2030-01-02", projectId: beta.project.id }),
    );
    expect(scoped.totals).toMatchObject({ sessions: 2, events: 4 });
    expect(scoped.timeSlots.map((slot) => slot.sessions)).toEqual([0, 2, 0, 0, 0, 0]);
    expect(sum(scoped.timeSlots.map((slot) => slot.events))).toBe(4);
  });

  it("buckets by the host calendar day and hour across a local midnight", () => {
    const previousTimeZone = process.env.TZ;
    process.env.TZ = "Asia/Taipei";
    try {
      const { store, addProject, finalize } = setup();
      const { root } = addProject("Apiary");
      finalize(root, "2030-01-01T15:59:00.000Z");
      finalize(root, "2030-01-01T16:00:00.000Z");
      finalize(root, "2030-01-02T03:59:00.000Z");

      const first = expectReport(store.getReport({ language: "zh-TW", period: "day", date: "2030-01-01" }));
      expect(first.totals.sessions).toBe(1);
      expect(first.timeSlots.map((slot) => slot.sessions)).toEqual([0, 0, 0, 0, 0, 1]);
      const second = expectReport(store.getReport({ language: "zh-TW", period: "day", date: "2030-01-02" }));
      expect(second.totals.sessions).toBe(2);
      expect(second.timeSlots.map((slot) => slot.sessions)).toEqual([1, 0, 1, 0, 0, 0]);
    } finally {
      if (previousTimeZone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = previousTimeZone;
      }
    }
  });

  it("counts Sessions on a daylight saving day by their local hour", () => {
    const previousTimeZone = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const { store, addProject, finalize } = setup();
      const { root } = addProject("Apiary");
      // 2030-03-10 is the spring-forward day: 02:00 EST jumps to 03:00 EDT.
      finalize(root, "2030-03-10T06:59:00.000Z");
      finalize(root, "2030-03-10T07:00:00.000Z");
      finalize(root, "2030-03-11T03:59:00.000Z");

      const day = expectReport(store.getReport({ language: "zh-TW", period: "day", date: "2030-03-10" }));
      expect(day.totals.sessions).toBe(3);
      expect(day.timeSlots.map((slot) => slot.sessions)).toEqual([2, 0, 0, 0, 0, 1]);
      expect(sum(day.trends.map((point) => point.sessions))).toBe(3);
    } finally {
      if (previousTimeZone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = previousTimeZone;
      }
    }
  });

  it("lists every Session of the period in the Markdown export", () => {
    const { store, addProject, finalize } = setup();
    const { root } = addProject("Apiary");
    for (let index = 0; index < 201; index += 1) {
      finalize(root, "2030-01-02T12:00:00.000Z");
    }

    const exported = store.exportReport({ language: "zh-TW", period: "day", date: "2030-01-02", format: "markdown" });
    const content = exported.outcome === "report_export" ? exported.content : "";
    expect(
      content
        .split("## 主要完成事項")[1]!
        .split("\n## ")[0]!
        .match(/^- \*\*/gm),
    ).toHaveLength(201);
    expect(content).toContain("| 12:00–15:59 | 201 | 603 |");
  });
});
