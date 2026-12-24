import { describe, expect, it } from "vitest";
import type { OutstandingItem } from "../../packages/core/src/index.js";
import { at, fixture } from "../helpers/repro-fixture.js";

/** Two tracked projects: `owner` with two Sessions of items, `other` with one. */
function seed() {
  const f = fixture();
  const owner = f.project("owner");
  const other = f.project("other");
  const finalize = (project: { root: string }, key: string, day: number, nextSteps: string[]) =>
    f.finalize(project, key, { completedAt: at(day), files: ["src/a.ts"], nextSteps });
  const first = finalize(owner, "first", 1, ["a", "b"]);
  const second = finalize(owner, "second", 2, ["c", "d", "e"]);
  finalize(other, "third", 3, ["f"]);
  return { f, owner, other, first, second };
}

describe("outstanding items of one source Session (#635)", () => {
  it("lists them in position order by page and by walk, with or without a project", () => {
    const { f, owner, second } = seed();
    for (const scope of [{ projectId: owner.id }, { projectRoot: owner.root }, {}]) {
      const paged = f.store.listOutstandingItems({ ...scope, sourceSessionId: second });
      if (paged.outcome !== "outstanding_items") throw new Error(paged.outcome);
      expect(paged.items.map((item) => [item.text, item.sourceSessionTitle])).toEqual([
        ["c", "Session second"],
        ["d", "Session second"],
        ["e", "Session second"],
      ]);
      expect(paged.pageInfo.total).toBe(3);
      const walked = f.store.walkOutstandingItems({ ...scope, sourceSessionId: second });
      if (walked.outcome !== "outstanding_items") throw new Error(walked.outcome);
      expect(walked.items.map((item) => item.text)).toEqual(["c", "d", "e"]);
      expect(walked.total).toBe(3);
      const ids = f.store.listOutstandingItemIds({ ...scope, sourceSessionId: second });
      expect(ids.outcome === "outstanding_item_ids" && ids.itemIds).toEqual(walked.items.map((item) => item.id));
    }
  });

  it("cuts a walk page by the exact sizes the budget gives the page's rows", () => {
    const { f, owner } = seed();
    const weighed: string[][] = [];
    const page = f.store.walkOutstandingItems({
      projectId: owner.id,
      budget: {
        capacity: 10,
        frame: () => 0,
        weigh: () => 1,
        // The rows weigh 4 each once exact: two fit.
        exact: (items: readonly OutstandingItem[]) => {
          weighed.push(items.map((item) => item.text));
          return items.map(() => 4);
        },
      },
    });
    if (page.outcome !== "outstanding_items") throw new Error(page.outcome);
    expect(weighed).toEqual([["a", "b", "c", "d", "e"]]);
    expect(page.items.map((item) => item.text)).toEqual(["a", "b"]);
    expect(page.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
  });

  it("answers not_found for an id that names no Session of the read, and skipped for an untracked project's", () => {
    const { f, other, first } = seed();
    for (const input of [{ sourceSessionId: "missing" }, { projectId: other.id, sourceSessionId: first }]) {
      expect(f.store.listOutstandingItems(input)).toMatchObject({ outcome: "not_found", argument: "sourceSessionId" });
    }
    expect(f.store.walkOutstandingItems({ sourceSessionId: first.slice(0, 8) })).toMatchObject({
      outcome: "not_found",
      hint: expect.stringContaining("full session id"),
    });
    expect(
      f.store.walkOutstandingItems({ sourceSessionId: "00000000-0000-4000-8000-000000000000" }),
    ).not.toHaveProperty("hint");
    f.store.updateProject(f.store.listProjects().find((project) => project.name === "Repro owner")!.id, {
      status: "paused",
    });
    expect(f.store.walkOutstandingItems({ sourceSessionId: first }).outcome).toBe("skipped");
  });
});
