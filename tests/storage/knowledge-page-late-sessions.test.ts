import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  KnowledgePageContextResult,
  KnowledgePageRecord,
  KnowledgePageSection,
  ProjectDataExport,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SLUG = "architecture";
const ROUTES = "src/harbor/routes.ts";
const QUEUE = "src/harbor/queue.ts";
const DOCS = "docs/harbor.md";
const PADDING = " The verified rule for this fictional topic stays small and cites its sources.".repeat(6);
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function newStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

function day(dayOfMonth: number, hour = 10): string {
  return new Date(Date.UTC(2030, 10, dayOfMonth, hour)).toISOString();
}

function finalize(
  store: WorkIntelligenceStore,
  projectRoot: string,
  key: string,
  completedAt: string,
  changedFiles: string[] = [],
): string {
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: `${key} summary.`,
    workSummary: { outcomes: [`${key} outcome`], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles,
    completedAt,
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session for ${key}.`);
  return result.session.id;
}

function exportOf(store: WorkIntelligenceStore, projectId: string): ProjectDataExport {
  return JSON.parse(JSON.stringify(store.exportProjectData({ projectIds: [projectId] }))) as ProjectDataExport;
}

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 10, 20));
  const root = makeTemporaryDirectory("wi-late-sessions-");
  tempDirs.push(root);
  mkdirSync(join(root, "harbor"));
  const projectRoot = canonicalizeProjectRoot(join(root, "harbor"));

  const source = newStore();
  const project = source.addProject("Harbor", projectRoot);
  source.updateProject(project.id, { status: "tracked" });
  finalize(source, projectRoot, "seed", day(1), ["README.md"]);
  const target = newStore();
  target.importProjectData({ bundle: exportOf(source, project.id) });
  target.updateProject(project.id, { status: "tracked" });

  const routing = finalize(target, projectRoot, "routing", day(10), [ROUTES]);
  const queueing = finalize(target, projectRoot, "queueing", day(10, 11), [QUEUE]);
  const docs = finalize(target, projectRoot, "docs", day(10, 12), [DOCS]);
  const latest = finalize(target, projectRoot, "latest", day(12), ["src/harbor/clock.ts"]);
  target.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });

  // The clock is frozen; a read starts a millisecond after the writes before it, since a source written in the read's
  // own millisecond still needs review (#697).
  const read = (extra: { reviewOnly?: boolean } = {}) => {
    vi.advanceTimersByTime(1);
    return target.getKnowledgePageContext({ projectRoot, slug: SLUG, ...extra });
  };
  const sections: KnowledgePageSection[] = [
    { heading: "Routing", content: `Routes live in one file.${PADDING}`, sourceSessionIds: [routing] },
    { heading: "Queueing", content: `Jobs queue FIFO.${PADDING}`, sourceSessionIds: [queueing] },
    { heading: "Docs", content: `Docs mirror the routes.${PADDING}`, sourceSessionIds: [docs] },
  ];
  const saveV1 = () => {
    const context = read();
    if (context.outcome !== "knowledge_page_context" || !("mode" in context)) throw new Error("Expected a full read.");
    const saved = target.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: "v1",
      sections,
      reviewToken: context.reviewToken,
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${saved.outcome}.`);
  };
  const page = (): KnowledgePageRecord => {
    const listed = target.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages" || !listed.items[0]) throw new Error("Expected the page.");
    return listed.items[0];
  };
  return { source, target, project, projectRoot, routing, latest, read, saveV1, page, sections };
}

function reviewOnly(result: KnowledgePageContextResult) {
  if (result.outcome !== "knowledge_page_context" || !("reviewOnly" in result) || "mode" in result) {
    throw new Error(`Expected a review-only read, received ${JSON.stringify(result).slice(0, 160)}`);
  }
  return result;
}

function reviewedRead(result: KnowledgePageContextResult) {
  if (result.outcome !== "knowledge_page_context" || !("reviewOnly" in result)) {
    throw new Error(`Expected a review read, received ${JSON.stringify(result).slice(0, 160)}`);
  }
  return result;
}

function plain(result: KnowledgePageContextResult) {
  if (result.outcome !== "knowledge_page_context" || "focused" in result || "reviewOnly" in result) {
    throw new Error(`Expected a plain read, received ${JSON.stringify(result).slice(0, 160)}`);
  }
  return result;
}

