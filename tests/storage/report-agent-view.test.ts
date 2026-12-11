import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentContextFrameLength,
  agentReportFrameLength,
  agentSourceWeight,
  toAgentReport,
  toAgentReportContext,
  toFullReport,
} from "../../packages/storage/src/report-agent-view.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { SESSION_DIGESTS_PAGE_LIMIT } from "../../packages/schema/src/index.js";

// Storage tests run with TZ=UTC.
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup(sessionCount: number, summary = "Tended the hives.") {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-agent-view-"));
  tempDirs.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Apiary", root);
  store.updateProject(project.id, { status: "tracked" });
  const ids: string[] = [];
  for (let index = 0; index < sessionCount; index++) {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `session-${index}`,
      title: `${"T".repeat(index === 0 ? 130 : 5)}-${index}`,
      summary: index === 0 ? summary.padEnd(300, "s") : summary,
      verification: { status: "passed" },
      completedAt: `2030-01-10T${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00.000Z`,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    ids.push(result.session.id);
  }
  return { store, ids };
}

const WEEK = { period: "week", date: "2030-01-10" } as const;

/** One `work_get_report` view=agent call, as the MCP makes it. */
function agentReport(store: WorkIntelligenceStore, maxCharacters = 24_000, cursor?: string, extra: object = {}) {
  const result = store.getReportSources({
    ...WEEK,
    ...extra,
    ...(cursor ? { cursor } : {}),
    limit: SESSION_DIGESTS_PAGE_LIMIT,
    budget: {
      capacity: maxCharacters,
      frame: (frame) => agentReportFrameLength(frame.report, maxCharacters),
      weigh: agentSourceWeight,
    },
  });
  if (result.outcome !== "report_sources") throw new Error(result.outcome);
  return toAgentReport(result, maxCharacters);
}

function readAll(store: WorkIntelligenceStore, maxCharacters: number) {
  const pages = [agentReport(store, maxCharacters)];
  for (;;) {
    const last = pages.at(-1)!;
    if (last.completeness.state !== "partial" || !("nextCursor" in last.completeness)) return pages;
    pages.push(agentReport(store, maxCharacters, last.completeness.nextCursor));
  }
}

/** One `work_get_report_context` view=agent call, as the MCP makes it. */
function agentContext(store: WorkIntelligenceStore, requestId: string, maxCharacters = 24_000, cursor?: string) {
  const view = toAgentReportContext(
    store.getReportSynthesisContext({
      requestId,
      ...(cursor ? { cursor } : {}),
      budget: {
        capacity: maxCharacters,
        frame: (frame) => agentContextFrameLength(frame, maxCharacters),
        weigh: agentSourceWeight,
      },
    }),
    maxCharacters,
  );
  if (view.outcome !== "report_context") throw new Error(view.outcome);
  return view;
}

