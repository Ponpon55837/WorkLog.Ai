import { beforeEach, describe, expect, it } from "vitest";
import {
  entryComputer,
  idsOf,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";

let c: EntryComputer;

beforeEach(async () => {
  c = await entryComputer();
});

/** A Session that leaves `count` open items. */
const leaves = (key: string, count: number): Promise<string> => {
  tick();
  const nextSteps = Array.from({ length: count }, (_, index) => `Look at ${key} part ${index}.`);
  return c.finalize(key, workSummary({ nextSteps }));
};
const list = (more: object = {}): Promise<Answered> =>
  c.agent("work_list_outstanding_items", { projectRoot: c.root, ...more });
const close = async (ids: string[]): Promise<void> => {
  tick();
  const sessionId = await c.finalize(`closes-${ids[0]}`);
  const answer = await c.agent("work_resolve_outstanding_items", { sessionId, resolvedOutstandingItemIds: ids });
  expect(answer).toMatchObject({ outcome: "outstanding_items_resolved", resolved: ids.length });
};

describe("the open items as an Agent walks them", () => {
  it("lists each of 121 once while every page is closed before the next is read (#699)", async () => {
    for (let session = 0; session < 7; session += 1) await leaves(`work-${session}`, session < 6 ? 20 : 1);
    const all = new Set<string>();
    let seen = 0;
    let cursor: string | undefined;
    do {
      const page = await list({ limit: 25, ...(cursor ? { cursor } : {}) });
      const ids = idsOf({ items: page.items });
      for (const id of ids) all.add(id);
      seen += ids.length;
      await close(ids);
      cursor = page.completeness?.nextCursor;
    } while (cursor);
    expect([all.size, seen]).toEqual([121, 121]);
    expect(await list()).toMatchObject({ items: [], total: 0 });
  });

  it("lists one Session's items in one answer, open or closed, over MCP and REST (#635)", async () => {
    await leaves("before", 20);
    const wanted = await leaves("wanted", 20);
    await leaves("after", 20);
    const only = { sourceSessionId: wanted };
    const open = await list(only);
    expect(open.total).toBe(20);
    expect(open.items.map((item: Answered) => item.text)).toEqual(
      Array.from({ length: 20 }, (_, index) => `Look at wanted part ${index}.`),
    );
    expect(open.completeness).toBeUndefined();
    const closed = idsOf({ items: open.items }).slice(0, 3);
    await close([...closed, ...idsOf({ items: (await list()).items }).slice(0, 1)]);
    expect(idsOf({ items: (await list({ ...only, status: "completed" })).items })).toEqual(closed);
    expect((await list(only)).total).toBe(17);
    const rest = await c.person("GET", `/outstanding-items?sourceSessionId=${wanted}&status=completed&pageSize=100`);
    expect(idsOf(rest as { items: Answered[] }).sort()).toEqual([...closed].sort());
  });
});
