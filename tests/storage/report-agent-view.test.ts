import { mkdtempSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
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
import { builtBeforeReads } from "../helpers/build-projections.js";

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
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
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
    language: "zh-TW",
    ...WEEK,
    ...extra,
    ...(cursor ? { cursor } : {}),
    limit: SESSION_DIGESTS_PAGE_LIMIT,
    budget: {
      capacity: maxCharacters,
      frame: (frame) => agentReportFrameLength(frame, maxCharacters, store.sessionSources()),
      weigh: agentSourceWeight,
    },
  });
  if (result.outcome !== "report_sources") throw new Error(result.outcome);
  return toAgentReport(result, maxCharacters, store.sessionSources());
}

function readAll(store: WorkIntelligenceStore, maxCharacters: number) {
  const pages = [agentReport(store, maxCharacters)];
  for (;;) {
    const last = pages.at(-1)!;
    if (last.completeness.state !== "partial" || !("nextCursor" in last.completeness)) return pages;
    pages.push(agentReport(store, maxCharacters, last.completeness.nextCursor));
  }
}

/** One `work_get_report_context` call, as the MCP makes it. */
function agentContext(
  store: WorkIntelligenceStore,
  requestId: string,
  maxCharacters = 24_000,
  cursor?: string,
  extra: object = {},
) {
  const view = toAgentReportContext(
    store.getReportSynthesisContext({
      requestId,
      ...(cursor ? { cursor } : {}),
      budget: {
        capacity: maxCharacters,
        frame: (frame) => agentContextFrameLength(frame, maxCharacters, store.sessionSources(), extra),
        weigh: agentSourceWeight,
      },
    }),
    maxCharacters,
    store.sessionSources(),
    extra,
  );
  if (view.outcome !== "report_context") throw new Error(view.outcome);
  return view;
}

