import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const resources: Array<{ root: string; store: WorkIntelligenceStore }> = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wi-report-sources-"));
  const store = new WorkIntelligenceStore(":memory:");
  resources.push({ root, store });
  const project = store.addProject("Fictional consistency orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (key: string, completedAt: string) => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: "Verified fictional delivery.",
      completedAt,
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Missing synthetic source");
    return saved.session.id;
  };
  const a = finalize("source-a", "2026-09-10T12:00:00.000Z");
  const b = finalize("source-b", "2026-09-10T13:00:00.000Z");
  const request = (key = "request-1") => {
    const requested = store.createReportSynthesisRequest({
      period: "week",
      date: "2026-09-10",
      projectId: project.id,
      idempotencyKey: key,
    });
    if (requested.outcome !== "report_synthesis_request") throw new Error("Missing synthetic request");
    return requested.request.id;
  };
  return { root, store, project, a, b, request, finalize };
}

function payload(requestId: string, overrides: Record<string, unknown> = {}) {
  return {
    requestId,
    title: "Fictional weekly report",
    executiveSummary: "Original executive summary.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [],
    generatedByAgent: "fixture",
    promptVersion: "fixture-v1",
    ...overrides,
  };
}

const block = (ids: string[]) => ({ title: "Fictional block", detail: "Verified detail.", sourceSessionIds: ids });

afterEach(() => {
  for (const { root, store } of resources.splice(0)) {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("report summary block citations", () => {
  it("refuses a highlight citing a Session missing from the top-level list, stores nothing, then saves the corrected payload", () => {
    const { store, a, b, request } = fixture();
    const requestId = request();
    const bad = payload(requestId, { highlights: [block([b])], sourceSessionIds: [a] });

    expect(store.saveReportSummary(bad)).toMatchObject({
      outcome: "report_summary_sources_incomplete",
      requestId,
      incompleteBlocks: [{ section: "highlights", blockIndex: 0, missingSessionIds: [b] }],
    });
    expect(store.listReportSummaries({ currentOnly: false })).toMatchObject({ summaries: [] });
    expect(store.getReportSynthesisRequest(requestId)).toMatchObject({ request: { status: "pending" } });

    const fixed = payload(requestId, { highlights: [block([b])], sourceSessionIds: [a, b] });
    const saved = store.saveReportSummary(fixed);
    expect(saved).toMatchObject({ outcome: "report_summary_saved", duplicate: false });
    if (saved.outcome !== "report_summary_saved") throw new Error("Expected saved summary");
    expect(store.getReportPresentation(saved.summary.id).revision).toBe(0);
    expect(
      store.exportReportPresentation({ summaryId: saved.summary.id, revision: 0, locale: "en-US" }).content,
    ).toContain("Based on 2 work records");
    expect(store.saveReportSummary(fixed)).toMatchObject({
      outcome: "report_summary_saved",
      duplicate: true,
      summary: { id: saved.summary.id },
    });
  });

  it("reports every offending block across sections with 0-based indexes and only the missing ids of mixed blocks", () => {
    const { store, a, b, request } = fixture();
    const requestId = request();
    const result = store.saveReportSummary(
      payload(requestId, {
        highlights: [block([a])],
        risks: [block([a]), block([a, b])],
        nextSteps: [block([b])],
        sourceSessionIds: [a],
      }),
    );
    expect(result).toMatchObject({
      outcome: "report_summary_sources_incomplete",
      incompleteBlocks: [
        { section: "risks", blockIndex: 1, missingSessionIds: [b] },
        { section: "nextSteps", blockIndex: 0, missingSessionIds: [b] },
      ],
    });
    expect(store.getReportSynthesisRequest(requestId)).toMatchObject({ request: { status: "pending" } });
  });

  it("allows a top-level list larger than the block citations", () => {
    const { store, a, b, request } = fixture();
    expect(
      store.saveReportSummary(payload(request(), { highlights: [block([a])], sourceSessionIds: [a, b] })),
    ).toMatchObject({ outcome: "report_summary_saved", duplicate: false });
  });

  it("keeps the previous current summary after a refused replacement", () => {
    const { store, a, b, request } = fixture();
    const first = store.saveReportSummary(payload(request("first"), { sourceSessionIds: [a] }));
    if (first.outcome !== "report_summary_saved") throw new Error("Expected first summary");
    const secondId = request("second");
    expect(
      store.saveReportSummary(payload(secondId, { highlights: [block([b])], sourceSessionIds: [a] })),
    ).toMatchObject({ outcome: "report_summary_sources_incomplete" });
    expect(store.listReportSummaries({ currentOnly: false })).toMatchObject({
      summaries: [{ id: first.summary.id, isCurrent: true }],
    });
    expect(store.getReportSynthesisRequest(secondId)).toMatchObject({ request: { status: "pending" } });
  });

  it("keeps refusing top-level sources outside the request or voided", () => {
    const { store, a, b, request, finalize } = fixture();
    const requestId = request();
    const outside = finalize("outside", "2026-10-20T12:00:00.000Z");
    expect(store.saveReportSummary(payload(requestId, { sourceSessionIds: [outside] }))).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      invalidSources: [{ sessionId: outside, problem: "not_in_request" }],
    });
    store.setSessionVoid({ sessionId: b, voided: true, reason: "Fictional" });
    expect(store.saveReportSummary(payload(requestId, { sourceSessionIds: [a, b] }))).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      invalidSources: [{ sessionId: b, problem: "voided" }],
    });
    expect(store.listReportSummaries({ currentOnly: false })).toMatchObject({ summaries: [] });
  });

  it("reports a block id outside the request without any detail beyond the id the Agent sent", () => {
    const { store, a, request, finalize } = fixture();
    const outside = finalize("outside", "2026-10-20T12:00:00.000Z");
    const result = store.saveReportSummary(
      payload(request(), { highlights: [block([outside])], sourceSessionIds: [a] }),
    );
    // Listing it at the top would be refused too, so it is named as unusable at once.
    expect(result).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      invalidSources: [{ sessionId: outside, problem: "not_in_request" }],
      incompleteBlocks: [{ section: "highlights", blockIndex: 0, missingSessionIds: [outside] }],
    });
    expect(JSON.stringify(result)).not.toContain("Fictional outside");
  });

  it("recovers by requesting the same range again with a new key and saving a corrected summary", () => {
    const { store, a, b, request } = fixture();
    const first = store.saveReportSummary(payload(request("first"), { sourceSessionIds: [a] }));
    if (first.outcome !== "report_summary_saved") throw new Error("Expected first summary");
    const secondId = request("second");
    const saved = store.saveReportSummary(payload(secondId, { highlights: [block([b])], sourceSessionIds: [a, b] }));
    if (saved.outcome !== "report_summary_saved") throw new Error("Expected corrected summary");
    const listed = store.listReportSummaries({ currentOnly: false });
    expect(listed).toMatchObject({ summaries: expect.arrayContaining([{ ...first.summary, isCurrent: false }]) });
    expect(store.listReportSummaries({})).toMatchObject({ summaries: [{ id: saved.summary.id, isCurrent: true }] });
    expect(store.getReportPresentation(saved.summary.id).revision).toBe(0);
  });
});
