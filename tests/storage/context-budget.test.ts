import { mkdirSync, rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];
const filler = "The fictional heron gate keeps its verified calibration window and its source notes. ";

/** A project root of at least `length` characters, so the budget is checked where the path is long (Windows, macOS). */
function longRoot(length: number): string {
  const base = makeTemporaryDirectory("work-intelligence-context-budget-");
  tempDirs.push(base);
  const root = join(base, "r".repeat(Math.max(1, length - base.length - 1)));
  mkdirSync(root);
  return root;
}

function setup(rootLength = 0) {
  const root = rootLength > 0 ? longRoot(rootLength) : makeTemporaryDirectory("work-intelligence-context-budget-");
  if (rootLength === 0) tempDirs.push(root);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Heron Gate", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 0, 1));
  const sessionIds: string[] = [];
  for (let index = 0; index < 14; index += 1) {
    vi.setSystemTime(Date.now() + 60_000);
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `heron-${index}`,
      title: `Heron gate step ${index}`,
      summary: filler.repeat(6),
      workSummary: {
        outcomes: [`Heron gate outcome ${index}.`],
        scope: [],
        decisions: [filler.repeat(2)],
        verification: [],
        nextSteps: [filler.repeat(2), `Second heron follow-up ${index}.`, `Third heron follow-up ${index}.`],
      },
      changedFiles: [`src/heron-${index}.ts`],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized fixture Session.");
    sessionIds.push(result.session.id);
  }
  for (let index = 0; index < 12; index += 1) {
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `heron-knowledge-${index}`,
        kind: "pattern",
        title: `Heron gate pattern ${index}`,
        body: filler.repeat(6),
      },
      "agent",
    );
  }
  for (const slug of ["architecture", "pitfalls", "in-progress"]) {
    store.requestKnowledgePageUpdate({ projectRoot: root, slug });
    store.saveKnowledgePage({
      projectRoot: root,
      slug,
      idempotencyKey: `heron-page-${slug}`,
      sections: [{ heading: `Heron ${slug}`, content: filler.repeat(20), sourceSessionIds: sessionIds.slice(0, 6) }],
    });
  }
  return { store, root, project, sessionIds };
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("context budget", () => {
  it("keeps the newest Sessions ahead of page content when a context without a focus is trimmed", () => {
    const { store, root, sessionIds } = setup();
    const context = store.getContext(root);
    if (context.outcome !== "context") throw new Error("Expected context.");

    expect(JSON.stringify(context).length).toBeLessThanOrEqual(15_800);
    expect(context.recentSessions.map((session) => session.id)).toEqual(sessionIds.slice(-3).reverse());
    const omittedSessions = context.omitted?.find((omission) => omission.section === "recentSessions");
    expect(omittedSessions).toMatchObject({ count: 9, moreIds: 6, readWith: "work_get_session" });
    expect(omittedSessions?.ids).toHaveLength(3);
  });

  it("drops the newest Sessions last when a focus already names relevant ones", () => {
    const { store, root } = setup();
    const context = store.getContext(root, { task: "heron gate calibration window" });
    if (context.outcome !== "context") throw new Error("Expected context.");

    expect(JSON.stringify(context).length).toBeLessThanOrEqual(9_800);
    expect(context.relevant?.sessions.length).toBeGreaterThan(0);
    expect(context.recentSessions).toEqual([]);
  });

  it.each([200, 240])("holds both budgets with a %i-character project root and a conventions block", (rootLength) => {
    const { store, root } = setup(rootLength);
    expect(root.length).toBeGreaterThanOrEqual(rootLength);
    const convention = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "heron-convention",
        kind: "decision",
        title: "Heron gate calibration windows are kept per gate",
        body: filler,
      },
      "agent",
    );
    if (convention.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
    const set = store.setKnowledgeConvention({
      projectRoot: root,
      knowledgeId: convention.knowledge.id,
      confirmed: true,
    });
    expect(set.outcome).toBe("knowledge_updated");

    const plain = store.getContext(root);
    const focused = store.getContext(root, { task: "heron gate calibration window" });
    if (plain.outcome !== "context" || focused.outcome !== "context") throw new Error("Expected context.");
    expect(plain.conventions?.items).toHaveLength(1);
    expect(focused.conventions?.items).toHaveLength(1);
    // The served JSON, every field counted (the root, a complete completeness); the conventions block is the one part
    // allowed past the budget, by its own serialized length.
    const block = (context: typeof plain) => `,"conventions":${JSON.stringify(context.conventions)}`.length;
    expect(JSON.stringify(plain).length).toBeLessThanOrEqual(15_800 + block(plain));
    expect(JSON.stringify(focused).length).toBeLessThanOrEqual(9_800 + block(focused));
    expect(focused.relevant?.sessions.length).toBeGreaterThan(0);
  });

  it("names a Session once among its relevant decisions and keeps outstanding items to pointers", () => {
    const { store, root } = setup();
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "osprey-decisions",
      title: "Osprey latch decisions",
      summary: "Chose the osprey latch layout.",
      workSummary: {
        outcomes: ["Chose the osprey latch layout."],
        scope: [],
        decisions: [
          "Keep the osprey latch manual.",
          "Store osprey latch notes beside the gate.",
          "Retire the old osprey hook.",
        ],
        verification: [],
        nextSteps: ["Confirm the osprey latch on the second gate."],
      },
      changedFiles: ["src/osprey-latch.ts"],
      verification: { status: "passed" },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected the osprey fixture Session.");
    const context = store.getContext(root, { task: "osprey latch" });
    if (context.outcome !== "context" || !context.relevant) throw new Error("Expected a focused context.");
    const own = context.relevant.decisions.filter((decision) => decision.sessionId === finalized.session.id);
    expect(own.map((decision) => decision.text)).toEqual([
      "Keep the osprey latch manual.",
      "Store osprey latch notes beside the gate.",
      "Retire the old osprey hook.",
    ]);
    expect(own[0]).toMatchObject({
      sessionTitle: "Osprey latch decisions",
      completedAt: finalized.session.completedAt,
    });
    expect(own.slice(1).every((decision) => !("sessionTitle" in decision) && !("completedAt" in decision))).toBe(true);
    const item = context.relevant.outstandingItems?.items.find(
      (entry) => entry.sourceSessionId === finalized.session.id,
    );
    expect(item).toEqual({
      id: expect.any(String),
      sourceSessionId: finalized.session.id,
      text: "Confirm the osprey latch on the second gate.",
    });
  });

  it("keeps omission pointers to ids, counts, and flags without page review detail", () => {
    const { store, root, sessionIds } = setup();
    vi.setSystemTime(Date.now() + 60_000);
    const corrected = store.updateSessionSummary({
      sessionId: sessionIds[0]!,
      idempotencyKey: "heron-source-correction",
      summary: "The corrected heron gate source needs a page review.",
    });
    expect(corrected.outcome).toBe("summary_updated");

    const context = store.getContext(root, { task: "unrelated lantern topic" });
    if (context.outcome !== "context") throw new Error("Expected context.");
    const serialized = JSON.stringify(context.omitted);
    expect(serialized).not.toContain("reviewSections");
    expect(serialized).not.toContain("sourceSessionIds");
    const pages = context.omitted?.find((omission) => omission.section === "knowledgePages");
    expect(pages).toEqual({
      section: "knowledgePages",
      count: 3,
      readWith: "work_get_knowledge_page_context",
      reasons: ["本次不相關"],
      entries: expect.arrayContaining([
        { id: "architecture", needsReview: true },
        { id: "pitfalls", needsReview: true },
        { id: "in-progress", needsReview: true },
      ]),
    });
    for (const omission of context.omitted ?? []) expect((omission.ids ?? []).length).toBeLessThanOrEqual(3);
  });

  it("names the project once in a scoped context and on every item of an unscoped one", () => {
    const { store, root, project } = setup();
    const scoped = store.getContext(root, { task: "heron gate calibration window" });
    if (scoped.outcome !== "context") throw new Error("Expected context.");
    expect(scoped.project?.id).toBe(project.id);
    expect(scoped.projects).toEqual([]);
    const scopedItems = [
      ...(scoped.relevant?.sessions ?? []),
      ...(scoped.relevant?.knowledge ?? []),
      ...(scoped.relevant?.knowledgePages ?? []),
    ];
    expect(scopedItems.length).toBeGreaterThan(0);
    for (const item of scopedItems) {
      expect(item).not.toHaveProperty("projectId");
      expect(item).not.toHaveProperty("projectName");
    }

    const unscoped = store.getContext(undefined, { task: "heron gate calibration window" });
    if (unscoped.outcome !== "context") throw new Error("Expected context.");
    expect(unscoped.projects.map((item) => item.id)).toEqual([project.id]);
    expect(unscoped.relevant?.sessions[0]).toMatchObject({ projectId: project.id, projectName: "Heron Gate" });
  });

  it("centers relevant page section excerpts on the matched terms, also after budget shortening", () => {
    const { store, root, sessionIds } = setup();
    const plain = "The fictional pond sluice keeps its steady pressure. ";
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    const saved = store.saveKnowledgePage({
      projectRoot: root,
      slug: "architecture",
      idempotencyKey: "heron-page-latch-notes",
      sections: [
        {
          heading: "Latch notes",
          content: `${plain.repeat(15)}The zebraquokka latch must be recalibrated before release. ${plain.repeat(15)}`,
          sourceSessionIds: sessionIds.slice(0, 2),
        },
      ],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    const context = store.getContext(root, { task: "zebraquokka latch" });
    if (context.outcome !== "context") throw new Error("Expected context.");
    const section = context.relevant?.knowledgePages
      ?.find((page) => page.slug === "architecture")
      ?.sections.find((item) => item.heading === "Latch notes");
    expect(section?.content).toContain("zebraquokka");
    expect(section?.truncated).toBe(true);
    expect(section?.content.length).toBeLessThanOrEqual(500);

    for (let index = 0; index < 8; index += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `heron-crowd-${index}`,
        title: `Zebraquokka latch heron gate crowd ${index}`,
        summary: `Zebraquokka latch heron gate. ${plain.repeat(8)}`,
        workSummary: {
          outcomes: [`Zebraquokka outcome ${index}.`],
          scope: [],
          decisions: [`Zebraquokka latch decision ${index}. ${plain.repeat(4)}`],
          verification: [],
          nextSteps: [`Zebraquokka follow-up ${index}. ${plain.repeat(4)}`],
        },
        changedFiles: [`src/crowd-${index}.ts`],
        verification: { status: "passed" },
      });
    }
    const crowded = store.getContext(root, { task: "zebraquokka latch heron gate" });
    if (crowded.outcome !== "context") throw new Error("Expected context.");
    const shortened = crowded.relevant?.knowledgePages
      ?.flatMap((page) => page.sections)
      .filter((item) => item.heading === "Latch notes");
    expect(shortened?.some((item) => item.content.length <= 240)).toBe(true);
    for (const item of shortened ?? []) {
      expect(item.content).toContain("zebraquokka");
      expect(item.content.length).toBeLessThanOrEqual(500);
    }
  });
});