describe("Sessions that reach this machine after the page's review cursor", () => {
  it("starts fresh after the first save", () => {
    const { saveV1, page, read } = setup();
    saveV1();
    expect(page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
    expect(reviewOnly(read({ reviewOnly: true })).review).toBe("none");
  });

  it("offers a Session imported after the save, in its own section, marked late", () => {
    const { source, target, project, projectRoot, saveV1, page, read } = setup();
    saveV1();
    const late = finalize(source, projectRoot, "late-import", day(9), [ROUTES]);

    const imported = target.importProjectData({ bundle: exportOf(source, project.id) });
    expect(imported.additions.sessions).toBe(1);

    expect(page()).toMatchObject({ status: "has_new_data", newSessionCount: 1, lateSessionCount: 1 });
    const review = reviewOnly(read({ reviewOnly: true }));
    expect(review).toMatchObject({
      review: "sections",
      page: { status: "has_new_data", newSessionCount: 1 },
      completeness: { state: "complete" },
    });
    expect(review.sections.map((section) => [section.heading, section.lateSessionIds])).toEqual([["Routing", [late]]]);
    expect(review.sections[0]?.newSessionIds).toBeUndefined();
    expect(review.unmappedSessions).toEqual([]);
    expect(review.checkedThroughCandidate).toBeUndefined();
    expect(review.sessions).toEqual([expect.objectContaining({ id: late, completedAt: day(9), reasons: ["late"] })]);

    const full = plain(read());
    expect(full).toMatchObject({ mode: "review", page: { status: "has_new_data", newSessionCount: 1 } });
    expect(full.sessions).toEqual([expect.objectContaining({ id: late, completedAt: day(9), reasons: ["late"] })]);
  });

  it("stops offering the Session once it is marked checked with the review token", () => {
    const { source, target, project, projectRoot, saveV1, page, read } = setup();
    saveV1();
    finalize(source, projectRoot, "late-import", day(9), [ROUTES]);
    const bundle = exportOf(source, project.id);
    target.importProjectData({ bundle });

    const review = reviewOnly(read({ reviewOnly: true }));
    const checked = target.markKnowledgePageChecked({ projectRoot, slug: SLUG, reviewToken: review.reviewToken });
    expect(checked).toMatchObject({ outcome: "knowledge_page_checked", page: { status: "fresh", newSessionCount: 0 } });
    expect(page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
    expect(reviewOnly(read({ reviewOnly: true })).review).toBe("none");
    expect(plain(read()).sessions).toEqual([]);

    const again = target.importProjectData({ bundle });
    expect(again.additions.sessions).toBe(0);
    expect(page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
    expect(reviewOnly(read({ reviewOnly: true })).review).toBe("none");
  });

  it("does not mark a Session imported between the read and the save as reviewed", () => {
    const { source, target, project, projectRoot, routing, saveV1, page, read, sections } = setup();
    saveV1();
    const next = finalize(target, projectRoot, "next", day(13), [ROUTES]);
    const context = plain(read());
    expect(context.sessions.map((session) => session.id)).toEqual([next]);

    const late = finalize(source, projectRoot, "late-import", day(9), [ROUTES]);
    target.importProjectData({ bundle: exportOf(source, project.id) });

    const saved = target.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: "v2",
      reviewToken: context.reviewToken,
      sections: [{ ...sections[0]!, sourceSessionIds: [routing, next] }, sections[1]!, sections[2]!],
    });
    expect(saved).toMatchObject({ outcome: "knowledge_page_saved" });

    expect(page()).toMatchObject({ status: "has_new_data", newSessionCount: 1, lateSessionCount: 1 });
    const review = reviewOnly(read({ reviewOnly: true }));
    expect(review.review).toBe("sections");
    expect(review.sections[0]?.lateSessionIds).toEqual([late]);
    expect(review.sessions.map((session) => session.id)).toEqual([late]);
  });

  it("does not let a stale token or a section update with a candidate hide a later import", () => {
    const { source, target, project, projectRoot, routing, saveV1, page, read } = setup();
    saveV1();
    const next = finalize(target, projectRoot, "next", day(13), [ROUTES]);
    const review = reviewOnly(read({ reviewOnly: true }));
    expect(review.checkedThroughCandidate).toBe(next);

    const late = finalize(source, projectRoot, "late-import", day(9), [ROUTES]);
    target.importProjectData({ bundle: exportOf(source, project.id) });

    const saved = target.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: "section-update",
      reviewToken: review.reviewToken,
      upsertSections: [{ heading: "Routing", content: "Routes live in two files.", sourceSessionIds: [routing, next] }],
      checkedThroughSessionId: next,
    });
    expect(saved).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(page()).toMatchObject({ status: "has_new_data", newSessionCount: 1 });
    expect(reviewOnly(read({ reviewOnly: true })).sections[0]?.lateSessionIds).toEqual([late]);
  });

  it("offers a Session recorded locally with a completion time before the cursor", () => {
    const { target, projectRoot, saveV1, page, read } = setup();
    saveV1();
    const backfill = finalize(target, projectRoot, "backfill", day(8), [ROUTES]);

    expect(page()).toMatchObject({ status: "has_new_data", newSessionCount: 1, lateSessionCount: 1 });
    const review = reviewOnly(read({ reviewOnly: true }));
    expect(review.sections.map((section) => [section.heading, section.lateSessionIds])).toEqual([
      ["Routing", [backfill]],
    ]);
    expect(review.sessions).toEqual([
      expect.objectContaining({ id: backfill, completedAt: day(8), reasons: ["late"] }),
    ]);
  });

  it("offers a Session whose completion time equals the cursor but sorts before it", () => {
    const { source, target, project, projectRoot, latest, saveV1, page, read } = setup();
    saveV1();
    const drawn = finalize(source, projectRoot, "tie", day(12), [ROUTES]);
    const tied = "00000000-0000-4000-8000-000000000000";
    expect(tied < latest).toBe(true);
    const bundle = JSON.parse(
      JSON.stringify(exportOf(source, project.id)).replaceAll(drawn, tied),
    ) as ProjectDataExport;
    target.importProjectData({ bundle });

    expect(page()).toMatchObject({ status: "has_new_data", newSessionCount: 1 });
    const review = reviewOnly(read({ reviewOnly: true }));
    expect(review.sections.map((section) => [section.heading, section.lateSessionIds])).toEqual([["Routing", [tied]]]);
    expect(plain(read()).sessions.map((session) => session.id)).toEqual([tied]);
  });

  it("keeps a new Session later than the cursor as new while late ones are listed", () => {
    const { source, target, project, projectRoot, saveV1, page, read } = setup();
    saveV1();
    const late = finalize(source, projectRoot, "late-import", day(9), [ROUTES]);
    target.importProjectData({ bundle: exportOf(source, project.id) });
    const control = finalize(target, projectRoot, "control", day(14), [ROUTES]);

    expect(page()).toMatchObject({ status: "has_new_data", newSessionCount: 2, lateSessionCount: 1 });
    const review = reviewOnly(read({ reviewOnly: true }));
    expect(review.sections.map((section) => section.heading)).toEqual(["Routing"]);
    expect(review.sections[0]).toMatchObject({ lateSessionIds: [late], newSessionIds: [control] });
    expect(review.checkedThroughCandidate).toBe(control);
    expect(review.sessions.map((session) => [session.id, session.reasons])).toEqual([
      [late, ["late"]],
      [control, ["new"]],
    ]);

    target.markKnowledgePageChecked({
      projectRoot,
      slug: SLUG,
      throughSessionId: control,
      reviewToken: review.reviewToken,
    });
    expect(page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
  });

  it("offers no late Session for a control import of unrelated, other-project and voided Sessions", () => {
    const { source, target, project, projectRoot, saveV1, page, read } = setup();
    saveV1();
    for (let index = 0; index < 80; index += 1) {
      finalize(source, projectRoot, `unrelated-${index}`, day(2 + (index % 5)), [`src/other/file-${index}.ts`]);
    }
    const voided = finalize(source, projectRoot, "voided-routes", day(7), [ROUTES]);
    source.setSessionVoid({ sessionId: voided, voided: true, reason: "synthetic void" });
    const otherRoot = canonicalizeProjectRoot(join(projectRoot, "..", "other"));
    mkdirSync(otherRoot);
    const other = source.addProject("Other", otherRoot);
    source.updateProject(other.id, { status: "tracked" });
    finalize(source, otherRoot, "other-routes", day(6), [ROUTES]);

    const imported = target.importProjectData({ bundle: exportOf(source, project.id) });
    expect(imported.additions.sessions).toBe(81);
    target.importProjectData({ bundle: exportOf(source, other.id) });

    expect(page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
    expect(reviewOnly(read({ reviewOnly: true })).review).toBe("none");
    expect(plain(read())).toMatchObject({ mode: "review", sessions: [], completeness: { state: "complete" } });
  });

  it("pages through a large import of related Sessions without losing or repeating any", () => {
    const { source, target, project, projectRoot, saveV1, page, read } = setup();
    saveV1();
    const lateIds: string[] = [];
    for (let index = 0; index < 65; index += 1) {
      lateIds.push(finalize(source, projectRoot, `late-${index}`, day(2 + (index % 7)), [ROUTES]));
    }
    target.importProjectData({ bundle: exportOf(source, project.id) });
    expect(page()).toMatchObject({ status: "has_new_data", newSessionCount: 65 });

    const seen: string[] = [];
    let rounds = 0;
    for (; rounds < 10 && page().newSessionCount > 0; rounds += 1) {
      const review = reviewedRead(read({ reviewOnly: true }));
      expect(review.sessions.length).toBeLessThanOrEqual(60);
      seen.push(...review.sessions.map((session) => session.id));
      if (review.completeness.state === "partial")
        expect(page().newSessionCount).toBeGreaterThan(review.sessions.length);
      target.markKnowledgePageChecked({ projectRoot, slug: SLUG, reviewToken: review.reviewToken });
    }
    expect(rounds).toBeGreaterThanOrEqual(2);
    expect(page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
    expect(new Set(seen)).toEqual(new Set(lateIds));
    expect(seen.length).toBe(lateIds.length);
  });

  it("does not offer a late Session after a full save from a read that listed it", () => {
    const { source, target, project, projectRoot, routing, saveV1, page, read, sections } = setup();
    saveV1();
    const late = finalize(source, projectRoot, "late-import", day(9), [ROUTES]);
    target.importProjectData({ bundle: exportOf(source, project.id) });
    const context = plain(read());
    expect(context.sessions.map((session) => session.id)).toEqual([late]);

    const saved = target.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: "v2",
      reviewToken: context.reviewToken,
      sections: [{ ...sections[0]!, sourceSessionIds: [routing, late] }, sections[1]!, sections[2]!],
    });
    expect(saved).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
    expect(reviewOnly(read({ reviewOnly: true })).review).toBe("none");
  });
  it("never exports the local receipt order or reviewed revision", () => {
    const { source, projectRoot, project } = setup();
    finalize(source, projectRoot, "exported", day(9), [ROUTES]);
    const text = JSON.stringify(exportOf(source, project.id));
    expect(text).not.toContain("receipt_revision");
    expect(text).not.toContain("reviewed_through_revision");
  });

  it("treats a page that arrives with the file as having seen the Sessions that arrive with it", () => {
    const { target, project, projectRoot, saveV1 } = setup();
    saveV1();
    const fresh = newStore();
    fresh.importProjectData({ bundle: exportOf(target, project.id) });
    fresh.updateProject(project.id, { status: "tracked" });
    const listed = fresh.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
    expect(listed.items[0]).toMatchObject({ status: "fresh", newSessionCount: 0 });
    expect(reviewOnly(fresh.getKnowledgePageContext({ projectRoot, slug: SLUG, reviewOnly: true })).review).toBe(
      "none",
    );
  });

  it("keeps a maintained Session new while a late Session is still unreviewed", () => {
    const { target, projectRoot, saveV1, page } = setup();
    saveV1();
    const backfill = finalize(target, projectRoot, "backfill", day(8), [ROUTES]);
    const result = target.finalizeSession({
      projectRoot,
      idempotencyKey: "maintainer",
      title: "Session maintainer",
      summary: "maintainer summary.",
      maintainedKnowledgePages: [SLUG],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    expect(page()).toMatchObject({ status: "has_new_data", newSessionCount: 2, lateSessionCount: 1 });
    expect(backfill).toBeTruthy();
  });

  it("refuses a review token from another page", () => {
    const { target, projectRoot, saveV1, read } = setup();
    saveV1();
    const token = reviewOnly(read({ reviewOnly: true })).reviewToken;
    target.requestKnowledgePageUpdate({ projectRoot, slug: "pitfalls" });
    expect(target.markKnowledgePageChecked({ projectRoot, slug: "pitfalls", reviewToken: token })).toMatchObject({
      outcome: "invalid_review_token",
    });
  });
});