describe("Agent report pages", () => {
  it("passes non-report outcomes through unchanged", () => {
    const { store } = setup(0);
    const result = store.getReportSources({
      language: "zh-TW",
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
    // An ordinary request is given as stored, but for its sources.
    const { sourceSessionIds: _ids, status: _status, ...request } = created.request;
    expect(first.request).toMatchObject(request);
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

  it("fits the smallest answer with the widest texts and ids an import can bring, and lists every source once", () => {
    const { store, ids } = setup(30, "z".repeat(220));
    const project = store.listProjects()[0]!;
    const created = store.createReportSynthesisRequest({ ...WEEK, projectId: project.id });
    if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request");
    const db = (store as unknown as { db: DatabaseSync }).db;
    db.exec("PRAGMA foreign_keys = OFF");
    // JSON writes this unit as six characters; an emoji sits across each preview's limit.
    const wide = "\u0001".repeat(30_000);
    const wideId = "w".repeat(3_000);
    const longId = "l".repeat(200);
    const rename = db.prepare("UPDATE sessions SET id = ?, title = ?, summary = ? WHERE id = ?");
    rename.run(wideId, `${"t".repeat(118)}😀😀`, `${"s".repeat(238)}😀😀`, ids[3]!);
    rename.run(longId, wide, wide, ids[4]!);
    db.prepare("UPDATE projects SET name = ?, repository_url = ?").run(wide, wide);
    const requestId = "r".repeat(200);
    const sources = created.request.sourceSessionIds.map((id) =>
      id === ids[3] ? wideId : id === ids[4] ? longId : id,
    );
    db.prepare(
      "UPDATE report_synthesis_requests SET id = ?, idempotency_key = ?, failure_reason = ?, source_session_ids_json = ?",
    ).run(requestId, wide, wide, JSON.stringify(sources));

    const server = { message: "m".repeat(1_500) };
    const read = (cursor?: string) => {
      const answer = agentContext(store, requestId, 12_000, cursor, { server });
      expect(JSON.stringify(answer).length).toBeLessThanOrEqual(12_000);
      return answer;
    };
    const pages = [read()];
    for (let last = pages[0]!; last.completeness.state === "partial" && "nextCursor" in last.completeness;) {
      last = read(last.completeness.nextCursor);
      pages.push(last);
    }
    const [first] = pages;
    expect(first!.request).toMatchObject({
      idOmitted: "too_wide",
      projectNameTruncated: true,
      idempotencyKeyTruncated: true,
      failureReasonTruncated: true,
    });
    expect(first!.report!.project).toMatchObject({ nameTruncated: true, repositoryUrlTruncated: true });
    const listed = pages.flatMap(({ sessions }) => sessions);
    expect(listed.map((session) => session.id ?? session.idOmitted)).toEqual(
      sources.map((id) => (id === wideId ? "too_wide" : id)),
    );
    const cut = listed.find((session) => session.idOmitted)!;
    expect(cut.title).toBe(`${"t".repeat(118)}…`);
    expect(cut.summary).toBe(`${"s".repeat(238)}…`);

    store.cancelReportSynthesisRequest(requestId);
    const closed = toAgentReportContext(
      store.getReportSynthesisContext({ requestId }),
      12_000,
      store.sessionSources(),
      { server },
    );
    expect(closed).toMatchObject({ outcome: "report_synthesis_request_not_ready", sourceSessionCount: 30 });
    expect(JSON.stringify(closed).length).toBeLessThanOrEqual(12_000);

    store.databaseHandle
      .prepare("UPDATE report_synthesis_requests SET source_session_ids_json = '[' WHERE id = ?")
      .run(requestId);
    const unread = toAgentReportContext(
      store.getReportSynthesisContext({ requestId }),
      12_000,
      store.sessionSources(),
      { server },
    );
    expect(unread).toMatchObject({ request: { unreadable: ["sourceSessionIds"] } });
    expect(unread).not.toHaveProperty("sourceSessionCount");
  });

  it("keeps as much evidence of an over-heavy source as every answer size holds, separators and counts included", () => {
    const { store, ids } = setup(1);
    for (let index = 0; index < 150; index += 1) {
      store.attachEvidence({ sessionId: ids[0]!, kind: "test", reference: `r-${index}`, summary: "Hive." });
    }
    const created = store.createReportSynthesisRequest({ ...WEEK });
    if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request");
    const context = store.getReportSynthesisContext({ requestId: created.request.id });
    const total = context.outcome === "report_context" ? context.evidence.length : 0;
    // One entry is under 300 characters, so these sizes meet every position of the cut within an entry.
    for (let size = 12_000; size < 12_300; size += 1) {
      const answer = toAgentReportContext(context, size, store.sessionSources());
      if (answer.outcome !== "report_context") throw new Error(answer.outcome);
      const { evidence, projection } = answer;
      expect(evidence.length + projection.budgetOmitted.evidence!).toBe(total);
      expect(JSON.stringify(answer).length).toBeLessThanOrEqual(size);
      expect(JSON.stringify(answer).length + JSON.stringify(evidence.at(-1)).length + 3).toBeGreaterThan(size);
    }
  });

  it("marks a refused project's id when it is too wide", () => {
    const { store } = setup(1);
    const project = store.listProjects()[0]!;
    const created = store.createReportSynthesisRequest({ ...WEEK, projectId: project.id });
    if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request");
    store.updateProject(project.id, { status: "paused" });
    const db = (store as unknown as { db: DatabaseSync }).db;
    db.exec("PRAGMA foreign_keys = OFF");
    const projectId = "p".repeat(3_000);
    db.prepare("UPDATE projects SET id = ?").run(projectId);
    db.prepare("UPDATE report_synthesis_requests SET project_id = ?").run(projectId);
    const refused = store.getReportSynthesisContext({ requestId: created.request.id });
    expect(refused).toMatchObject({ outcome: "skipped", projectId });
    const answer = toAgentReportContext(refused, 24_000, store.sessionSources());
    expect(answer).toMatchObject({ outcome: "skipped", projectIdOmitted: "too_wide" });
    expect(answer).not.toHaveProperty("projectId");
  });

  it("passes other outcomes through", () => {
    const { store } = setup(1);
    const missing = store.getReportSynthesisContext({ requestId: "missing-request" });
    expect(toAgentReportContext(missing, 24_000, store.sessionSources())).toEqual(missing);
  });

  it("keeps a pending report block and reserves its wider completeness", () => {
    const { store } = setup(2);
    const read = store.getReportSources({ language: "zh-TW", ...WEEK, limit: SESSION_DIGESTS_PAGE_LIMIT });
    if (read.outcome !== "report_sources" || !read.report) throw new Error("Expected a first page");
    const completeness = { state: "pending", projection: "session_paths", reason: "newer_version" } as const;
    const report = { ...read.report, completeness };
    const sources = store.sessionSources();
    expect(agentReportFrameLength({ ...read, report }, 24_000, sources)).toBeGreaterThan(
      agentReportFrameLength(read, 24_000, sources),
    );
    expect(toAgentReport({ ...read, report }, 24_000, sources).completeness).toMatchObject(completeness);
  });

  it("keeps the full report whole, each Session row with where it was made", () => {
    const { store } = setup(2);
    const report = store.getReport({ language: "zh-TW", ...WEEK });
    if (report.outcome !== "report") throw new Error("Expected a report");
    const missing = store.getReport({ language: "zh-TW", ...WEEK, projectId: "missing-project" });
    const sourced = <Row extends object>(rows: readonly Row[]) => rows.map((row) => ({ ...row, checkout: "unknown" }));
    expect(toFullReport(report, store.sessionSources())).toEqual({
      ...report,
      sessions: sourced(report.sessions),
      completedWork: sourced(report.completedWork),
    });
    expect(toFullReport(missing, store.sessionSources())).toBe(missing);
  });
});
