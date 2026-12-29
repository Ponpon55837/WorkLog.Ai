// What a permanent deletion says it removed, against the rows it removed. The update requests of a page became rows of
// their own (migration 94) and neither count names them. Remove `.fails` once they do.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdClock } from "../helpers/page-request-world.js";
import { StackComputer } from "../helpers/stack-history.js";

beforeEach(holdClock);
afterEach(() => vi.useRealTimers());

function twiceAsked(): { on: StackComputer; pageId: string } {
  const on = StackComputer.first();
  const target = { projectRoot: on.root, slug: "hive-notes", title: "Hive notes", question: "What do hives need?" };
  for (let time = 0; time < 2; time += 1) on.store.requestKnowledgePageUpdate(target);
  expect(on.requests()).toHaveLength(2);
  return { on, pageId: on.page("hive-notes")!.id };
}

describe("the update requests a deletion takes along", () => {
  it.fails("are counted when their page is deleted", () => {
    const { on, pageId } = twiceAsked();
    const deleted = on.store.deleteKnowledgePage(pageId);
    expect(on.requests()).toEqual([]);
    expect("deletedCounts" in deleted && Object.values(deleted.deletedCounts)).toContain(2);
  });

  it.fails("are counted when their project is deleted", () => {
    const { on } = twiceAsked();
    const { deletedCounts } = on.store.deleteProject(on.projectId, "Orchard");
    expect(on.requests()).toEqual([]);
    expect(Object.values(deletedCounts)).toContain(2);
  });
});

describe("the update request an older file holds in its page", () => {
  it("is told as left out, with the page deleted here", () => {
    const { on, pageId } = twiceAsked();
    const file = on.olderFile(93);
    on.store.deleteKnowledgePage(pageId);
    const { conflicts } = on.take(file, on.root);
    expect(conflicts).toMatchObject({ knowledge_pages: 1, knowledge_page_update_requests: 1 });
    expect(on.requests()).toEqual([]);
  });
});
