import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, watch } from "vue";
import { refresh, startAppRefreshEvents } from "../../../apps/web/src/composables/useAppRefresh.js";
import { useAttentionStore } from "../../../apps/web/src/stores/attention.js";
import { useDashboardStore } from "../../../apps/web/src/stores/dashboard.js";
import { attentionRoute } from "../../../apps/web/src/utils/attention.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";

let harness: ReturnType<typeof createStoreHarness>;
beforeEach(() => {
  harness = createStoreHarness(({ url }) =>
    url.pathname === "/api/reports"
      ? { outcome: "skipped" }
      : {
          outcome: "attention",
          items: [],
          groups: [{ kind: "knowledge", state: "pending", total: 0 }],
          total: 0,
          suppressedCount: 0,
          completeness: { state: "complete" },
        },
  );
});
afterEach(async () => harness.cleanup());

const attentionCalls = () =>
  harness.calls.map(({ url }) => url).filter(({ pathname }) => pathname === "/api/attention");

/** The App's change stream, stubbed: `change` is the server announcing a write. */
function stubChangeStream() {
  const listeners = new Map<string, () => void>();
  class Stream {
    public static readonly OPEN = 1;
    public readonly readyState = Stream.OPEN;
    public addEventListener(type: string, listener: () => void): void {
      listeners.set(type, listener);
    }
    public close(): void {}
  }
  vi.stubGlobal("EventSource", Stream);
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener() {}, removeEventListener() {} });
  return { change: () => listeners.get("changed")?.() };
}

/**
 * A list of fictional ids served two to a page; a cursor is the id the page ended at, as a keyset is, and the revision
 * it was read at.
 */
function listServer(ids: string[]) {
  const server = { ids, fails: false, hold: undefined as Promise<void> | undefined, revision: 0 };
  harness.setResponder(async ({ url }) => {
    if (url.pathname !== "/api/attention") return {};
    const cursor = url.searchParams.get("cursor");
    if (cursor) await server.hold;
    if (cursor && server.fails) return jsonResponse({ code: "service_unavailable" }, 503);
    const [after, revision] = cursor?.split("@") ?? [];
    if (cursor && Number(revision) !== server.revision) return { outcome: "invalid_cursor", reason: "data_changed" };
    const from = after ? server.ids.filter((id) => id <= after).length : 0;
    const items = server.ids.slice(from, from + 2);
    const next = from + 2 < server.ids.length ? `${items.at(-1)}@${server.revision}` : undefined;
    return {
      ...page(
        items.map((id) => ({ id })),
        next,
      ),
      total: server.ids.length,
    };
  });
  return server;
}

/** The store showing every page of the list. */
async function shownInFull() {
  const store = useAttentionStore();
  store.setActive(true);
  await vi.waitFor(() => expect(store.hasMore).toBe(true));
  while (store.hasMore) await store.loadMore();
  return store;
}

function page(items: Array<{ id: string }>, nextCursor?: string) {
  return {
    outcome: "attention",
    items,
    groups: [],
    total: 1,
    suppressedCount: 0,
    completeness: nextCursor ? { state: "partial", reason: "work_budget", nextCursor } : { state: "complete" },
  };
}

