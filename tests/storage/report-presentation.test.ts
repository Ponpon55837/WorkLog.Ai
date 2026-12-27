import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { emptyReportPresentation, projectReportSummary, reportMarkdownText } from "../../packages/core/src/index.js";
import { projectDataExportSchema } from "../../packages/schema/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { reportPresentationMarkdown } from "../../packages/storage/src/report-presentation-export.js";
import { ReportPresentationError } from "../../packages/storage/src/report-presentation-service.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { seedReportPresentation } from "../helpers/report-presentation-fixture.js";

const resources: Array<{ root: string; store: WorkIntelligenceStore }> = [];
function fixture(global = false) {
  const root = mkdtempSync(join(tmpdir(), "wi-presentation-"));
  const store = new WorkIntelligenceStore(join(root, "fixture.sqlite"));
  resources.push({ root, store });
  return { root, store, ...seedReportPresentation(store, root, global) };
}
afterEach(() => {
  const current = resources.splice(0);
  // Close every database before deleting a parent directory on Windows.
  for (const { store } of current) store.close();
  for (const { root } of current) rmSync(root, { recursive: true, force: true });
});
describe("report presentation revisions", () => {
  it("keeps original content and citations, pins in order, hides and restores, and rejects stale writers", () => {
    const { store, summary } = fixture();
    expect(store.getReportPresentation(summary.id)).toMatchObject({ revision: 0, state: emptyReportPresentation() });
    const state = {
      pinned: ["risks" as const],
      hidden: ["themes" as const],
      overrides: [{ section: "highlights" as const, ordinal: 0, title: "User title", detail: "User claim" }],
    };
    const first = store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 0, state });
    expect(first.revision).toBe(1);
    expect(() =>
      store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 0, state: emptyReportPresentation() }),
    ).toThrowError(ReportPresentationError);
    expect(store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 1, state }).revision).toBe(1);
    const projection = projectReportSummary(summary, first.state);
    expect(projection.map((s) => s.key)).toEqual(["risks", "highlights", "verification"]);
    expect(projection[1]!.blocks[0]).toMatchObject({
      title: "User title",
      edited: true,
      sourceSessionIds: summary.sourceSessionIds,
    });
    expect(summary.highlights[0]!.title).toBe("Fictional outcome");
    expect(
      store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 1, state: emptyReportPresentation() }),
    ).toMatchObject({ revision: 2, history: { items: [{ revision: 2 }, { revision: 1 }] } });
  });
  it("validates block identity, duplicate keys, arbitrary fields, limits and redacts credentials", () => {
    const { store, summary } = fixture();
    for (const state of [
      { pinned: ["decisions"], hidden: [], overrides: [] },
      { pinned: ["risks", "risks"], hidden: [], overrides: [] },
      { pinned: [], hidden: [], overrides: [{ section: "risks", ordinal: 1, title: "Invalid", detail: "Invalid" }] },
      {
        pinned: [],
        hidden: [],
        overrides: [
          { section: "risks", ordinal: 0, title: "Invalid", detail: "Invalid", sourceSessionIds: ["foreign"] },
        ],
      },
    ]) {
      expect(() =>
        store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 0, state: state as never }),
      ).toThrowError(ReportPresentationError);
    }
    const result = store.updateReportPresentation({
      summaryId: summary.id,
      expectedRevision: 0,
      state: {
        pinned: [],
        hidden: [],
        overrides: [{ section: "risks", ordinal: 0, title: "Manual", detail: `fixture sk-${"X".repeat(24)}` }],
      },
    });
    expect(JSON.stringify(result)).not.toContain("X".repeat(24));
  });
  it("refuses a paused project's report for reads and writes, and lists its voided source", () => {
    const { store, summary, sourceId, project } = fixture();
    store.updateProject(project.id, { status: "paused" });
    expect(() => store.getReportPresentation(summary.id)).toThrowError(ReportPresentationError);
    expect(() =>
      store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 0, state: emptyReportPresentation() }),
    ).toThrowError(ReportPresentationError);
    store.updateProject(project.id, { status: "tracked" });
    store.setSessionVoid({ sessionId: sourceId, voided: true, reason: "Fictional invalidation" });
    expect(store.getReportPresentation(summary.id).sources).toEqual([{ sessionId: sourceId, reason: "voided" }]);
  });
  it("lists the source of a global report whose project is paused", () => {
    const { store, summary, sourceId, project } = fixture(true);
    store.updateProject(project.id, { status: "paused" });
    expect(store.getReportPresentation(summary.id).sources).toEqual([{ sessionId: sourceId, reason: "untracked" }]);
  });
  it("rejects foreign project sources and block references outside the base source list", () => {
    const { store, summary, root } = fixture();
    const foreignRoot = join(root, "foreign");
    mkdirSync(foreignRoot);
    const project = store.addProject("Foreign fictional project", foreignRoot);
    store.updateProject(project.id, { status: "tracked" });
    const source = store.finalizeSession({
      projectRoot: foreignRoot,
      idempotencyKey: "foreign-source",
      title: "Foreign source",
      summary: "Private foreign evidence",
      changedFiles: [],
    });
    if (source.outcome !== "finalized") throw new Error("Missing foreign source");
    const db = new DatabaseSync(store.databasePath);
    try {
      db.prepare("UPDATE report_summaries SET source_session_ids_json=? WHERE id=?").run(
        JSON.stringify([source.session.id]),
        summary.id,
      );
      expect(() => store.getReportPresentation(summary.id)).toThrowError(ReportPresentationError);
      db.prepare("UPDATE report_summaries SET source_session_ids_json=?,highlights_json=? WHERE id=?").run(
        JSON.stringify(summary.sourceSessionIds),
        JSON.stringify([{ ...summary.highlights[0], sourceSessionIds: [source.session.id] }]),
        summary.id,
      );
      expect(() => store.getReportPresentation(summary.id)).toThrowError(
        expect.objectContaining({ code: "report_unreadable" }),
      );
    } finally {
      db.close();
    }
  });
  it("round trips all revisions, accepts older bundles, and cascades permanent project deletion", () => {
    const { store, summary, project, root } = fixture();
    store.updateReportPresentation({
      summaryId: summary.id,
      expectedRevision: 0,
      state: { pinned: [], hidden: ["risks"], overrides: [] },
    });
    const bundle = store.exportProjectData({ type: "project", projectId: project.id });
    expect(bundle.tables.report_presentations).toHaveLength(1);
    const destination = new WorkIntelligenceStore(join(root, "destination.sqlite"));
    resources.push({ store: destination, root: mkdtempSync(join(tmpdir(), "wi-cleanup-")) });
    destination.importProjectData({ bundle });
    destination.updateProject(project.id, { status: "tracked" });
    expect(destination.getReportPresentation(summary.id)).toMatchObject({ revision: 1, state: { hidden: ["risks"] } });
    const legacy = structuredClone(bundle);
    delete (legacy.tables as Partial<typeof legacy.tables>).report_presentations;
    expect(projectDataExportSchema.safeParse(legacy).success).toBe(true);
    store.deleteProject(project.id, project.name);
    const db = new DatabaseSync(store.databasePath);
    try {
      expect(db.prepare("SELECT COUNT(*) AS n FROM report_presentations").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
  it("keeps new base versions independent and cascades only a deleted old version", () => {
    const { store, summary, project } = fixture();
    store.updateReportPresentation({
      summaryId: summary.id,
      expectedRevision: 0,
      state: { pinned: ["risks"], hidden: [], overrides: [] },
    });
    const requested = store.createReportSynthesisRequest({
      period: "week",
      date: "2026-09-10",
      projectId: project.id,
      idempotencyKey: "second-base",
    });
    if (requested.outcome !== "report_synthesis_request") throw new Error("Missing second base request");
    store.getReportSynthesisContext({ requestId: requested.request.id });
    const saved = store.saveReportSummary({
      ...summary,
      requestId: requested.request.id,
      title: "Second fictional version",
      promptVersion: "fixture-v2",
    });
    if (saved.outcome !== "report_summary_saved") throw new Error("Missing second base");
    expect(saved.summary.id).not.toBe(summary.id);
    expect(store.getReportPresentation(saved.summary.id)).toMatchObject({
      revision: 0,
      state: emptyReportPresentation(),
    });
    expect(store.getReportPresentation(summary.id)).toMatchObject({ revision: 1, state: { pinned: ["risks"] } });
    expect(store.deleteReportSummary(summary.id)).toMatchObject({ outcome: "report_summary_deleted" });
    expect(() => store.getReportPresentation(summary.id)).toThrowError(ReportPresentationError);
    expect(store.getReportPresentation(saved.summary.id).revision).toBe(0);
    const db = new DatabaseSync(store.databasePath);
    try {
      expect(db.prepare("SELECT COUNT(*) AS n FROM report_presentations WHERE summary_id=?").get(summary.id)).toEqual({
        n: 0,
      });
    } finally {
      db.close();
    }
  });
  it("exports the same projected revision, denies a stale one and names a voided source", () => {
    const { store, summary, sourceId, project } = fixture();
    store.updateReportPresentation({
      summaryId: summary.id,
      expectedRevision: 0,
      state: {
        pinned: ["risks"],
        hidden: ["themes"],
        overrides: [{ section: "highlights", ordinal: 0, title: "Manual outcome", detail: "Manual evidence" }],
      },
    });
    const exported = store.exportReportPresentation({ summaryId: summary.id, revision: 1, locale: "en-US" });
    expect(exported).toMatchObject({ revision: 1, summaryId: summary.id });
    expect(exported.content).toContain("Presentation revision: 1");
    expect(exported.content).toContain("Hidden sections (content omitted): Work themes");
    expect(exported.content).not.toContain("\n## Work themes\n");
    expect(exported.content.indexOf("## Risks and limits")).toBeLessThan(exported.content.indexOf("## Key outcomes"));
    expect(exported.content).toContain("Manual outcome (User edited)");
    expect(exported.content).toContain(sourceId);
    expect(() => store.exportReportPresentation({ summaryId: summary.id, revision: 0, locale: "en-US" })).toThrowError(
      ReportPresentationError,
    );
    store.updateProject(project.id, { status: "paused" });
    expect(() => store.exportReportPresentation({ summaryId: summary.id, revision: 1, locale: "zh-TW" })).toThrowError(
      ReportPresentationError,
    );
    store.updateProject(project.id, { status: "tracked" });
    store.setSessionVoid({ sessionId: sourceId, voided: true, reason: "Fictional invalidation" });
    const voided = store.exportReportPresentation({ summaryId: summary.id, revision: 1, locale: "en-US" });
    expect(voided.content).toContain(`- ${sourceId} — voided`);
    const chinese = store.exportReportPresentation({ summaryId: summary.id, revision: 1, locale: "zh-TW" });
    expect(chinese.content).toContain(`- ${sourceId} — 已作廢`);
    store.setSessionVoid({ sessionId: sourceId, voided: false });
    expect(store.getReportPresentation(summary.id)).toMatchObject({
      revision: 1,
      sources: [{ sessionId: sourceId, reason: "changed" }],
    });
  });
  it("escapes Markdown/HTML, keeps citations and never restores hidden content in either language", () => {
    const { store, summary, sourceId, project } = fixture();
    const original = structuredClone(summary);
    original.title = "<script>unsafe</script> [click](javascript:fixture)";
    original.risks = [
      { title: "Private hidden title", detail: "Private hidden content", sourceSessionIds: [sourceId] },
    ];
    const presentation = store.updateReportPresentation({
      summaryId: summary.id,
      expectedRevision: 0,
      state: { pinned: [], hidden: ["risks"], overrides: [] },
    });
    for (const locale of ["zh-TW", "en-US"] as const) {
      const content = reportPresentationMarkdown(original, presentation, locale);
      expect(content).not.toContain("<script>");
      expect(content).toContain("&lt;script&gt;");
      expect(content).not.toContain("[click](javascript:");
      expect(content).not.toContain("Private hidden");
      expect(content).toContain(sourceId);
    }
    expect(reportPresentationMarkdown({ ...original, timeZone: "Europe/Paris" }, presentation, "en-US")).toContain(
      `${original.range.from} — ${original.range.to} · Days of Europe/Paris`,
    );
    const unrecorded = { ...original };
    delete unrecorded.timeZone;
    expect(reportPresentationMarkdown(unrecorded, presentation, "zh-TW")).toContain(
      `${original.range.from} — ${original.range.to} · 時區未記錄`,
    );
    expect(reportMarkdownText("a | b\n# heading\n- item")).toContain("a \\| b\n\\# heading\n\\- item");
    store.updateProject(project.id, { name: "<script>Fictional project</script>" });
    const basic = store.exportReport({
      language: "zh-TW",
      period: "week",
      date: "2026-09-10",
      projectId: project.id,
      format: "markdown",
    });
    expect(basic.outcome).toBe("report_export");
    if (basic.outcome === "report_export")
      expect(basic.content).toContain("&lt;script&gt;Fictional project&lt;/script&gt;");
  });
  it("upgrades schema 28 without changing the immutable base", () => {
    const { store, summary } = fixture();
    const db = new DatabaseSync(store.databasePath);
    try {
      undoMigrationsAfter(db, 28);
      applySchemaMigrations(db, { timeHashes: null });
      expect(db.prepare("SELECT title FROM report_summaries WHERE id=?").get(summary.id)).toEqual({
        title: summary.title,
      });
      expect(db.prepare("SELECT COUNT(*) AS n FROM report_presentations").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});
