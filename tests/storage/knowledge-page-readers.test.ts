// What the readers of the Knowledge pages' state say of it: the numbers of the records when it is theirs, and "not yet"
// with no number while it is behind, never built, passed over a page, or cannot be caught up (#659).
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { inStanding, pagesWorld, PENDING_IN, STANDINGS, type PagesWorld } from "../helpers/knowledge-page-standings.js";
import { closeStore, openStore } from "../helpers/session-paths-world.js";
import { asRead } from "../helpers/submit-as-read.js";

let world: PagesWorld;
beforeEach(() => void (world = pagesWorld(openStore())));
afterEach(() => closeStore(world));

function contextOf(store: WorkIntelligenceStore, root?: string) {
  const context = store.getContext(root);
  if (context.outcome !== "context") throw new Error(context.outcome);
  return context;
}

function pendingOf(store: WorkIntelligenceStore, root?: string) {
  const context = contextOf(store, root);
  const { knowledgePages, morePagesWaiting, knowledgePagesCompleteness } = context.pendingRequests;
  return { knowledgePages, morePagesWaiting, knowledgePagesCompleteness };
}

describe("the pages that need an update in the startup context", () => {
  const listed = [
    { slug: "pitfalls", status: "empty", newSessionCount: 0, updateRequested: true },
    { slug: "in-progress", status: "fresh", newSessionCount: 0, updateRequested: false, needsReview: true },
    { slug: "architecture", status: "has_new_data", newSessionCount: 3, updateRequested: false },
  ].map((page) => ({ title: expect.any(String) as string, ...page }));

  it("names the first ten by reason and time with how many more there are, in a project and across them", () => {
    for (const root of [world.root, undefined]) {
      expect(pendingOf(world.store, root)).toStrictEqual({
        knowledgePages: listed,
        morePagesWaiting: undefined,
        knowledgePagesCompleteness: undefined,
      });
      expect(Object.keys(contextOf(world.store, root).pendingRequests)).not.toContain("morePagesWaiting");
    }
    for (let i = 0; i < 12; i += 1) {
      world.store.requestKnowledgePageUpdate({
        projectRoot: world.root,
        slug: `asked-${i}`,
        title: `Page ${i}`,
        question: "What does it say?",
      });
    }
    const { knowledgePages, morePagesWaiting } = pendingOf(world.store, world.root);
    expect(knowledgePages.map(({ slug }) => slug)).toEqual([
      "pitfalls",
      ...Array.from({ length: 9 }, (_, i) => `asked-${i}`),
    ]);
    expect(morePagesWaiting).toBe(5);
  });

  it.each([
    [0, 0],
    [1, 0],
    [10, 0],
    [11, 1],
    [23, 13],
  ])("with %i pages waiting counts %i more than it lists, in a whole and in a trimmed context", (waiting, omitted) => {
    const own = openStore();
    const root = join(own.directory, "heron");
    try {
      const project = own.store.addProject("Heron", root);
      own.store.updateProject(project.id, { status: "tracked" });
      buildProjections(own.store);
      for (let i = 0; i < waiting; i += 1) {
        own.store.requestKnowledgePageUpdate({
          projectRoot: root,
          slug: `asked-${i}`,
          title: `Page ${i}`,
          question: "What does it say?",
        });
      }
      const check = () => {
        const { pendingRequests } = contextOf(own.store, root);
        expect(pendingRequests.knowledgePages).toHaveLength(waiting - omitted);
        expect(pendingRequests.morePagesWaiting).toBe(omitted || undefined);
      };
      check();
      expect(contextOf(own.store, root).omitted).toBeUndefined();
      const long = "Fictional detail. ".repeat(60);
      for (let i = 0; i < 12; i += 1) {
        own.store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `heavy-${i}`,
          title: `Heavy ${i}`,
          summary: long,
          workSummary: { outcomes: [long], scope: [], decisions: [long], verification: [], nextSteps: [long] },
          changedFiles: [],
          verification: { status: "passed" },
        });
      }
      expect(contextOf(own.store, root).omitted).toBeDefined();
      check();
    } finally {
      closeStore(own);
    }
  });

  it("leaves out the pages of a project that is not tracked", () => {
    world.store.updateProject(world.projectId, { status: "ignored" });
    expect(pendingOf(world.store)).toEqual({ knowledgePages: [] });
  });

  it.each(STANDINGS)("gives no number and says why when the state is %s", (standing) => {
    const unreadable = standing === "rebuilding";
    for (const root of [world.root, undefined]) {
      expect(inStanding(world, standing, (store) => pendingOf(store, root))).toEqual({
        knowledgePages: (unreadable ? listed.slice(0, 1) : listed).map(({ slug, title, updateRequested }) => ({
          slug,
          title,
          updateRequested,
          ...(slug === "pitfalls" ? { status: "empty" } : {}),
        })),
        knowledgePagesCompleteness: PENDING_IN[standing],
      });
      world.db.exec("DELETE FROM projection_skips");
    }
  });
});