/** A project whose only Knowledge pages are these. */
function pagesOnly(pages: ReadonlyArray<readonly [slug: string, content: string]>) {
  const root = longRoot(0);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  store.updateProject(store.addProject("Osprey", root).id, { status: "tracked" });
  const source = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "osprey-source",
    title: "Source",
    summary: "A fictional source.",
    verification: { status: "passed" },
  });
  if (source.outcome !== "finalized") throw new Error(source.outcome);
  for (const [slug, content] of pages) {
    store.requestKnowledgePageUpdate({ projectRoot: root, slug, title: `Title ${slug}`, question: "What of it?" });
    const read = store.getKnowledgePageContext({ projectRoot: root, slug });
    if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
    const saved = store.saveKnowledgePage({
      projectRoot: root,
      slug,
      idempotencyKey: `osprey-${slug}`,
      reviewToken: read.reviewToken,
      sections: [{ heading: slug, content, sourceSessionIds: [source.session.id] }],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
  }
  return { store, root };
}

describe("Knowledge pages a focus matches beyond the sections it shows", () => {
  const matching = Array.from(
    { length: 7 },
    (_, index) => [`osprey-${index}`, `The fictional osprey latch ${index}.`] as const,
  );
  const reasonsFor = (pages: ReadonlyArray<readonly [string, string]>) => {
    const { store, root } = pagesOnly(pages);
    const context = store.getContext(root, { task: "osprey latch" });
    if (context.outcome !== "context") throw new Error(context.outcome);
    const row = context.omitted?.find((omission) => omission.section === "knowledgePages");
    return { count: row?.count, duplicates: row?.duplicates, reasons: row?.reasons };
  };

  it("says a matched page had no room, and only an unmatched one is not relevant", () => {
    expect(reasonsFor(matching.slice(0, 5))).toEqual({ count: 5, duplicates: 5 });
    expect(reasonsFor(matching)).toEqual({ count: 7, duplicates: 5, reasons: ["預算限制：較低優先頁面"] });
    expect(reasonsFor([...matching, ["lantern", "A fictional lantern."]])).toEqual({
      count: 8,
      duplicates: 5,
      reasons: expect.arrayContaining(["預算限制：較低優先頁面", "本次不相關"]),
    });
  });
});
