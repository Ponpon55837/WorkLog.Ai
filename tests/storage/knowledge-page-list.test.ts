// The list of Knowledge pages by cursor (#659): its order is the last save of each page, which nothing but a save moves.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KnowledgePageCursorListQuery, KnowledgePageSummary } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { inStanding, pagesWorld, PENDING_IN, STANDINGS, type PagesWorld } from "../helpers/knowledge-page-standings.js";
import { closeStore, openStore } from "../helpers/session-paths-world.js";
import { answerPage } from "../helpers/page-request-rows.js";

let world: PagesWorld;
beforeEach(() => void (world = pagesWorld(openStore())));
afterEach(() => closeStore(world));

function listOf(store: WorkIntelligenceStore, query: KnowledgePageCursorListQuery = {}) {
  const list = store.listKnowledgePagesByCursor(query);
  if (list.outcome !== "knowledge_page_list") throw new Error(list.outcome);
  return list;
}

const cursorOf = ({ completeness }: ReturnType<typeof listOf>) =>
  "nextCursor" in completeness ? completeness.nextCursor : undefined;
const slugsOf = (items: readonly KnowledgePageSummary[]) => items.map(({ slug }) => slug);
const order = () => slugsOf(listOf(world.store, { projectId: world.projectId }).items);

function request(slug: string, title?: string): void {
  const asked = world.store.requestKnowledgePageUpdate({
    projectRoot: world.root,
    slug,
    ...(title ? { title, question: "What does it say?" } : {}),
  });
  if (asked.outcome !== "knowledge_page_update_requested") throw new Error(asked.outcome);
}

describe("the order of the Knowledge pages", () => {
  const saved = ["pitfalls", "in-progress", "architecture"];

  it("is the last save, or the creation of a page never written", () => {
    const { items } = listOf(world.store, { projectId: world.projectId });
    expect(slugsOf(items)).toEqual(saved);
    for (const { id, savedAt } of items) {
      const kept = world.db
        .prepare(
          `SELECT COALESCE((SELECT v.created_at FROM knowledge_page_versions v
             WHERE v.page_id = k.id AND v.version = k.version), k.created_at) AS at
           FROM knowledge_pages k WHERE k.id = ?`,
        )
        .get(id);
      expect({ at: savedAt }).toEqual({ ...kept });
    }
  });

  it.each([
    ["a request", () => request("architecture")],
    [
      "a request taken back",
      () => {
        request("architecture");
        order();
        const { id } = world.db.prepare("SELECT id FROM knowledge_pages WHERE slug = 'architecture'").get()!;
        answerPage(world.db, String(id));
        world.db.prepare("UPDATE knowledge_pages SET updated_at = '2030-01-01T00:00:00.000Z' WHERE id = ?").run(id!);
      },
    ],
    ["a new title", () => request("architecture", "Another title")],
    ["a Session after its position", () => void world.finalize("after", "2026-02-01T00:00:00.000Z")],
    [
      "a corrected source",
      () => {
        world.store.setSessionVoid({ sessionId: world.cited, voided: true, reason: "Fictional void." });
      },
    ],
  ])("is not changed by %s", (_name, change) => {
    change();
    expect(order()).toEqual(saved);
  });

  it("follows a save", () => {
    const read = world.store.getKnowledgePageContext({ projectRoot: world.root, slug: "architecture" });
    if (read.outcome !== "knowledge_page_context" || !read.reviewToken) throw new Error(read.outcome);
    const written = world.store.saveKnowledgePage({
      projectRoot: world.root,
      slug: "architecture",
      idempotencyKey: "second save",
      sections: [{ heading: "Lamp", content: "The lamp turns twice.", sourceSessionIds: [world.cited] }],
      reviewToken: read.reviewToken,
    });
    expect(written.outcome).toBe("knowledge_page_saved");
    expect(order()).toEqual(["architecture", "pitfalls", "in-progress"]);
  });
});

describe("the list of Knowledge pages by cursor", () => {
  it("gives every page once, a cursor while there are more, and the totals of the whole scope", () => {
    for (let i = 0; i < 7; i += 1) request(`asked-${i}`, `Page ${i}`);
    // Saved at one instant: the number of the row tells them apart.
    world.db.exec("UPDATE knowledge_pages SET created_at = '2026-05-05T00:00:00.000Z' WHERE slug LIKE 'asked-%'");
    for (const scope of [{ projectId: world.projectId }, { projectRoot: world.root }, {}]) {
      const whole = listOf(world.store, scope);
      expect(whole.items).toHaveLength(10);
      const walked: KnowledgePageSummary[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = listOf(world.store, { ...scope, limit: 3, ...(cursor ? { cursor } : {}) });
        expect(page.totals).toEqual({ pages: 10, waiting: 10 });
        walked.push(...page.items);
        cursor = cursorOf(page);
        pages += 1;
      } while (cursor);
      expect(pages).toBe(4);
      expect(walked).toEqual(whole.items);
    }
  });

  it("says of a page what its own read says", () => {
    for (const { slug, newSessionCount, lateSessionCount, needsReview, version, title, id } of listOf(world.store)
      .items) {
      const read = world.store.getKnowledgePageContext({ projectRoot: world.root, slug });
      if (read.outcome !== "knowledge_page_context" || !("mode" in read)) throw new Error(read.outcome);
      expect({ id, title, version, newSessionCount, lateSessionCount, needsReview }).toEqual({
        id: read.page.id,
        title: read.page.title,
        version: read.page.version,
        newSessionCount: read.page.newSessionCount,
        lateSessionCount: read.page.lateSessionCount ?? 0,
        needsReview: read.page.needsReview ?? false,
      });
    }
  });

  it("refuses a cursor of another scope and one that was not given out", () => {
    for (const cursor of [cursorOf(listOf(world.store, { limit: 1 }))!, "nonsense"]) {
      expect(world.store.listKnowledgePagesByCursor({ projectId: world.projectId, cursor })).toMatchObject({
        outcome: "invalid_cursor",
      });
    }
  });

  it("leaves out a project that is not tracked, and refuses it by name", () => {
    world.store.updateProject(world.projectId, { status: "ignored" });
    expect(listOf(world.store)).toMatchObject({ items: [], totals: { pages: 0, waiting: 0 } });
    expect(world.store.listKnowledgePagesByCursor({ projectId: world.projectId }).outcome).toBe("skipped");
  });

  it("does not count a deleted page", () => {
    const page = listOf(world.store).items.find(({ slug }) => slug === "pitfalls")!;
    world.db.prepare("DELETE FROM knowledge_pages WHERE id = ?").run(page.id);
    const { items, totals } = listOf(world.store);
    expect({ slugs: slugsOf(items), totals }).toEqual({
      slugs: ["in-progress", "architecture"],
      totals: { pages: 2, waiting: 2 },
    });
  });

  it.each(STANDINGS)("gives no number and says why when the state is %s", (standing) => {
    for (const scope of [{ projectId: world.projectId }, {}]) {
      const whole = listOf(world.store, scope).items;
      const { items, totals, completeness } = inStanding(world, standing, (store) => listOf(store, scope));
      expect(totals).toBeUndefined();
      expect(completeness).toEqual(PENDING_IN[standing]);
      expect(items).toEqual(
        standing === "rebuilding"
          ? []
          : whole.map(({ newSessionCount: _new, lateSessionCount: _late, needsReview: _review, ...kept }) => kept),
      );
      world.db.exec("DELETE FROM projection_skips");
      buildProjections(world.store);
    }
  });
});
