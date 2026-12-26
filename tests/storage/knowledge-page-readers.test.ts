// What the readers of the Knowledge pages' state say of it: the numbers of the records when it is theirs, and "not yet"
// with no number while it is behind, never built, passed over a page, or cannot be caught up (#659).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { inStanding, pagesWorld, PENDING_IN, STANDINGS, type PagesWorld } from "../helpers/knowledge-page-standings.js";
import { closeStore, openStore } from "../helpers/session-paths-world.js";

let world: PagesWorld;
beforeEach(() => void (world = pagesWorld(openStore())));
afterEach(() => closeStore(world));

function pendingOf(store: WorkIntelligenceStore, root?: string) {
  const context = store.getContext(root);
  if (context.outcome !== "context") throw new Error(context.outcome);
  const { knowledgePages, knowledgePagesTotal, knowledgePagesCompleteness } = context.pendingRequests;
  return { knowledgePages, knowledgePagesTotal, knowledgePagesCompleteness };
}

describe("the pages that need an update in the startup context", () => {
  const listed = [
    { slug: "pitfalls", status: "empty", newSessionCount: 0, updateRequested: true },
    { slug: "in-progress", status: "fresh", newSessionCount: 0, updateRequested: false, needsReview: true },
    { slug: "architecture", status: "has_new_data", newSessionCount: 3, updateRequested: false },
  ].map((page) => ({ title: expect.any(String) as string, ...page }));

  it("names the first ten by reason and time with the total of all, in a project and across them", () => {
    for (const root of [world.root, undefined]) {
      expect(pendingOf(world.store, root)).toEqual({ knowledgePages: listed, knowledgePagesTotal: 3 });
    }
    for (let i = 0; i < 12; i += 1) {
      world.store.requestKnowledgePageUpdate({
        projectRoot: world.root,
        slug: `asked-${i}`,
        title: `Page ${i}`,
        question: "What does it say?",
      });
    }
    const { knowledgePages, knowledgePagesTotal } = pendingOf(world.store, world.root);
    expect(knowledgePages.map(({ slug }) => slug)).toEqual([
      "pitfalls",
      ...Array.from({ length: 9 }, (_, i) => `asked-${i}`),
    ]);
    expect(knowledgePagesTotal).toBe(15);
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
      const result = store.submitAgentReviewVerdicts({
        requestId: asked.request.id,
        idempotencyKey: "verdicts",
        complete: true,
        verdicts: [{ itemKind: "decision", itemId: decision.id, verdict: "confirm", reason: "Fictional reason." }],
      });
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
    expect(reviewed()(world.store)).toEqual({ knowledgePages: pages });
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
        completeness: PENDING_IN[standing],
      });
      expect(listed().knowledgePagesCompleteness).toEqual(PENDING_IN[standing]);
      world.db.exec("DELETE FROM projection_skips");
      buildProjections(world.store);
      expect(submit(world.store)).toEqual({ knowledgePages: pages });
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
    world.store.linkSessions({ sessionId: linked, relatedSessionId: world.cited, relation: "related", linked: true });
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

  it("counts every late Session, past the 200 a read lists", () => {
    for (let i = 0; i < 205; i += 1) {
      const id = world.finalize(`late-${i}`, "2025-12-31T00:00:00.000Z");
      world.store.linkSessions({ sessionId: id, relatedSessionId: world.cited, relation: "related", linked: true });
    }
    buildProjections(world.store);
    const expected = { status: "has_new_data", newSessionCount: 208, lateSessionCount: 205 };
    expect(numbersOf(world.store).page).toEqual(expected);
    expect(inStanding(world, "rebuilding", numbersOf).page).toEqual(expected);
  }, 60_000);
});
