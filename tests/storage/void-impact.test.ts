import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionVoidImpactResult } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { observeReads } from "../helpers/observe-reads.js";

type Impact = Extract<SessionVoidImpactResult, { outcome: "session_void_impact" }>;

let root: string;
let store: WorkIntelligenceStore;
let projectId: string;
let projectRoot: string;
let x: string;
let y: string;

function addProject(name: string): { id: string; root: string } {
  const folder = join(root, name);
  mkdirSync(folder);
  const project = store.addProject(`Fictional ${name}`, folder);
  store.updateProject(project.id, { status: "tracked" });
  return { id: project.id, root: folder };
}

function finalize(key: string, inRoot = projectRoot): string {
  const saved = store.finalizeSession({
    projectRoot: inRoot,
    idempotencyKey: key,
    title: `Fictional ${key}`,
    summary: "Synthetic work.",
    completedAt: "2026-09-10T12:00:00.000Z",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (saved.outcome !== "finalized") throw new Error(`Could not finalize ${key}.`);
  return saved.session.id;
}

function day(offset: number): string {
  return new Date(Date.UTC(2026, 8, 1 + offset)).toISOString().slice(0, 10);
}

/** A report of the week of the Sessions, or with `days` of a custom range that long past them: its own group. */
function report(title: string, sources: string[], options: { days?: number; all?: boolean } = {}): string {
  const range =
    options.days === undefined
      ? { period: "week" as const, date: "2026-09-10" }
      : { period: "custom" as const, from: "2026-09-01", to: day(9 + options.days) };
  const requested = store.createReportSynthesisRequest({ ...range, ...(options.all ? {} : { projectId }) });
  if (requested.outcome !== "report_synthesis_request") throw new Error("Missing request");
  store.getReportSynthesisContext({ requestId: requested.request.id });
  const saved = store.saveReportSummary({
    requestId: requested.request.id,
    title,
    executiveSummary: "Synthetic summary.",
    themes: [{ title: "Theme", detail: "Detail.", sourceSessionIds: sources }],
    highlights: [],
    verification: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: sources,
    generatedByAgent: "fixture",
    promptVersion: "fixture-v1",
  });
  if (saved.outcome !== "report_summary_saved") throw new Error("Missing summary");
  return saved.summary.id;
}

function page(slug: string, sections: Array<{ heading: string; sources: string[] }>): void {
  const custom = slug === "architecture" ? {} : { title: `Page ${slug}`, question: `What about ${slug}?` };
  store.requestKnowledgePageUpdate({ projectRoot, slug, ...custom });
  const saved = store.saveKnowledgePage({
    projectRoot,
    slug,
    idempotencyKey: `page-${slug}`,
    sections: sections.map(({ heading, sources }) => ({ heading, content: "資料不足", sourceSessionIds: sources })),
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(`Could not save the page: ${saved.outcome}`);
}

function setSources(summaryId: string, json: string): void {
  store.databaseHandle
    .prepare("UPDATE report_summaries SET source_session_ids_json = ? WHERE id = ?")
    .run(json, summaryId);
}

function impact(sessionId = x, budget?: { reportRowBytes: number; reportSources: number }): Impact {
  const result = store.getSessionVoidImpact(sessionId, budget);
  if (result.outcome !== "session_void_impact") throw new Error(`Unexpected ${result.outcome}`);
  return result;
}

const reportIds = (result: Impact) => result.reports.items.map((item) => item.id).sort();
const totalChanges = () => store.databaseHandle.prepare("SELECT total_changes() AS n").get()!.n as number;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "void-impact-fictional-"));
  store = new WorkIntelligenceStore(":memory:");
  ({ id: projectId, root: projectRoot } = addProject("orchard"));
  x = finalize("x");
  y = finalize("y");
  buildProjections(store);
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the preview before a Session is voided", () => {
  it("lists each citing page once with the headings that cite, and no other page", () => {
    page("architecture", [
      { heading: "First", sources: [x] },
      { heading: "Other", sources: [y] },
      { heading: "Third", sources: [y, x] },
    ]);
    page("only-y", [{ heading: "Layout", sources: [y] }]);

    expect(impact().pages).toEqual({
      items: [
        {
          id: expect.any(String),
          slug: "architecture",
          title: "架構與慣例",
          sections: ["First", "Third"],
        },
      ],
      total: 1,
    });
  });

  it("lists the current reports of the project and of all projects, and no replaced or unrelated one", () => {
    const current = report("Cites x", [x, y]);
    report("Cites y only", [y], { days: 1 });
    const replaced = report("Old version", [x], { days: 2 });
    report("New version", [y], { days: 2 });
    const everything = report("All projects", [x], { all: true });
    const elsewhere = report("Filed elsewhere", [x], { days: 3 });
    const other = addProject("meadow");
    store.databaseHandle.prepare("UPDATE report_summaries SET project_id = ? WHERE id = ?").run(other.id, elsewhere);

    const result = impact();
    expect(reportIds(result)).toEqual([current, everything].sort());
    expect(reportIds(result)).not.toContain(replaced);
    expect(result.reports.count).toBe(2);
    expect(result.reports.completeness).toEqual({ state: "complete" });
    expect(result.reports.items.find((item) => item.id === everything)).not.toHaveProperty("projectId");
    expect(result.reports.items.find((item) => item.id === current)).toMatchObject({
      projectId,
      title: "Cites x",
      period: "week",
    });
  });

  it("does not name a report the presentation would not show", () => {
    const hidden = report("Hidden title", [x]);
    store.databaseHandle
      .prepare("UPDATE report_summaries SET themes_json = ? WHERE id = ?")
      .run(JSON.stringify([{ title: "T", detail: "D", sourceSessionIds: ["not-in-the-list"] }]), hidden);

    expect(impact().reports).toEqual({ items: [], count: 0, completeness: { state: "complete" } });
  });

  it("reads the stored list as JSON: an escaped ID counts, a list that is not JSON or holds numbers does not", () => {
    const escaped = report("Escaped", [x]);
    setSources(escaped, `["\\u${x.charCodeAt(0).toString(16).padStart(4, "0")}${x.slice(1)}"]`);
    const broken = report("Broken", [x], { days: 1 });
    setSources(broken, `["${x}"`);
    const numbers = report("Numbers", [x], { days: 2 });
    setSources(numbers, `[1,"${x}"]`);

    expect(reportIds(impact())).toEqual([escaped]);
  });

  it("answers a lower bound when the rows read pass the byte budget", () => {
    report("One", [x]);
    report("Two", [x], { days: 1 });
    const bytes = store.databaseHandle
      .prepare(
        `SELECT octet_length(title) + octet_length(executive_summary) + octet_length(themes_json)
           + octet_length(highlights_json) + octet_length(verification_json) + octet_length(comparison_json)
           + octet_length(risks_json) + octet_length(decisions_json) + octet_length(next_steps_json)
           + octet_length(source_session_ids_json) AS n FROM report_summaries ORDER BY rowid LIMIT 1`,
      )
      .get()!.n as number;

    const result = impact(x, { reportRowBytes: bytes, reportSources: 40_000 });
    expect(result.reports.count).toBe(1);
    expect(result.reports.completeness).toMatchObject({ state: "partial", reason: "work_budget" });
  });

  it("answers a lower bound when the checked reports pass the source budget", () => {
    report("One", [x, y]);
    report("Two", [x, y], { days: 1 });

    expect(impact(x, { reportRowBytes: 1_000_000, reportSources: 4 }).reports).toMatchObject({
      count: 2,
      completeness: { state: "complete" },
    });
    const result = impact(x, { reportRowBytes: 1_000_000, reportSources: 3 });
    expect(result.reports.count).toBe(1);
    expect(result.reports.completeness).toEqual({
      state: "partial",
      reason: "work_budget",
      unresumable: { window: "voidImpact.reports", examined: 2, limit: 3 },
    });
  });

  it("lists at most 50 of each and counts them all", () => {
    for (let index = 0; index < 51; index += 1) report(`Range ${index}`, [x], { days: index + 1 });

    const result = impact();
    expect(result.reports.items).toHaveLength(50);
    expect(result.reports.count).toBe(51);
    expect(result.reports.items.map((item) => item.title)).not.toContain("Range 0");
  });

  it("writes nothing, and a citation added after it does not stop the void", () => {
    report("Before", [x]);
    const before = totalChanges();
    expect(impact().reports.count).toBe(1);
    expect(totalChanges()).toBe(before);

    report("After", [x], { days: 1 });
    expect(store.setSessionVoid({ sessionId: x, voided: true, reason: "Wrong." })).toMatchObject({
      outcome: "session_void_updated",
      duplicate: false,
    });
  });

  it("names exactly what the void then marks", () => {
    page("architecture", [{ heading: "Layout", sources: [x] }]);
    page("only-y", [{ heading: "Layout", sources: [y] }]);
    report("Cites x", [x]);
    report("Cites y", [y], { days: 1 });
    report("All projects", [x, y], { all: true });
    const preview = impact();

    store.setSessionVoid({ sessionId: x, voided: true, reason: "Wrong." });

    const listed = store.listReportSummaries({ currentOnly: true });
    if (listed.outcome !== "report_summaries") throw new Error("No reports");
    const marked = listed.summaries
      .filter((summary) =>
        store.getReportPresentation(summary.id).sources.some((s) => s.sessionId === x && s.reason === "voided"),
      )
      .map((summary) => summary.id)
      .sort();
    expect(marked).toEqual(reportIds(preview));
    const pages = store.listKnowledgePages({ projectId });
    if (pages.outcome !== "knowledge_pages") throw new Error("No pages");
    const hinted = pages.items.filter((item) =>
      item.reviewSections?.some((section) =>
        section.sources.some(
          (source) => source.sourceSessionId === x && source.reasons.includes("source_voided_after_save"),
        ),
      ),
    );
    expect(hinted.map((item) => item.id)).toEqual(preview.pages.items.map((item) => item.id));
  });

  it("gives the answer of the void itself where the void would refuse or change nothing", () => {
    expect(store.getSessionVoidImpact("missing")).toEqual({ outcome: "not_found", sessionId: "missing" });

    store.updateProject(projectId, { status: "paused" });
    expect(store.getSessionVoidImpact(x)).toEqual(
      store.setSessionVoid({ sessionId: x, voided: true, reason: "Wrong." }),
    );

    store.updateProject(projectId, { status: "tracked" });
    store.setSessionVoid({ sessionId: x, voided: true, reason: "Wrong." });
    expect(store.getSessionVoidImpact(x)).toMatchObject({ outcome: "session_void_updated", duplicate: true });
  });
});

describe("the cost of finding the current version", () => {
  const groupReads = () =>
    observeReads(store.databaseHandle, () => impact())
      .reads.filter((read) => /WHERE [sx]\.project_id IS \?/.test(read.sql))
      .map(({ plan, rows, vmSteps }) => ({ plan, rows, vmSteps }));

  it("does not grow with the reports that do not cite the Session", () => {
    report("Cites x", [x]);
    const few = groupReads();
    expect(few).toHaveLength(4);
    for (let index = 1; index <= 30; index += 1) report(`Other ${index}`, [y], { days: index });

    expect(groupReads()).toEqual(few);
  });
});
