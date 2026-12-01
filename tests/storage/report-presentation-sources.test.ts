import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REPORT_SOURCE_SESSION_LIMIT, emptyReportPresentation } from "../../packages/core/src/index.js";
import { ReportPresentationError } from "../../packages/storage/src/report-presentation-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { seedLargeReportPresentation } from "../helpers/report-presentation-fixture.js";

const resources: Array<{ root: string; store: WorkIntelligenceStore }> = [];
function seed(count: number) {
  const root = mkdtempSync(join(tmpdir(), "wi-presentation-sources-"));
  const store = new WorkIntelligenceStore(":memory:");
  resources.push({ root, store });
  return { store, ...seedLargeReportPresentation(store, root, count) };
}
function exportMarkdown(store: WorkIntelligenceStore, summaryId: string, revision: number) {
  return store.exportReportPresentation({ summaryId, revision, locale: "en-US" });
}
afterEach(() => {
  for (const { root, store } of resources.splice(0)) {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
describe("report presentation with many sources", () => {
  it.each([200, 201])("reads, updates and exports a report citing %i sources", (count) => {
    const { store, summary, ids, last } = seed(count);
    expect(summary.sourceSessionIds).toHaveLength(count);
    expect(store.getReportPresentation(summary.id)).toMatchObject({ revision: 0, state: emptyReportPresentation() });
    const state = { pinned: ["highlights" as const], hidden: [], overrides: [] };
    const updated = store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 0, state });
    expect(updated.revision).toBe(1);
    expect(updated.state.pinned).toEqual(["highlights"]);
    const exported = exportMarkdown(store, summary.id, 1);
    expect(exported.summaryId).toBe(summary.id);
    for (const id of ids) expect(exported.content).toContain(`- ${id}`);
    expect(exported.content).toContain(last);
  });
  it("keeps the whole source list through the published cap", { timeout: 120_000 }, () => {
    const { store, summary, ids, last } = seed(REPORT_SOURCE_SESSION_LIMIT);
    expect(summary.sourceSessionIds).toHaveLength(REPORT_SOURCE_SESSION_LIMIT);
    expect(new Set(summary.sourceSessionIds)).toEqual(new Set(ids));
    expect(store.getReportPresentation(summary.id).revision).toBe(0);
    const exported = exportMarkdown(store, summary.id, 0);
    const lines = exported.content.split("\n");
    const start = lines.findIndex((line) => line === `- ${summary.sourceSessionIds[0]}`);
    expect(lines.slice(start, start + REPORT_SOURCE_SESSION_LIMIT)).toEqual(
      summary.sourceSessionIds.map((id) => `- ${id}`),
    );
    expect(lines[start]).toBe(`- ${summary.sourceSessionIds[0]}`);
    expect(lines[start + REPORT_SOURCE_SESSION_LIMIT - 1]).toBe(`- ${last}`);
    expect(exported.content).toContain(`Source Sessions: ${last}`);
  });
  it("refuses read, update and export when a source near the end is voided", () => {
    const { store, summary } = seed(201);
    store.setSessionVoid({
      sessionId: summary.sourceSessionIds.at(-2)!,
      voided: true,
      reason: "Fictional invalidation",
    });
    expect(() => store.getReportPresentation(summary.id)).toThrowError(ReportPresentationError);
    expect(() =>
      store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 0, state: emptyReportPresentation() }),
    ).toThrowError(ReportPresentationError);
    expect(() => exportMarkdown(store, summary.id, 0)).toThrowError(ReportPresentationError);
  });
});