describe("attention view state", () => {
  it("keys every scope and preserves unknown coverage", async () => {
    const store = useAttentionStore();
    store.setActive(true);
    await store.reload();
    expect(store.loaded).toBe(true);
    expect(store.hasIncomplete).toBe(true);
    store.projectId = "p1";
    store.kind = "knowledge";
    store.view = "suppressed";
    await store.reload();
    const query = harness.calls.at(-1)?.url.searchParams;
    expect(Object.fromEntries(query ?? [])).toEqual({
      projectId: "p1",
      kind: "knowledge",
      view: "suppressed",
      limit: "50",
    });
    store.setActive(false);
    store.projectId = "p2";
    const count = harness.calls.length;
    await Promise.resolve();
    expect(harness.calls.length).toBe(count);
  });
  it("asks once for the shell count and the unnarrowed list, and again once that answer is old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const store = useAttentionStore();
      store.setActive(true);
      await useDashboardStore().loadDashboardData();
      expect(store.loaded).toBe(true);
      expect(harness.count("/api/attention")).toBe(1);

      store.kind = "knowledge";
      await vi.waitFor(() => expect(harness.count("/api/attention")).toBe(2));
      store.kind = "";
      await nextTick();
      expect(store.loaded).toBe(true);
      expect(harness.count("/api/attention")).toBe(2);

      store.setActive(false);
      vi.setSystemTime(Date.now() + 60_000);
      store.setActive(true);
      await vi.waitFor(() => expect(harness.count("/api/attention")).toBe(3));
    } finally {
      vi.useRealTimers();
    }
  });
  it("shares the shell count's answer and never claims complete coverage after an error", async () => {
    const dashboard = useDashboardStore();
    await dashboard.loadDashboardData();
    const store = useAttentionStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.loaded).toBe(true));
    expect(harness.count("/api/attention")).toBe(1);
    harness.setResponder(() => jsonResponse({ code: "service_unavailable" }, 503));
    await store.reload();
    expect(store.error).toBeTruthy();
    expect(store.hasIncomplete).toBe(true);
  });
  it("recovers the shell count with the list's retry", async () => {
    harness.setResponder(() => jsonResponse({ code: "service_unavailable" }, 503));
    const dashboard = useDashboardStore();
    await dashboard.loadDashboardData();
    const store = useAttentionStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.error).toBeTruthy());
    expect(dashboard.attentionFailed).toBe(true);

    harness.setResponder(() => ({
      outcome: "attention",
      items: [],
      groups: [],
      total: 1,
      suppressedCount: 0,
      completeness: { state: "complete" },
    }));
    await store.reload();
    expect(store.error).toBe("");
    expect(dashboard.attentionFailed).toBe(false);
    expect(dashboard.attentionCount).toBe(1);
  });
  it("reads the next batch on request and adds it to the list, whose totals stay those of the first page", async () => {
    harness.setResponder(({ url }) => {
      if (url.pathname !== "/api/attention") return {};
      return url.searchParams.has("cursor")
        ? { ...page([{ id: "two" }]), groups: [] }
        : { ...page([{ id: "one" }], "after-one"), total: 2, suppressedCount: 3 };
    });
    const store = useAttentionStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.hasMore).toBe(true));
    expect(harness.count("/api/attention")).toBe(1);

    await store.loadMore();

    expect(attentionCalls().at(-1)?.searchParams.get("cursor")).toBe("after-one");
    expect(store.entries.map(({ id }) => id)).toEqual(["one", "two"]);
    expect(store.hasMore).toBe(false);
    expect(store.result).toMatchObject({ total: 2, suppressedCount: 3 });
  });
  it("names a kind that a later page could not read until a new first page, and keeps the first page's totals", async () => {
    let cursorGroups = [{ kind: "knowledge", state: "failed" }];
    harness.setResponder(({ url }) => {
      if (url.pathname !== "/api/attention") return {};
      return url.searchParams.has("cursor")
        ? { ...page([]), groups: cursorGroups }
        : {
            ...page([{ id: "one" }], "after-one"),
            groups: [{ kind: "knowledge", state: "complete", total: 2 }],
            total: 2,
          };
    });
    const store = useAttentionStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.hasMore).toBe(true));
    expect(store.hasIncomplete).toBe(false);

    await store.loadMore();

    expect(store.groups).toEqual([{ kind: "knowledge", state: "failed", total: 2 }]);
    expect(store.hasIncomplete).toBe(true);
    expect(store.result).toMatchObject({ total: 2, groups: [{ state: "complete" }] });

    cursorGroups = [];
    store.projectId = "p1";
    await vi.waitFor(() => expect(store.hasMore).toBe(true));
    expect(store.hasIncomplete).toBe(false);
  });
  it("reads on by itself while a page lists nothing and has a next one, and stops at the first that lists something", async () => {
    const next: Record<string, unknown> = {
      none: page([], "a"),
      a: page([], "b"),
      b: page([{ id: "found" }], "c"),
      c: page([{ id: "unasked" }]),
    };
    harness.setResponder(({ url }) =>
      url.pathname === "/api/attention" ? next[url.searchParams.get("cursor") ?? "none"] : {},
    );
    const store = useAttentionStore();
    await store.loadOverview();
    expect(store.readingOn).toBe(true);
    // Nobody looks at the list yet: the count is all the sidebar needs.
    expect(harness.count("/api/attention")).toBe(1);

    store.setActive(true);

    await vi.waitFor(() => expect(store.entries.map(({ id }) => id)).toEqual(["found"]));
    await nextTick();
    expect(store.readingOn).toBe(false);
    expect(harness.count("/api/attention")).toBe(3);
  });
  it("does not read on for a list that the first page says holds nothing", async () => {
    harness.setResponder(({ url }) =>
      url.pathname !== "/api/attention"
        ? {}
        : url.searchParams.has("cursor")
          ? page([])
          : { ...page([], "a"), total: 0, suppressedCount: 5 },
    );
    const store = useAttentionStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.loaded).toBe(true));
    await nextTick();

    expect(store.readingOn).toBe(false);
    expect(harness.count("/api/attention")).toBe(1);

    store.view = "suppressed";

    // What is put away is another list, with another total: it is read on to.
    await vi.waitFor(() => expect(harness.count("/api/attention")).toBe(3));
    expect(store.listTotal).toBe(5);
  });
  it("does not read on by itself after a page that failed, and does when asked", async () => {
    let fails = true;
    harness.setResponder(({ url }) => {
      if (url.pathname !== "/api/attention") return {};
      if (!url.searchParams.has("cursor")) return page([], "a");
      return fails ? jsonResponse({ code: "service_unavailable" }, 503) : page([{ id: "found" }]);
    });
    const store = useAttentionStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.moreError).toBeTruthy());
    await nextTick();
    expect(harness.count("/api/attention")).toBe(2);
    expect(store.readingOn).toBe(false);

    fails = false;
    await store.loadMore();
    expect(store.entries.map(({ id }) => id)).toEqual(["found"]);
  });
  it("reads the list once per save, on the change the server announces", async () => {
    const stream = stubChangeStream();
    const server = listServer(["a", "b", "c", "d", "e"]);
    const stop = startAppRefreshEvents();
    try {
      const store = await shownInFull();
      const listed = harness.count("/api/attention");
      const list = harness.fetchMock.getMockImplementation()!;
      harness.fetchMock.mockImplementation(async (input, init) => {
        if (init?.method !== "PATCH") return list(input, init);
        server.ids = ["a", "b", "d", "e"];
        setTimeout(() => stream.change(), 20);
        return jsonResponse({ outcome: "attention_preference", preference: { revision: 1, state: "hidden" } });
      });

      await store.setPreference({
        projectId: "p",
        kind: "decision",
        sourceId: "c",
        sourceRevision: "a".repeat(64),
        expectedRevision: 0,
        action: "hide",
      });

      expect(store.entries.map(({ id }) => id)).toEqual(["a", "b", "d", "e"]);
      expect(harness.count("/api/attention") - listed).toBe(2);
    } finally {
      stop();
    }
  });

  it("reads a view shown before the save again, however early the change is announced", async () => {
    const stream = stubChangeStream();
    harness.setResponder(({ url, method }) => {
      if (method !== "PATCH") return url.pathname === "/api/attention" ? page([{ id: "a" }]) : {};
      // Announced before the save's own answer is handled.
      stream.change();
      return { outcome: "attention_preference", preference: { revision: 1, state: "hidden" } };
    });
    const stop = startAppRefreshEvents();
    try {
      const store = useAttentionStore();
      store.setActive(true);
      store.projectId = "p";
      await vi.waitFor(() => expect(store.result).not.toBeNull());
      store.view = "suppressed";
      await vi.waitFor(() => expect(harness.count("/api/attention")).toBe(2));
      await vi.waitFor(() => expect(store.loading).toBe(false));
      store.view = "visible";
      await nextTick();

      await store.setPreference({
        projectId: "p",
        kind: "decision",
        sourceId: "a",
        sourceRevision: "a".repeat(64),
        expectedRevision: 0,
        action: "hide",
      });
      const read = harness.count("/api/attention");
      store.view = "suppressed";

      await vi.waitFor(() => expect(harness.count("/api/attention")).toBe(read + 1));
    } finally {
      stop();
    }
  });

  describe("an update of the list being read", () => {
    const ids = (store: ReturnType<typeof useAttentionStore>) => store.entries.map(({ id }) => id);

    it("reads back as much as was shown and swaps it in at once", async () => {
      const server = listServer(["a", "b", "c", "d", "e", "f", "g"]);
      const store = useAttentionStore();
      store.setActive(true);
      await vi.waitFor(() => expect(store.hasMore).toBe(true));
      await store.loadMore();
      await store.loadMore();
      expect(ids(store)).toEqual(["a", "b", "c", "d", "e", "f"]);
      const lengths: number[] = [];
      const stop = watch(
        () => store.entries.length,
        (length) => lengths.push(length),
        { flush: "sync" },
      );
      const before = harness.count("/api/attention");

      server.ids = ["a", "b", "c", "e", "f", "g"];
      await harness.invalidateAll();

      await vi.waitFor(() => expect(ids(store)).toEqual(["a", "b", "c", "e", "f", "g"]));
      stop();
      expect(lengths.every((length) => length === 6)).toBe(true);
      expect(store.result?.total).toBe(6);
      expect(harness.count("/api/attention") - before).toBe(3);
    });

    it("lets go of the rows of the filter before as soon as another is set", async () => {
      listServer(["a", "b", "c"]);
      const store = await shownInFull();
      store.kind = "decision";
      // A view that sets the filter and then reads the list in one go would act on a row that is not of it.
      expect(store.entries).toEqual([]);
    });

    it("starts from the first page for another filter", async () => {
      listServer(["a", "b", "c", "d", "e"]);
      const store = await shownInFull();

      store.projectId = "p1";

      await vi.waitFor(() => expect(ids(store)).toEqual(["a", "b"]));
      await nextTick();
      expect(ids(store)).toEqual(["a", "b"]);
    });

    it("reads the newest when something changes again on the way", async () => {
      const server = listServer(["a", "b", "c", "d", "e"]);
      const store = await shownInFull();
      let release = () => {};
      server.hold = new Promise<void>((resolve) => (release = resolve));
      server.ids = ["a", "b", "d", "e"];
      await harness.invalidateAll();

      server.ids = ["a", "d", "e"];
      await harness.invalidateAll();
      expect(ids(store)).toEqual(["a", "b", "c", "d", "e"]);
      release();

      await vi.waitFor(() => expect(ids(store)).toEqual(["a", "d", "e"]));
    });

    it("keeps what was shown, and says nothing, while writes refuse its pages, and catches up once they stop", async () => {
      const server = listServer(["a", "b", "c", "d", "e"]);
      const store = await shownInFull();
      const seen: string[][] = [];
      const errors: string[] = [];
      const stops = [
        watch(
          () => ids(store),
          (shown) => seen.push(shown),
          { flush: "sync" },
        ),
        watch(
          () => store.moreError,
          (error) => errors.push(error),
          { flush: "sync" },
        ),
      ];
      let writes = 0;
      const list = harness.fetchMock.getMockImplementation()!;
      // A write lands between the first page and each page after it, and is announced.
      harness.fetchMock.mockImplementation((input, init) => {
        if (writes < 20 && String(input).includes("cursor=")) {
          writes += 1;
          server.revision += 1;
          server.ids = ["a", "b", "c", "d", "e", `f${writes}`];
          void refresh();
        }
        return list(input, init);
      });

      await refresh();

      await vi.waitFor(() => expect(ids(store)).toEqual(["a", "b", "c", "d", "e", "f20"]));
      stops.forEach((stop) => stop());
      expect(writes).toBe(20);
      expect(seen.every((shown) => shown.length >= 5)).toBe(true);
      expect(errors).toEqual([]);
      expect([store.moreError, store.loadingMore, store.hasMore]).toEqual(["", false, false]);
    });

    it("keeps what was shown when reading back fails, and reads back again when asked", async () => {
      const server = listServer(["a", "b", "c", "d", "e"]);
      const store = await shownInFull();
      server.fails = true;
      server.ids = ["a", "b", "c", "d"];
      await harness.invalidateAll();

      await vi.waitFor(() => expect(store.moreError).toBeTruthy());
      expect(ids(store)).toEqual(["a", "b", "c", "d", "e"]);
      expect(store.hasMore).toBe(true);

      server.fails = false;
      await store.loadMore();
      expect(ids(store)).toEqual(["a", "b", "c", "d"]);
      expect(store.moreError).toBe("");
      expect(store.hasMore).toBe(false);
    });

    it("is read by the next page itself when that is refused for data that changed", async () => {
      const server = listServer(["b", "c", "d", "e", "f"]);
      const store = useAttentionStore();
      store.setActive(true);
      await vi.waitFor(() => expect(store.hasMore).toBe(true));
      const before = harness.count("/api/attention");
      server.ids = ["a", "b", "c", "d", "e", "f"];
      server.revision = 1;

      await store.loadMore();

      // The row written meanwhile is on top, and none is listed twice.
      expect(ids(store)).toEqual(["a", "b", "c", "d"]);
      expect(store.result?.total).toBe(6);
      expect([store.moreError, store.loadingMore, store.hasMore]).toEqual(["", false, true]);
      // The page refused, the first page, the page asked for.
      expect(harness.count("/api/attention") - before).toBe(3);
    });

    it("keeps what was shown when the page is refused and the first page cannot be read, until asked again", async () => {
      const server = listServer(["a", "b", "c", "d", "e"]);
      const store = useAttentionStore();
      store.setActive(true);
      await vi.waitFor(() => expect(store.hasMore).toBe(true));
      server.revision = 1;
      const list = harness.fetchMock.getMockImplementation()!;
      harness.fetchMock.mockImplementation(async (input, init) =>
        String(input instanceof Request ? input.url : input).includes("cursor=")
          ? list(input, init)
          : jsonResponse({ code: "service_unavailable" }, 503),
      );

      await store.loadMore();

      expect(ids(store)).toEqual(["a", "b"]);
      expect(store.moreError).toBeTruthy();
      expect([store.loadingMore, store.hasMore]).toEqual([false, true]);

      harness.fetchMock.mockImplementation(list);
      await store.loadMore();
      expect(ids(store)).toEqual(["a", "b", "c", "d"]);
      expect(store.moreError).toBe("");
    });

    it("reads one page further when more is asked for on the way", async () => {
      const server = listServer(["a", "b", "c", "d", "e", "f", "g"]);
      const store = useAttentionStore();
      store.setActive(true);
      await vi.waitFor(() => expect(store.hasMore).toBe(true));
      await store.loadMore();
      let release = () => {};
      server.hold = new Promise<void>((resolve) => (release = resolve));
      await harness.invalidateAll();

      const asked = store.loadMore();
      expect(store.loadingMore).toBe(true);
      release();
      await asked;

      expect(ids(store)).toEqual(["a", "b", "c", "d", "e", "f"]);
      expect(store.loadingMore).toBe(false);
    });

    it("reads the page asked for before the update too", async () => {
      const server = listServer(["a", "b", "c", "d", "e", "f", "g"]);
      const store = useAttentionStore();
      store.setActive(true);
      await vi.waitFor(() => expect(store.hasMore).toBe(true));
      await store.loadMore();
      let release = () => {};
      server.hold = new Promise<void>((resolve) => (release = resolve));
      const asked = store.loadMore();
      await nextTick();

      await harness.invalidateAll();
      release();
      await asked;

      await vi.waitFor(() => expect(ids(store)).toEqual(["a", "b", "c", "d", "e", "f"]));
      expect(store.loadingMore).toBe(false);
    });
  });
  it("maps exact cleanup and custom-report scopes only to application routes", () => {
    const base = {
      id: "item",
      sourceId: "request",
      title: "Fictional",
      reason: "review" as const,
      updatedAt: "2026-09-01T00:00:00Z",
      sourceRevision: "revision",
      projectId: "p1",
    };
    expect(
      attentionRoute({
        ...base,
        kind: "synthesis",
        target: { kind: "synthesis", sourceId: "request", period: "custom", from: "2026-09-01", to: "2026-09-03" },
      }),
    ).toMatchObject({ name: "reports", query: { from: "2026-09-01", to: "2026-09-03", period: "custom" } });
  });
  it("counts the reminders of a group, not its row", async () => {
    const group = { id: "decision:pending:p", kind: "decision", count: 200, preview: [{ id: "one" }] };
    harness.setResponder(({ url }) =>
      url.pathname === "/api/attention" ? { ...page([group, { id: "two" }]), total: 201 } : {},
    );
    const store = useAttentionStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.entries).toHaveLength(2));
    expect([store.shownCount, store.listTotal]).toEqual([201, 201]);
  });
  it("refreshes display intent without resolving a source and rejects stale writes", async () => {
    harness.setResponder(({ method }) =>
      method === "PATCH"
        ? { outcome: "attention_preference", preference: { revision: 1, state: "hidden" } }
        : {
            outcome: "attention",
            items: [],
            groups: [],
            total: 1,
            suppressedCount: 1,
            completeness: { state: "complete" },
          },
    );
    const store = useAttentionStore();
    store.setActive(true);
    await store.reload();
    const input = {
      projectId: "p",
      kind: "decision" as const,
      sourceId: "source",
      sourceRevision: "a".repeat(64),
      expectedRevision: 0,
      action: "hide" as const,
    };
    await expect(store.setPreference(input)).resolves.toBeUndefined();
    expect(store.result?.total).toBe(1);
    expect(harness.calls.find((call) => call.method === "PATCH")?.url.pathname).toBe("/api/attention/preferences");
    harness.setResponder(() => jsonResponse({ code: "conflict", error: "Changed source" }, 409));
    await expect(store.setPreference(input)).rejects.toMatchObject({ status: 409 });
    expect(store.saving).toBe(false);
    expect(store.result?.total).toBe(1);
  });
  it("remembers when each project's newest open Agent request with decisions was made", async () => {
    const request = (projectId: string, requestedAt: string, decisionCount: number) => ({
      id: `${projectId}-${requestedAt}`,
      projectId,
      status: "pending",
      requestedAt,
      decisionCount,
    });
    harness.setResponder(({ url }) =>
      url.pathname === "/api/agent-review-requests"
        ? {
            outcome: "agent_review_requests",
            requests:
              url.searchParams.get("status") === "pending"
                ? [request("p1", "2026-11-01T00:00:00Z", 2), request("p2", "2026-11-01T00:00:00Z", 0)]
                : [request("p1", "2026-11-02T00:00:00Z", 1)],
          }
        : {
            outcome: "attention",
            items: [],
            groups: [],
            total: 0,
            suppressedCount: 0,
            completeness: { state: "complete" },
          },
    );
    const store = useAttentionStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.openDecisionRequestAt.get("p1")).toBe("2026-11-02T00:00:00Z"));
    expect(store.openDecisionRequestAt.has("p2")).toBe(false);
    const statuses = harness.calls
      .filter((call) => call.url.pathname === "/api/agent-review-requests")
      .map((call) => call.url.searchParams.get("status"));
    expect(statuses.sort()).toEqual(["pending", "processing"]);
  });
});