describe("Agent report pages", () => {
  it("passes non-report outcomes through unchanged", () => {
    const { store } = setup(0);
    const result = store.getReportSources({
      ...WEEK,
      projectId: "missing-project",
      budget: { capacity: 24_000, frame: () => 0, weigh: agentSourceWeight },
    });
    expect(result.outcome).toBe("skipped");
  });

  it("previews sessions with truncation markers, drops the full completed work and names evidence by Session id", () => {
    const { store, ids } = setup(3);
    store.attachEvidence({ sessionId: ids[1]!, kind: "test", reference: "artifacts/hive.txt", summary: "Hive count." });
    const view = agentReport(store);
    if (view.outcome !== "report") throw new Error("Expected the first page");

    expect(view).not.toHaveProperty("completedWork");
    expect(view).not.toHaveProperty("sourceSessionIds");
    expect(view.projection).toMatchObject({ view: "agent", previewOnly: true, maxCharacters: 24_000 });
    expect(view.sessions).toHaveLength(3);
    const truncated = view.sessions.find((session) => session.title.length === 120);
    expect(truncated?.truncatedFields).toEqual(["title", "summary"]);
    expect(truncated?.summary).toHaveLength(240);
    const attached = view.evidence.find((item) => item.kind === "attached");
    expect(attached).toMatchObject({ sessionId: ids[1], reference: "artifacts/hive.txt" });
    expect(attached?.evidenceId).toEqual(expect.any(String));
    for (const item of view.evidence) expect(item).not.toHaveProperty("sessionTitle");
    expect(view.completeness).toEqual({ state: "complete" });
  });

  it.each([12_000, 24_000, 60_000])(
    "reads every source once, in order, under maxCharacters %i: each page the longest prefix that fits",
    (maxCharacters) => {
      const { store, ids } = setup(150, "x".repeat(200));
      for (const id of ids.slice(0, 40))
        store.attachEvidence({ sessionId: id, kind: "test", reference: `ref-${id}`, summary: "y".repeat(400) });
      const pages = readAll(store, maxCharacters);
      const listed = pages.flatMap((page) => page.sessions.map((session) => session.id));
      expect(listed).toEqual([...ids].reverse());
      expect(pages[0]!.outcome).toBe("report");
      for (const [index, page] of pages.entries()) {
        const length = JSON.stringify(page).length;
        expect(length).toBeLessThanOrEqual(maxCharacters);
        if (index > 0) {
          expect(page.outcome).toBe("report_page");
          expect(page).not.toHaveProperty("totals");
        }
        const next = pages[index + 1];
        if (!next) {
          expect(page.completeness.state).toBe("complete");
          continue;
        }
        // 60,000 characters hold more previews than the Session list's page bound (L at 24,000): that page ends at L.
        if (page.completeness.state === "partial" && page.completeness.reason === "page_limit") {
          expect(page.sessions).toHaveLength(SESSION_DIGESTS_PAGE_LIMIT);
          continue;
        }
        expect(page.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
        // The next page's first source did not fit: this page is the longest prefix. F reserves the longest cursor and
        // the longer partial reason, which this page's own completeness may be shorter than.
        const reserve = 64;
        const first = next.sessions[0]!;
        const evidence = next.evidence.filter((item) => item.sessionId === first.id);
        const weight =
          JSON.stringify(first).length + 1 + evidence.reduce((sum, e) => sum + JSON.stringify(e).length + 1, 0);
        expect(length + weight + reserve).toBeGreaterThan(maxCharacters);
      }
      expect(pages.length).toBeGreaterThan(1);
    },
  );

  it.each([12_000, 60_000])(
    "keeps a Session whose evidence alone outweighs %i characters within the answer, and counts what it left",
    (maxCharacters) => {
      const { store, ids } = setup(3);
      // 40 attachments of ~2,000 characters each: one source heavier than any answer, so its page takes it alone.
      for (let index = 0; index < 40; index++)
        store.attachEvidence({
          sessionId: ids[1]!,
          kind: "test",
          reference: `ref-${index}`,
          summary: "z".repeat(2_000),
        });
      const pages = readAll(store, maxCharacters);
      expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual([...ids].reverse());
      const heavy = pages.find((page) => page.sessions.some((session) => session.id === ids[1]))!;
      expect(heavy.sessions.map((session) => session.id)).toEqual([ids[1]]);
      expect(JSON.stringify(heavy).length).toBeLessThanOrEqual(maxCharacters);
      const kept = heavy.evidence.filter((item) => item.kind === "attached").length;
      expect(kept).toBeGreaterThan(0);
      expect(kept + heavy.projection.budgetOmitted.evidence!).toBe(40);
      // What it kept is the longest prefix: one more entry would not have fit.
      expect(JSON.stringify(heavy).length + 2_050).toBeGreaterThan(maxCharacters);
      for (const page of pages) expect(JSON.stringify(page).length).toBeLessThanOrEqual(maxCharacters);
      // The synthesis context pages the same sources under the same rule.
      const request = store.createReportSynthesisRequest(WEEK);
      if (request.outcome !== "report_synthesis_request") throw new Error(request.outcome);
      let context = agentContext(store, request.request.id, maxCharacters);
      const read = [...context.sessions];
      for (;;) {
        expect(JSON.stringify(context).length).toBeLessThanOrEqual(maxCharacters);
        if (context.completeness.state !== "partial" || !("nextCursor" in context.completeness)) break;
        context = agentContext(store, request.request.id, maxCharacters, context.completeness.nextCursor);
        read.push(...context.sessions);
      }
      expect(read.map((session) => session.id).sort()).toEqual([...ids].sort());
    },
  );

  it("keeps the block on the first page within the budget and clamps the character budget", () => {
    const { store } = setup(5);
    const first = agentReport(store, 1);
    expect(first.projection.maxCharacters).toBe(12_000);
    expect(agentReport(store, 999_999).projection.maxCharacters).toBe(60_000);
    if (first.outcome !== "report") throw new Error("Expected the first page");
    expect(first.totals.sessions).toBe(5);
  });

  it("filters evidence, never Sessions, by evidenceKind and evidenceQuery", () => {
    const { store, ids } = setup(4);
    store.attachEvidence({ sessionId: ids[2]!, kind: "test", reference: "artifacts/bee.txt", summary: "Bee count." });
    const view = agentReport(store, 24_000, undefined, { evidenceKind: "attached", evidenceQuery: "bee" });
    expect(view.sessions).toHaveLength(4);
    expect(view.evidence.map((item) => item.reference)).toEqual(["artifacts/bee.txt"]);
  });
});

describe("Agent report context pages", () => {
  it("sends the report block and coverage on the first page only; cursor pages carry their sources", () => {
    const { store, ids } = setup(30, "z".repeat(220));
    for (const id of ids) store.attachEvidence({ sessionId: id, kind: "test", reference: "fixture", summary: "Hive." });
    const created = store.createReportSynthesisRequest({ ...WEEK });
    if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request");
    const first = agentContext(store, created.request.id, 12_000);
    expect(first.request).not.toHaveProperty("sourceSessionIds");
    expect(first).not.toHaveProperty("handoffSummaries");
    expect(first.report).toMatchObject({ totals: { sessions: 30 }, periodSummary: expect.any(String) });
    expect(first.report).not.toHaveProperty("evidence");
    expect(first.coverage).toMatchObject({ requestedSessions: 30, eligibleSessions: 30, unavailableSessions: 0 });
    const [project] = first.report!.projects;
    expect(project).toMatchObject({ sessionCount: 30, sourceSessionIdsOmittedCount: 22 });
    expect(first.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
    const pages = [first];
    while (pages.at(-1)!.completeness.state === "partial") {
      const { completeness } = pages.at(-1)!;
      pages.push(
        agentContext(store, created.request.id, 12_000, "nextCursor" in completeness ? completeness.nextCursor : ""),
      );
    }
    for (const page of pages.slice(1)) {
      expect(page).not.toHaveProperty("report");
      expect(page).not.toHaveProperty("coverage");
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(12_000);
      const sessions = new Set(page.sessions.map((session) => session.id));
      expect(new Set(page.evidence.map((item) => item.sessionId))).toEqual(sessions);
    }
    expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual(
      created.request.sourceSessionIds,
    );
  });

  it("passes other outcomes through", () => {
    const { store } = setup(1);
    const missing = store.getReportSynthesisContext({ requestId: "missing-request" });
    expect(toAgentReportContext(missing, 24_000)).toEqual(missing);
  });

  it("keeps the full report whole except sessionTruncation and the Web's evidence page", () => {
    const { store } = setup(2);
    const report = store.getReport({ ...WEEK, includeAllEvidence: true });
    if (report.outcome !== "report") throw new Error("Expected a report");
    const missing = store.getReport({ ...WEEK, projectId: "missing-project" });
    const { sessionTruncation: _legacy, evidencePageInfo: _page, ...rest } = report;
    expect(toFullReport(report)).toEqual(rest);
    expect(toFullReport(missing)).toBe(missing);
  });
});
