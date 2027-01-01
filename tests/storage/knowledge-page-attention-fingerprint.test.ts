import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { KnowledgePageContext } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SLUG = "architecture";
const PAST = "2026-01-01T10:00:00.000Z";
const TIED = "2026-01-02T10:00:00.000Z";
const LATER = "2026-01-03T10:00:00.000Z";
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A page read and marked through a Session at `TIED`, with later Sessions waiting, then hidden from attention. */
function hiddenPage() {
  const root = makeTemporaryDirectory("wi-page-fingerprint-");
  tempDirs.push(root);
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  const store = new WorkIntelligenceStore(join(root, "work.db"));
  stores.push(store);
  buildProjections(store);
  const projectId = store.addProject("Apiary", projectRoot).id;
  store.updateProject(projectId, { status: "tracked" });
  let counter = 0;
  const finalize = (completedAt: string) => {
    counter += 1;
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${counter}`,
      title: `Session ${counter}`,
      summary: `Summary ${counter}.`,
      changedFiles: ["src/hive.ts"],
      verification: { status: "passed" },
      completedAt,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const read = () => {
    const result = store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (result.outcome !== "knowledge_page_context") throw new Error(result.outcome);
    return result as KnowledgePageContext;
  };
  const seed = finalize(PAST);
  store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  store.saveKnowledgePage({
    projectRoot,
    slug: SLUG,
    idempotencyKey: "first",
    reviewToken: read().reviewToken,
    sections: [{ heading: "Hive", content: "Hive rule.", sourceSessionIds: [seed] }],
  });
  const tied = [finalize(TIED), finalize(TIED)].sort();
  for (let index = 0; index < 3; index += 1) finalize(LATER);
  const marked = store.markKnowledgePageChecked({
    projectRoot,
    slug: SLUG,
    reviewToken: read().reviewToken,
    throughSessionId: tied[0]!,
  });
  if (marked.outcome !== "knowledge_page_checked") throw new Error(marked.outcome);
  const item = (view?: "suppressed") => {
    const result = store.getAttention({ projectId, kind: "knowledge_page", view, limit: 50 });
    if (result.outcome !== "attention") throw new Error(result.outcome);
    return shownReminders(result.items)[0];
  };
  const hide = () => {
    const pointer = item()!;
    store.updateAttentionPreference({
      projectId,
      kind: "knowledge_page",
      sourceId: pointer.sourceId,
      sourceRevision: pointer.sourceRevision,
      expectedRevision: pointer.preference!.revision,
      action: "hide",
    });
  };
  /** Reads and marks until nothing waits. */
  const markAll = () => {
    for (let round = 0; round < 5; round += 1) {
      const context = read();
      const last = context.sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id;
      store.markKnowledgePageChecked({
        projectRoot,
        slug: SLUG,
        reviewToken: context.reviewToken,
        ...(last ? { throughSessionId: last } : {}),
      });
    }
  };
  hide();
  expect(item()).toBeUndefined();
  return { store, projectRoot, finalize, item, hide, markAll, position: tied[0]!, after: tied[1]! };
}

describe("the attention revision of a Knowledge page", () => {
  it("keeps a hidden page hidden when a waiting Session it showed is rewritten", () => {
    const { store, item, after } = hiddenPage();

    store.updateSessionMetadata({ sessionId: after, changedFiles: ["src/smoker.ts"], changedFilesMode: "replace" });

    expect(item()).toBeUndefined();
  });

  it("brings it back when a Session at that instant with a smaller id is recorded late", () => {
    // Ids are random: record into fresh pages until one lands before the position.
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const { finalize, item, position } = hiddenPage();
      if (finalize(TIED) > position) continue;
      expect(item()).toBeDefined();
      return;
    }
    throw new Error("No Session sorted before the position in 40 attempts");
  });

  it("brings it back for late Sessions that take the place of as many the reader marked", () => {
    const { finalize, item, hide, markAll } = hiddenPage();
    markAll();
    for (let index = 0; index < 3; index += 1) finalize(PAST);
    hide();
    markAll();
    expect(item()).toBeUndefined();

    for (let index = 0; index < 3; index += 1) finalize(PAST);

    expect(item()).toMatchObject({ reason: "new_data", count: 3 });
  });

  it("is of each page's own position when several are of one instant, or of one Session", () => {
    const { store, projectRoot, position, after } = hiddenPage();
    const place = store.databaseHandle.prepare(
      "UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ? WHERE slug = ?",
    );
    const pageIds = store.databaseHandle.prepare("SELECT id, slug FROM knowledge_pages");
    const waiting = { whole: 3, first: 4, again: 4, last: 3, past: 5 };
    for (const slug of Object.keys(waiting))
      store.requestKnowledgePageUpdate({ projectRoot, slug, title: slug, question: "Synthetic?" });
    place.run(TIED, null, "whole");
    place.run(TIED, position, "first");
    place.run(TIED, position, "again");
    place.run(TIED, after, "last");
    place.run(PAST, null, "past");

    const idOf = new Map(pageIds.all().map(({ id, slug }) => [slug as string, id as string]));
    const revisions = store["knowledgePages"].remindersById().revisionsOf([...idOf.values()]);

    for (const [slug, count] of Object.entries(waiting)) {
      const id = idOf.get(slug)!;
      expect(revisions.get(id), slug).toEqual(store["knowledgePages"].remindersById().revisionsOf([id]).get(id));
      expect(revisions.get(id), slug).toContainEqual([count, expect.any(Number)]);
    }
  });
});
