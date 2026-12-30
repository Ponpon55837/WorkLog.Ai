import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { REPORT_SOURCE_SESSION_LIMIT, emptyReportPresentation } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { seedLargeReportPresentation } from "../helpers/report-presentation-fixture.js";

const resources: Array<{ root: string; store: WorkIntelligenceStore }> = [];
function seed(count: number) {
  const root = mkdtempSync(join(tmpdir(), "wi-presentation-sources-"));
  const store = new WorkIntelligenceStore(":memory:");
  resources.push({ root, store });
  return { store, ...seedLargeReportPresentation(store, root, count) };
}
/** The statements each of the three reads of a report runs, however many sources it cites. */
function statementsOf({ store, summary }: { store: WorkIntelligenceStore; summary: { id: string } }) {
  const { db } = store as unknown as { db: DatabaseSync };
  const count = (read: () => unknown) => withReadProbe(db, read).totals.executions;
  return {
    read: count(() => store.getReportPresentation(summary.id)),
    history: count(() => store.listReportPresentationHistory({ summaryId: summary.id })),
    export: count(() => exportMarkdown(store, summary.id, 0)),
  };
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
  it(
    "keeps the whole source list through the published cap, read as often as 2 sources are",
    { timeout: 120_000 },
    () => {
      const { store, summary, ids, last } = seed(REPORT_SOURCE_SESSION_LIMIT);
      const few = statementsOf(seed(2));
      expect(few.read).toBeGreaterThan(0);
      expect(statementsOf({ store, summary })).toEqual(few);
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
    },
  );
  it("reads, updates and exports, naming the voided source near the end", () => {
    const { store, summary } = seed(201);
    const sessionId = summary.sourceSessionIds.at(-2)!;
    store.setSessionVoid({ sessionId, voided: true, reason: "Fictional invalidation" });
    const expected = [{ sessionId, reason: "voided" }];
    expect(store.getReportPresentation(summary.id).sources).toEqual(expected);
    expect(
      store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 0, state: emptyReportPresentation() })
        .sources,
    ).toEqual(expected);
    expect(exportMarkdown(store, summary.id, 0).content).toContain(`- ${sessionId} — voided`);
  });
});

describe("a report of every project (#567)", () => {
  const day = "2026-09-10";
  function finalize(store: WorkIntelligenceStore, root: string, key: string, status: "passed" | "failed" = "passed") {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: "Verified synthetic work.",
      completedAt: `${day}T12:00:00.000Z`,
      changedFiles: [],
      verification: { status },
    });
    if (saved.outcome !== "finalized") throw new Error("Missing source");
    return saved.session.id;
  }

  /** Two projects with one Session each, and a report whose two blocks cite one of them each. */
  function seedTwoProjects() {
    const store = new WorkIntelligenceStore(":memory:");
    const root = mkdtempSync(join(tmpdir(), "wi-presentation-projects-"));
    resources.push({ root, store });
    const [ownRoot, otherRoot] = [join(root, "own"), join(root, "other")] as const;
    for (const folder of [ownRoot, otherRoot]) mkdirSync(folder);
    const projects = [ownRoot, otherRoot].map((root, index) => {
      const project = store.addProject(`Fictional orchard ${index}`, root);
      store.updateProject(project.id, { status: "tracked" });
      return project;
    });
    const own = finalize(store, ownRoot, "own");
    const other = finalize(store, otherRoot, "other");
    const requested = store.createReportSynthesisRequest({ period: "week", date: day });
    if (requested.outcome !== "report_synthesis_request") throw new Error("Missing request");
    store.getReportSynthesisContext({ requestId: requested.request.id });
    const block = (sourceSessionId: string) => ({
      title: "Fictional outcome",
      detail: "Original verified detail.",
      sourceSessionIds: [sourceSessionId],
    });
    const saved = store.saveReportSummary({
      requestId: requested.request.id,
      title: "Fictional report of two projects",
      executiveSummary: "Original executive summary.",
      themes: [],
      highlights: [block(own)],
      verification: [block(other)],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [own, other],
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    });
    if (saved.outcome !== "report_summary_saved") throw new Error("Missing synthetic summary");
    return { store, projects, own, other, summary: saved.summary };
  }

  it("names the changed source of either project, and nothing of the other", () => {
    const { store, summary, own, other } = seedTwoProjects();
    const sources = () => store.getReportPresentation(summary.id).sources;
    expect(sources()).toEqual([]);
    store.updateSessionMetadata({ sessionId: other, verification: { status: "failed" } });
    expect(sources()).toEqual([{ sessionId: other, reason: "changed" }]);
    store.updateSessionMetadata({ sessionId: own, verification: { status: "failed" } });
    expect(sources()).toEqual([own, other].map((sessionId) => ({ sessionId, reason: "changed" })));
  });

  it("names the source of a project that is paused by its id and the reason only, and again as it is once followed", () => {
    const { store, summary, projects, other } = seedTwoProjects();
    store.updateProject(projects[1]!.id, { status: "paused" });
    expect(store.getReportPresentation(summary.id).sources).toEqual([{ sessionId: other, reason: "untracked" }]);
    const { content } = exportMarkdown(store, summary.id, 0);
    expect(content).toContain(`- ${other} — project not recording`);
    expect(content).not.toContain("Fictional other");
    store.updateProject(projects[1]!.id, { status: "tracked" });
    expect(store.getReportPresentation(summary.id).sources).toEqual([]);
  });

  it("is refused for one project when a source it cites is of another", () => {
    const { store, projects, summary } = seedTwoProjects();
    const db = (store as unknown as { db: DatabaseSync }).db;
    db.prepare("UPDATE report_summaries SET project_id = ? WHERE id = ?").run(projects[0]!.id, summary.id);
    for (const read of [
      () => store.getReportPresentation(summary.id),
      () => exportMarkdown(store, summary.id, 0),
      () =>
        store.updateReportPresentation({
          summaryId: summary.id,
          expectedRevision: 0,
          state: emptyReportPresentation(),
        }),
    ]) {
      expect(read).toThrowError(expect.objectContaining({ code: "not_found" }));
    }
  });
});
