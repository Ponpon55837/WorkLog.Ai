import { defineStore, storeToRefs } from "pinia";
import { ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIST_BATCH,
  LIST_LIMIT,
  readFirstRows,
  readFirstRowsByCursor,
  rowsQuery,
  useGrowingList,
} from "../../../apps/web/src/composables/useGrowingList.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

type Row = { id: string };
type Page = { items: Row[]; pageInfo: { page: number; total: number; totalPages: number } };

function pagesOf(total: number, name = "row") {
  return (page: number, pageSize: number): Promise<Page> =>
    Promise.resolve({
      items: Array.from({ length: Math.max(0, Math.min(pageSize, total - (page - 1) * pageSize)) }, (_, index) => ({
        id: `${name}-${(page - 1) * pageSize + index + 1}`,
      })),
      pageInfo: { page, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    });
}

describe("readFirstRows", () => {
  it("asks for the first batch once, in one page", async () => {
    const read = vi.fn(pagesOf(1284));
    const answer = await readFirstRows(50, read);
    expect(read.mock.calls).toEqual([[1, 50]]);
    expect(answer.items).toHaveLength(50);
    expect(answer.pageInfo.total).toBe(1284);
  });

  it("joins the pages of a longer list in order, and stops at exactly the rows asked for", async () => {
    for (const rows of [150, 500]) {
      const read = vi.fn(pagesOf(1284));
      const answer = await readFirstRows(rows, read);
      expect(answer.items.map(({ id }) => id)).toEqual(Array.from({ length: rows }, (_, index) => `row-${index + 1}`));
      expect(read.mock.calls.every(([, size]) => size === 100)).toBe(true);
    }
  });

  it("reads no page past the last one, which the server would answer with the last again", async () => {
    const read = vi.fn(pagesOf(120));
    expect((await readFirstRows(500, read)).items).toHaveLength(120);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("lists a record that moved between two pages once", async () => {
    const read = (page: number): Promise<Page> =>
      Promise.resolve({
        items: page === 1 ? [{ id: "a" }, { id: "b" }] : [{ id: "b" }, { id: "c" }],
        pageInfo: { page, total: 4, totalPages: 2 },
      });
    expect((await readFirstRows(200, read)).items.map(({ id }) => id)).toEqual(["a", "b", "c"]);
  });

  it("hands on an answer that is no list, from any page", async () => {
    const skipped = { outcome: "skipped" as const };
    expect(await readFirstRows(50, () => Promise.resolve(skipped))).toBe(skipped);
    const later = (page: number) => (page === 1 ? pagesOf(300)(1, 100) : Promise.resolve(skipped));
    expect(await readFirstRows<Page | typeof skipped>(200, later)).toBe(skipped);
  });
});

describe("readFirstRowsByCursor", () => {
  /** A list of `total` rows whose cursor is the number of the last row given. */
  const cursorPages = (total: number) => (cursor: string | undefined, limit: number) => {
    const from = Number(cursor ?? 0);
    const to = Math.min(from + limit, total);
    const items = Array.from({ length: to - from }, (_, index) => ({ id: `row-${from + index + 1}` }));
    const completeness =
      to < total
        ? { state: "partial" as const, reason: "page_limit" as const, nextCursor: String(to) }
        : { state: "complete" as const };
    return Promise.resolve({ items, completeness, ...(cursor ? {} : { total }) });
  };

  it.each([
    [0, 50, [[undefined, 50]]],
    [1, 50, [[undefined, 50]]],
    [1000, 50, [[undefined, 50]]],
    [120, 500, [[undefined, 200]]],
    [
      1000,
      500,
      [
        [undefined, 200],
        ["200", 200],
        ["400", 100],
      ],
    ],
  ])("of %i rows reads the first %i in order, with the total of the first page", async (total, rows, asked) => {
    const read = vi.fn(cursorPages(total));
    const answer = await readFirstRowsByCursor(rows, read);
    expect(read.mock.calls).toEqual(asked);
    expect(answer.items.map(({ id }) => id)).toEqual(
      Array.from({ length: Math.min(rows, total) }, (_, index) => `row-${index + 1}`),
    );
    expect(answer.total).toBe(total);
  });

  it("lists a record two pages hold once, and stops at a cursor that does not move", async () => {
    const read = vi.fn((cursor: string | undefined) =>
      Promise.resolve({
        items: cursor ? [{ id: "b" }, { id: "c" }] : [{ id: "a" }, { id: "b" }],
        completeness: { state: "partial" as const, reason: "page_limit" as const, nextCursor: "same" },
      }),
    );
    expect((await readFirstRowsByCursor(500, read)).items.map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("rowsQuery", () => {
  it("takes whole batches up to the limit and nothing else", () => {
    const codec = rowsQuery();
    expect(codec.defaultValue).toBe(LIST_BATCH);
    expect([50, 150, 500].map((rows) => codec.parse(codec.serialize(rows)))).toEqual([50, 150, 500]);
    expect(["0", "49", "75", "550", "-50", "1e2", "all", ""].map(codec.parse)).toEqual(Array(8).fill(undefined));
  });
});

describe("useGrowingList", () => {
  let harness: ReturnType<typeof createStoreHarness>;
  const total = ref(1284);
  let read = vi.fn((filter: string, page: number, pageSize: number) => pagesOf(total.value, filter)(page, pageSize));

  function setup() {
    const useStore = defineStore("growing", () => {
      const filter = ref("a");
      const active = ref(true);
      const list = useGrowingList<Page>({
        key: () => ["growing", filter.value],
        enabled: () => active.value,
        read: (page, pageSize) => read(filter.value, page, pageSize),
      });
      return { filter, active, ...list };
    });
    return useStore();
  }

  beforeEach(() => {
    harness = createStoreHarness();
    total.value = 1284;
    read = vi.fn((filter: string, page: number, pageSize: number) => pagesOf(total.value, filter)(page, pageSize));
  });
  afterEach(() => harness.cleanup());

  it("grows by a batch and keeps what it shows meanwhile", async () => {
    const list = setup();
    await eventually(() => expect(list.foot).toMatchObject({ shown: 50, total: 1284, hasMore: true, capped: false }));
    const more = list.loadMore();
    await Promise.resolve();
    expect(list.foot).toMatchObject({ shown: 50, loading: true });
    expect(list.settled).toBe(true);
    await more;
    await eventually(() => expect(list.foot).toMatchObject({ shown: 100, loading: false, hasMore: true }));
    expect(list.rows).toBe(100);
  });

  it("stops at the limit and says so only while there is more than that", async () => {
    const list = setup();
    list.rows = LIST_LIMIT;
    await eventually(() => expect(list.foot).toMatchObject({ shown: 500, hasMore: false, capped: true }));
    await list.loadMore();
    expect(list.rows).toBe(LIST_LIMIT);
    total.value = 500;
    await harness.invalidateAll();
    await eventually(() => expect(list.foot).toMatchObject({ shown: 500, total: 500, hasMore: false, capped: false }));
  });

  it("starts another list at its first batch, and names it another list; more rows are the same list", async () => {
    const list = setup();
    await eventually(() => expect(list.foot.shown).toBe(50));
    const before = list.listId;
    await list.loadMore();
    await eventually(() => expect(list.foot.shown).toBe(100));
    expect(list.listId).toBe(before);
    list.filter = "b";
    expect(list.rows).toBe(LIST_BATCH);
    expect(list.listId).not.toBe(before);
    // The rows of the list before stay until the new one answers, and are known to be old.
    expect(list.settled).toBe(false);
    expect(list.foot.loading).toBe(false);
    await eventually(() => expect(list.data?.items[0]?.id).toBe("b-1"));
    expect(read.mock.calls.filter(([filter]) => filter === "b")).toEqual([["b", 1, 50]]);
  });

  it("keeps the length an address gave together with a filter while the list is not shown yet", async () => {
    const list = setup();
    list.active = false;
    list.rows = 150;
    list.filter = "c";
    expect(list.rows).toBe(150);
    list.active = true;
    await eventually(() => expect(list.foot.shown).toBe(150));
  });

  it("keeps the rows when the next batch cannot be read, and the same press asks again", async () => {
    const list = setup();
    await eventually(() => expect(list.foot.shown).toBe(50));
    const answer = read.getMockImplementation()!;
    read.mockImplementation(() => Promise.reject(new Error("gone")));
    await list.loadMore();
    await eventually(() => expect(list.foot).toMatchObject({ shown: 50, failed: true, loading: false, hasMore: true }));
    expect(list.error).toBeNull();
    read.mockImplementation(answer);
    await list.loadMore();
    await eventually(() => expect(list.foot).toMatchObject({ shown: 100, failed: false }));
  });

  it("reads the whole length again when something changed", async () => {
    const list = setup();
    list.rows = 150;
    await eventually(() => expect(list.foot.shown).toBe(150));
    total.value = 130;
    await harness.invalidateAll();
    await eventually(() => expect(list.foot).toMatchObject({ shown: 130, total: 130, hasMore: false }));
    expect(storeToRefs(list).rows.value).toBe(150);
  });

  describe("a record that leaves the list between two of its pages", () => {
    /** Reads pages of a list the test takes a record out of; every page after the first waits for `letGo`. */
    async function readWhileOneLeaves() {
      const list = Array.from({ length: 160 }, (_, index) => ({ id: `row-${index + 1}` }));
      let letGo = (): void => undefined;
      const held = new Promise<void>((resolve) => (letGo = resolve));
      read = vi.fn(async (_filter: string, page: number, pageSize: number) => {
        if (page > 1) await held;
        const items = list.slice((page - 1) * pageSize, page * pageSize);
        return { items, pageInfo: { page, total: list.length, totalPages: Math.ceil(list.length / pageSize) } };
      });
      const store = setup();
      store.rows = 150;
      await eventually(() => expect(read).toHaveBeenLastCalledWith("a", 2, 100));
      list.splice(9, 1);
      const shown = () => store.data?.items.map(({ id }) => id);
      return { shown, letGo, now: () => list.slice(0, 150).map(({ id }) => id) };
    }

    it("leaves one out until the change is told of, and the read that follows brings it back", async () => {
      const { shown, letGo, now } = await readWhileOneLeaves();
      letGo();
      await eventually(() => expect(shown()).toHaveLength(150));
      // It moved up to the page that had been read already.
      expect(shown()).not.toContain("row-101");
      await harness.invalidateAll();
      await eventually(() => expect(shown()).toEqual(now()));
      expect(shown()).toContain("row-101");
    });

    it("never shows the read the change was told of in the middle of", async () => {
      const { shown, letGo, now } = await readWhileOneLeaves();
      const before = read.mock.calls.length;
      const again = harness.invalidateAll();
      letGo();
      await again;
      expect(shown()).toEqual(now());
      expect(read).toHaveBeenCalledTimes(before + 2);
    });
  });
});