describe("the pages an Agent review touches", () => {
  function reviewed() {
    const asked = world.store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    const decision = world.store.getSessionDetail(world.cited)!.decisions![0]!;
    return (store: WorkIntelligenceStore) => {
      const result = store.submitAgentReviewVerdicts(
        asRead(store, {
          requestId: asked.request.id,
          idempotencyKey: "verdicts",
          complete: true,
          verdicts: [{ itemKind: "decision", itemId: decision.id, verdict: "confirm", reason: "Fictional reason." }],
        }),
      );
      if (result.outcome !== "agent_review_verdicts_submitted") throw new Error(result.outcome);
      return result.completion;
    };
  }
  const listed = () => {
    const list = world.store.listAgentReviewRequests({ projectId: world.projectId });
    if (list.outcome !== "agent_review_requests") throw new Error(list.outcome);
    return list.requests[0]!;
  };
  const pages = [
    { slug: "architecture", reasons: ["cites_reviewed_session", "queued_for_update"] },
    { slug: "pitfalls", reasons: ["queued_for_update"] },
    { slug: "in-progress", reasons: ["queued_for_update"] },
  ].map((page) => ({ title: expect.any(String) as string, ...page }));

  it("names those that cite a reviewed Session first, then those that need an update", () => {
    expect(reviewed()(world.store)).toEqual({ knowledgePages: pages, total: 3 });
    expect(listed().knowledgePages).toEqual(pages.map((page) => ({ ...page, state: "pending" })));
    expect(listed()).not.toHaveProperty("knowledgePagesCompleteness");
  });

  it.each(["rebuilding", "skipped"] as const)(
    "keeps no list while the state is %s, and gives it afterwards",
    (standing) => {
      const submit = reviewed();
      const answer = inStanding(world, standing, submit);
      expect(answer).toEqual({
        knowledgePages: standing === "rebuilding" ? [pages[1]] : pages,
        total: null,
        completeness: PENDING_IN[standing],
      });
      expect(listed().knowledgePagesCompleteness).toEqual(PENDING_IN[standing]);
      world.db.exec("DELETE FROM projection_skips");
      buildProjections(world.store);
      expect(submit(world.store)).toEqual({ knowledgePages: pages, total: 3 });
      expect(listed().knowledgePages).toEqual(pages.map((page) => ({ ...page, state: "pending" })));
    },
  );
});

describe("the numbers of a page read", () => {
  /** What a page read and the page list count: arrivals that touch a source, others that do not, and later Sessions. */
  function numbersOf(store: WorkIntelligenceStore) {
    const list = store.listKnowledgePages({ projectRoot: world.root });
    if (list.outcome !== "knowledge_pages") throw new Error(list.outcome);
    const read = store.getKnowledgePageContext({ projectRoot: world.root, slug: "architecture" });
    if (read.outcome !== "knowledge_page_context" || !("mode" in read)) throw new Error(read.outcome);
    const { status, newSessionCount, lateSessionCount } = read.page;
    return {
      page: { status, newSessionCount, lateSessionCount },
      listed: list.items.map((item) => [item.slug, item.newSessionCount, item.lateSessionCount ?? 0]),
      notListed: read.notListed,
    };
  }

  it("is that of the records in every standing of the kept state", () => {
    const late = world.finalize("late-other", "2025-12-30T00:00:00.000Z");
    const linked = world.finalize("late-linked", "2025-12-31T00:00:00.000Z");
    world.store.linkSessions(
      { sessionId: linked, relatedSessionId: world.cited, relation: "related", linked: true },
      "agent",
    );
    expect(late).not.toBe(linked);
    buildProjections(world.store);
    const built = numbersOf(world.store);
    expect(built.page).toEqual({ status: "has_new_data", newSessionCount: 4, lateSessionCount: 1 });
    expect(built.notListed).toMatchObject({ confirmedUnrelated: 1 });
    for (const standing of STANDINGS) {
      expect(inStanding(world, standing, numbersOf), standing).toEqual(built);
      world.db.exec("DELETE FROM projection_skips");
      buildProjections(world.store);
    }
  });

  it.each(["behind", "read-only"] as const)("counts the Sessions the state has not seen while it is %s", (standing) => {
    world.finalize("unseen", "2026-01-06T00:00:00.000Z");
    const late = world.finalize("unseen-late", "2025-12-31T00:00:00.000Z");
    world.store.linkSessions(
      { sessionId: late, relatedSessionId: world.cited, relation: "related", linked: true },
      "agent",
    );
    expect(inStanding(world, standing, numbersOf).page).toEqual({
      status: "has_new_data",
      newSessionCount: 5,
      lateSessionCount: 1,
    });
  });

  it("counts every late Session, past the 200 a read lists", () => {
    for (let i = 0; i < 205; i += 1) {
      const id = world.finalize(`late-${i}`, "2025-12-31T00:00:00.000Z");
      world.store.linkSessions(
        { sessionId: id, relatedSessionId: world.cited, relation: "related", linked: true },
        "agent",
      );
    }
    buildProjections(world.store);
    const expected = { status: "has_new_data", newSessionCount: 208, lateSessionCount: 205 };
    expect(numbersOf(world.store).page).toEqual(expected);
    expect(inStanding(world, "rebuilding", numbersOf).page).toEqual(expected);
  }, 60_000);
});

