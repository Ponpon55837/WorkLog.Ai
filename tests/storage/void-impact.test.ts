import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionVoidImpactResult } from "../../packages/core/src/index.js";
import {
  ReportPresentationError,
  ReportPresentationService,
} from "../../packages/storage/src/report-presentation-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { observeReads } from "../helpers/observe-reads.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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

function impact(sessionId = x): Impact {
  const result = store.getSessionVoidImpact(sessionId);
  if (result.outcome !== "session_void_impact") throw new Error(`Unexpected ${result.outcome}`);
  return result;
}

function rule(title: string, sessionId?: string): string {
  const saved = store.recordKnowledge(
    {
      projectRoot,
      idempotencyKey: `rule-${title}`,
      kind: "gotcha",
      title,
      body: "Synthetic rule.",
      sessionId,
    },
    "agent",
  );
  if (saved.outcome !== "knowledge_recorded") throw new Error("Missing Knowledge");
  return saved.knowledge.id;
}

const reportIds = (result: Impact) => result.reports.items.map((item) => item.id).sort();
const totalChanges = () => store.databaseHandle.prepare("SELECT total_changes() AS n").get()!.n as number;

beforeEach(() => {
  root = makeTemporaryDirectory("void-impact-fictional-");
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

    expect(impact().reports).toEqual({ items: [], count: 0 });
  });

  it("reads the stored list as JSON: an escaped ID counts, a list that is not JSON or holds numbers is counted apart", () => {
    const escaped = report("Escaped", [x]);
    setSources(escaped, `["\\u${x.charCodeAt(0).toString(16).padStart(4, "0")}${x.slice(1)}"]`);
    const broken = report("Broken", [x], { days: 1 });
    setSources(broken, `["${x}"`);
    const numbers = report("Numbers", [x], { days: 2 });
    setSources(numbers, `[1,"${x}"]`);

    expect(reportIds(impact())).toEqual([escaped]);
    expect(impact()).toMatchObject({ unreadable: { pages: 0, reports: 2 } });
    for (const id of [broken, numbers]) setSources(id, "[]");
    expect(impact()).not.toHaveProperty("unreadable");
  });

  it("lists the citing reports the presentation shows, each under the title it shows", () => {
    const other = addProject("meadow");
    const foreign = finalize("foreign", other.root);
    const block = (ids: unknown) => ({ title: "T", detail: "D", sourceSessionIds: ids });
    const sources: unknown[] = [
      [x],
      [x, y],
      [x, "no-such-session"],
      [x, foreign],
      [x, 1],
      { 0: x },
      [x, ...Array.from({ length: 10_000 }, (_, index) => `gone-${index}`)],
      [x, ...Array.from({ length: 9_999 }, (_, index) => `gone-${index}`)],
    ];
    const sections = [
      [],
      [block([x])],
      [block([x, y])],
      [block("x")],
      [{ title: "T", sourceSessionIds: [x] }],
      {},
      null,
      "not json",
    ];
    const ids: string[] = [];
    for (const [place, list] of sources.entries())
      for (const [index, section] of sections.entries()) {
        const all = index % 3 === 2;
        const id = report(`Range ${place}${index}`, [x], { days: ids.length + 1, all });
        setSources(id, JSON.stringify(list));
        store.databaseHandle
          .prepare(
            `UPDATE report_summaries SET ${index % 2 ? "risks_json" : "next_steps_json"} = ?, title = ? WHERE id = ?`,
          )
          .run(section === "not json" ? "[" : JSON.stringify(section), `password=fictional${place}${index}`, id);
        ids.push(id);
      }
    const list = store.listReportSummaries({ limit: 100 });
    const listed = "summaries" in list ? list.summaries : [];
    expect(listed).toHaveLength(ids.length);
    const presentations = new ReportPresentationService(store.databaseHandle, (id) =>
      listed.find((summary) => summary.id === id),
    );
    const shown = new Map(
      ids.flatMap((id) => {
        try {
          return [[id, presentations.base(id).summary.title] as const];
        } catch (error) {
          expect(error).toBeInstanceOf(ReportPresentationError);
          return [];
        }
      }),
    );
    expect(shown.size).toBeGreaterThan(10);
    expect(ids.length - shown.size).toBeGreaterThan(10);

    const unread = new Set(
      listed.filter((summary) => summary.unreadable?.includes("sourceSessionIds")).map(({ id }) => id),
    );
    expect(unread.size).toBe(2 * sections.length);
    const { reports, unreadable } = impact();
    expect(unreadable).toEqual({ pages: 0, reports: unread.size });
    expect(reports.count).toBe(shown.size - unread.size);
    expect(new Map(reports.items.map((item) => [item.id, item.title]))).toEqual(
      new Map([...shown].filter(([id]) => !unread.has(id))),
    );
  });

  it("counts every citing report, whatever the sources of the others add up to", () => {
    report("One", [x, y]);
    report("Two", [x, y], { days: 1 });
    // Far more sources than one read used to check: 45,000 names in a report that does not cite the Session.
    const wide = report("Wide", [y], { days: 2 });
    setSources(wide, JSON.stringify(Array.from({ length: 45_000 }, (_, index) => `${y}-${index}`)));
    const last = report("Three", [x], { days: 3 });

    const result = impact();
    expect(result.reports.count).toBe(3);
    expect(reportIds(result)).toContain(last);
  });

  it("lists at most 50 of each and counts them all", () => {
    for (let index = 0; index < 51; index += 1) report(`Range ${index}`, [x], { days: index + 1 });

    const result = impact();
    expect(result.reports.items).toHaveLength(50);
    expect(result.reports.count).toBe(51);
    expect(result.reports.items.map((item) => item.title)).not.toContain("Range 0");
  });

  it("names the active Knowledge that came from the Session, as the question before a permanent deletion does", () => {
    const [first, second, gone] = [rule("First", x), rule("Second", x), rule("Gone", x)];
    rule("Of y", y);
    rule("Written by a person");
    store.updateKnowledge({ projectRoot, knowledgeId: gone, status: "archived" }, "agent");
    const { knowledge } = impact();
    expect(knowledge.total).toBe(2);
    expect(new Set(knowledge.items.map(({ id }) => id))).toEqual(new Set([first, second]));

    store.setSessionVoid({ sessionId: x, voided: true, reason: "Wrong." });
    const marked = store.searchKnowledge({ projectId, status: "active", pageSize: 50 });
    const voided = marked.outcome === "knowledge" ? marked.items.filter((item) => item.sourceState === "voided") : [];
    expect(new Set(voided.map(({ id }) => id))).toEqual(new Set([first, second]));
    expect(store.getSessionDeletionImpact(x)).toEqual({ outcome: "session_deletion_impact", sessionId: x, knowledge });
    expect(store.getSessionDeletionImpact("missing")).toEqual({ outcome: "not_found", sessionId: "missing" });
  });

  it("lists at most 50 Knowledge and counts them all", () => {
    for (let index = 0; index < 51; index += 1) rule(`Rule ${index}`, x);
    const { knowledge } = impact();
    expect([knowledge.items.length, knowledge.total]).toEqual([50, 51]);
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
    expect(few).toHaveLength(2);
    for (let index = 1; index <= 30; index += 1) report(`Other ${index}`, [y], { days: index });

    expect(groupReads()).toEqual(few);
  });
});