describe("the written pages a context shows and searches", () => {
  const contextOf = (store: WorkIntelligenceStore, task?: string) => {
    const context = store.getContext(world.root, task ? { task } : {});
    if (context.outcome !== "context") throw new Error(context.outcome);
    return context;
  };
  /** Pages of one section each, saved in this order and citing one Session. */
  function write(slugs: readonly string[], content: string) {
    for (const slug of slugs) {
      world.store.requestKnowledgePageUpdate({ projectRoot: world.root, slug, title: slug, question: "What is it?" });
      const saved = world.store.saveKnowledgePage({
        projectRoot: world.root,
        slug,
        idempotencyKey: `write-${slug}`,
        sections: [{ heading: "Lamp", content, sourceSessionIds: [world.cited] }],
      });
      if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
    }
  }

  it("name the matching page, the pages left out and those with a source to check alike in every standing", () => {
    const pagesOf = (store: WorkIntelligenceStore) => {
      const { relevant, omitted } = contextOf(store, "lamp architecture");
      return {
        matched: relevant!.knowledgePages,
        omitted: omitted?.find(({ section }) => section === "knowledgePages"),
      };
    };
    write(["wicks"], "Trim it.");
    buildProjections(world.store);
    expect(pagesOf(world.store).matched!.map(({ slug, needsReview }) => [slug, needsReview ?? false])).toContainEqual([
      "in-progress",
      true,
    ]);
    for (const standing of STANDINGS) {
      const answer = inStanding(world, standing, pagesOf);
      world.db.exec("DELETE FROM projection_skips");
      buildProjections(world.store);
      expect(answer, standing).toEqual(pagesOf(world.store));
    }
  });

  it("mark a page with a source to check though it is neither shown nor relevant", () => {
    // Saved without a review token, so what its source was then is not known.
    write(
      Array.from({ length: 12 }, (_, index) => `other-${index}`),
      "The wick burns slowly. ".repeat(80),
    );
    write(["beyond"], "Nothing alike.");
    buildProjections(world.store);
    expect(contextOf(world.store).knowledgePages.map(({ slug }) => slug)).not.toContain("beyond");
    const { omitted } = contextOf(world.store, "slowly");
    expect(omitted!.find(({ section }) => section === "knowledgePages")!.entries).toContainEqual({
      id: "beyond",
      needsReview: true,
    });
  });

  it("list the default pages first, then the others as they were made, every one that fits", () => {
    const others = Array.from({ length: 11 }, (_, index) => `other-${String(index).padStart(2, "0")}`);
    write([...others, "pitfalls"], "Short.");
    expect(contextOf(world.store).knowledgePages.map(({ slug }) => slug)).toEqual([
      "architecture",
      "in-progress",
      "pitfalls",
      ...others,
    ]);
  });

  it("read no page once the text is full, and give the source ids to the pages shown", () => {
    write(
      Array.from({ length: 30 }, (_, index) => `other-${index}`),
      "The lamp turns slowly. ".repeat(80),
    );
    let read = 0;
    const prepare = vi.spyOn(world.db, "prepare").mockImplementation((sql) => {
      const statement = DatabaseSync.prototype.prepare.call(world.db, sql);
      if (!/k\.sections_json[\s\S]* FROM .* k INDEXED BY idx_knowledge_pages_project_walk/.test(sql)) return statement;
      const all = statement.all.bind(statement);
      statement.all = ((...values: Parameters<typeof all>) => {
        const rows = all(...values);
        read += rows.length;
        return rows;
      }) as typeof statement.all;
      return statement;
    });
    const { knowledgePages } = contextOf(world.store);
    prepare.mockRestore();
    expect(knowledgePages.length).toBeLessThan(8);
    // The pages are read four at a time.
    expect(read).toBeGreaterThanOrEqual(knowledgePages.length);
    expect(read).toBeLessThan(knowledgePages.length + 4);
    expect(knowledgePages.every(({ sourceSessionIds }) => sourceSessionIds.length === 1)).toBe(true);
  });
});
