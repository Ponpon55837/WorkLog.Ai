import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, watch } from "vue";
import { refresh, startAppRefreshEvents } from "../../../apps/web/src/composables/useAppRefresh.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { useAttentionStore } from "../../../apps/web/src/stores/attention.js";
import { useDashboardStore } from "../../../apps/web/src/stores/dashboard.js";
import { attentionRoute } from "../../../apps/web/src/utils/attention.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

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

/** A list of fictional ids, of which every fifty rows asked for show two; the first so many rows are always one state. */
function listServer(ids: string[]) {
  const server = { ids, fails: false, hold: undefined as Promise<void> | undefined };
  harness.setResponder(async ({ url }) => {
    if (url.pathname !== "/api/attention") return {};
    const shown = Number(url.searchParams.get("rows")) / 25;
    if (shown > 2) await server.hold;
    if (shown > 2 && server.fails) return jsonResponse({ code: "service_unavailable" }, 503);
    const items = server.ids.slice(0, shown);
    return {
      ...page(
        items.map((id) => ({ id })),
        shown < server.ids.length ? "more" : undefined,
      ),
      total: server.ids.length,
    };
  });
  return server;
}

/** The store showing the whole list. */
async function shownInFull() {
  const store = useAttentionStore();
  store.setActive(true);
  await eventually(() => expect(store.hasMore).toBe(true));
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
      rows: "50",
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
      await eventually(() => expect(harness.count("/api/attention")).toBe(2));
      store.kind = "";
      await nextTick();
      expect(store.loaded).toBe(true);
      expect(harness.count("/api/attention")).toBe(2);

      store.setActive(false);
      vi.setSystemTime(Date.now() + 60_000);
      store.setActive(true);
      await eventually(() => expect(harness.count("/api/attention")).toBe(3));
    } finally {
      vi.useRealTimers();
    }
  });
  it("shares the shell count's answer and never claims complete coverage after an error", async () => {
    const dashboard = useDashboardStore();
    await dashboard.loadDashboardData();
    const store = useAttentionStore();
    store.setActive(true);
    await eventually(() => expect(store.loaded).toBe(true));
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
    await eventually(() => expect(store.error).toBeTruthy());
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
  it("asks for one batch more however often it is pressed before the answer", async () => {
    listServer(["a", "b", "c", "d", "e"]);
    const store = useAttentionStore();
    store.setActive(true);
    await eventually(() => expect(store.hasMore).toBe(true));

    await Promise.all([store.loadMore(), store.loadMore()]);

    expect(attentionCalls().map(({ searchParams }) => searchParams.get("rows"))).toEqual(["50", "100"]);
  });
  it("asks for one batch more on request, as the first so many rows of the list and never by cursor", async () => {
    listServer(["a", "b", "c", "d", "e"]);
    const store = await shownInFull();

    expect(attentionCalls().map(({ searchParams }) => Object.fromEntries(searchParams))).toEqual([
      { rows: "50" },
      { rows: "100" },
      { rows: "150" },
    ]);
    expect(store.entries.map(({ id }) => id)).toEqual(["a", "b", "c", "d", "e"]);
    expect([store.hasMore, store.loadingMore, store.shownCount, store.firstCount]).toEqual([false, false, 5, 5]);
  });
  it("names a kind the longer list could not read, with the totals of that list", async () => {
    harness.setResponder(({ url }) => {
      if (url.pathname !== "/api/attention") return {};
      return url.searchParams.get("rows") === "100"
        ? { ...page([{ id: "one" }]), groups: [{ kind: "knowledge", state: "failed" }], total: 1 }
        : {
            ...page([{ id: "one" }], "after-one"),
            groups: [{ kind: "knowledge", state: "complete", total: 2 }],
            total: 2,
          };
    });
    const store = useAttentionStore();
    store.setActive(true);
    await eventually(() => expect(store.hasMore).toBe(true));
    expect(store.hasIncomplete).toBe(false);

    await store.loadMore();

    expect(store.groups).toEqual([{ kind: "knowledge", state: "failed" }]);
    expect(store.hasIncomplete).toBe(true);
    expect(store.listTotal).toBe(1);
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
      // The list on show and the sidebar's count, each once.
      expect(
        attentionCalls()
          .slice(listed)
          .map(({ searchParams }) => searchParams.get("rows")),
      ).toEqual(["150"]);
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
      await eventually(() => expect(store.result).not.toBeNull());
      store.view = "suppressed";
      await eventually(() => expect(harness.count("/api/attention")).toBe(2));
      await eventually(() => expect(store.loading).toBe(false));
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

      await eventually(() => expect(harness.count("/api/attention")).toBe(read + 1));
    } finally {
      stop();
    }
  });

  describe("an update of the list being read", () => {
    const ids = (store: ReturnType<typeof useAttentionStore>) => store.entries.map(({ id }) => id);

    it("reads as many rows as were shown in one request and swaps them in at once", async () => {
      const server = listServer(["a", "b", "c", "d", "e", "f", "g"]);
      const store = useAttentionStore();
      store.setActive(true);
      await eventually(() => expect(store.hasMore).toBe(true));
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

      await eventually(() => expect(ids(store)).toEqual(["a", "b", "c", "e", "f", "g"]));
      stop();
      expect(lengths.every((length) => length === 6)).toBe(true);
      expect(store.result?.total).toBe(6);
      expect(harness.count("/api/attention") - before).toBe(1);
    });

    it("lets go of the rows of the filter before as soon as another is set", async () => {
      listServer(["a", "b", "c"]);
      const store = await shownInFull();
      store.kind = "decision";
      // A view that sets the filter and then reads the list in one go would act on a row that is not of it.
      expect(store.entries).toEqual([]);
    });

    it("starts from the first batch for another filter", async () => {
      listServer(["a", "b", "c", "d", "e"]);
      const store = await shownInFull();

      store.projectId = "p1";

      await eventually(() => expect(ids(store)).toEqual(["a", "b"]));
      await nextTick();
      expect(ids(store)).toEqual(["a", "b"]);
    });

    it("reads the newest when something changes again on the way", async () => {
      const server = listServer(["a", "b", "c", "d", "e"]);
      const store = await shownInFull();
      let release = () => {};
      server.hold = new Promise<void>((resolve) => (release = resolve));
      server.ids = ["a", "b", "d", "e"];
      const reading = harness.invalidateAll();

      server.ids = ["a", "d", "e"];
      const readingAgain = harness.invalidateAll();
      expect(ids(store)).toEqual(["a", "b", "c", "d", "e"]);
      release();
      await Promise.all([reading, readingAgain]);

      await eventually(() => expect(ids(store)).toEqual(["a", "d", "e"]));
    });

    it("keeps loading, and says nothing, while something is written during every read, and ends with the newest", async () => {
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
          () => store.moreError + store.error,
          (error) => errors.push(error),
          { flush: "sync" },
        ),
      ];
      let writes = 0;
      const list = harness.fetchMock.getMockImplementation()!;
      harness.fetchMock.mockImplementation(async (input, init) => {
        const answer = await list(input, init);
        if (writes < 20 && String(input).includes("/api/attention")) {
          writes += 1;
          server.ids = ["a", "b", "c", "d", "e", `f${writes}`];
          void refresh();
        }
        return answer;
      });

      await refresh();

      await eventually(() => expect(ids(store)).toEqual(["a", "b", "c", "d", "e", "f20"]));
      stops.forEach((stop) => stop());
      expect(writes).toBe(20);
      // The answer from before the writes and one after each: all were shown, though the next write was announced by then.
      expect(seen.length).toBe(21);
      expect(errors).toEqual([]);
      expect([store.loadingMore, store.hasMore]).toEqual([false, false]);
    });

    it("keeps what was shown when more cannot be read, and asks for the same rows again when asked", async () => {
      const server = listServer(["a", "b", "c", "d"]);
      const store = useAttentionStore();
      store.setActive(true);
      await eventually(() => expect(store.hasMore).toBe(true));
      server.fails = true;

      await store.loadMore();

      expect(ids(store)).toEqual(["a", "b"]);
      expect([store.moreError !== "", store.error, store.loadingMore, store.hasMore]).toEqual([true, "", false, true]);

      server.fails = false;
      await store.loadMore();
      expect(ids(store)).toEqual(["a", "b", "c", "d"]);
      expect([store.moreError, store.hasMore]).toEqual(["", false]);
      expect(attentionCalls().at(-1)?.searchParams.get("rows")).toBe("100");
    });

    it("keeps the rows and says so when an update cannot be read, and takes it on retry", async () => {
      const server = listServer(["a", "b", "c", "d", "e"]);
      const store = await shownInFull();
      server.fails = true;
      server.ids = ["a", "b", "c", "d"];
      await harness.invalidateAll();

      await eventually(() => expect(store.error).toBeTruthy());
      expect(ids(store)).toEqual(["a", "b", "c", "d", "e"]);

      server.fails = false;
      await store.reload();
      expect(ids(store)).toEqual(["a", "b", "c", "d"]);
      expect(store.error).toBe("");
    });

    it("lists a row written before the next batch was asked for, and none twice", async () => {
      const server = listServer(["b", "c", "d", "e", "f"]);
      const store = useAttentionStore();
      store.setActive(true);
      await eventually(() => expect(store.hasMore).toBe(true));
      server.ids = ["a", "b", "c", "d", "e", "f"];

      await store.loadMore();

      expect(ids(store)).toEqual(["a", "b", "c", "d"]);
      expect(store.result?.total).toBe(6);
      expect([store.moreError, store.loadingMore, store.hasMore]).toEqual(["", false, true]);
    });

    it("reads one batch further when more is asked for on the way", async () => {
      const server = listServer(["a", "b", "c", "d", "e", "f", "g"]);
      const store = useAttentionStore();
      store.setActive(true);
      await eventually(() => expect(store.hasMore).toBe(true));
      await store.loadMore();
      let release = () => {};
      server.hold = new Promise<void>((resolve) => (release = resolve));
      const reading = harness.invalidateAll();

      const asked = store.loadMore();
      expect(store.loadingMore).toBe(true);
      release();
      await Promise.all([reading, asked]);

      expect(ids(store)).toEqual(["a", "b", "c", "d", "e", "f"]);
      expect(store.loadingMore).toBe(false);
    });

    it("reads the batch asked for before the update too", async () => {
      const server = listServer(["a", "b", "c", "d", "e", "f", "g"]);
      const store = useAttentionStore();
      store.setActive(true);
      await eventually(() => expect(store.hasMore).toBe(true));
      await store.loadMore();
      let release = () => {};
      server.hold = new Promise<void>((resolve) => (release = resolve));
      const asked = store.loadMore();
      await nextTick();

      const reading = harness.invalidateAll();
      release();
      await Promise.all([reading, asked]);

      await eventually(() => expect(ids(store)).toEqual(["a", "b", "c", "d", "e", "f"]));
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
    await eventually(() => expect(store.entries).toHaveLength(2));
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
  it("snoozes the reminder about one record, taken by its source in one read", async () => {
    const reminder = { id: "r", kind: "decision", sourceId: "d-60", sourceRevision: "a".repeat(64) };
    let answer: unknown = page([reminder]);
    harness.setResponder(({ method }) =>
      method === "PATCH"
        ? { outcome: "attention_preference", preference: { revision: 1, state: "snoozed" } }
        : typeof answer === "number"
          ? jsonResponse({ code: "internal_error" }, answer)
          : answer,
    );
    const store = useAttentionStore();
    const snooze = async () => {
      harness.calls.length = 0;
      const found = await store.snoozeSource("decision", "p", "d-60").catch((error: Error) => error.message);
      return [found, ...harness.calls.map(({ method, url }) => `${method} ${url.pathname}${url.search}`)];
    };
    const read = "GET /api/attention?projectId=p&kind=decision&sourceId=d-60";
    expect(await snooze()).toEqual([true, read, "PATCH /api/attention/preferences"]);
    // Put away already, or nothing that waits.
    answer = page([]);
    expect(await snooze()).toEqual([false, read]);
    answer = { outcome: "skipped", projectStatus: "paused", reason: "Paused." };
    expect(await snooze()).toEqual([false, read]);
    answer = { outcome: "invalid_cursor", reason: "data_changed" };
    expect(await snooze()).toEqual([t("attention.loadFailed"), read]);
    answer = 500;
    expect((await snooze()).slice(1)).toEqual([read]);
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
    await eventually(() => expect(store.openDecisionRequestAt.get("p1")).toBe("2026-11-02T00:00:00Z"));
    expect(store.openDecisionRequestAt.has("p2")).toBe(false);
    const statuses = harness.calls
      .filter((call) => call.url.pathname === "/api/agent-review-requests")
      .map((call) => call.url.searchParams.get("status"));
    expect(statuses.sort()).toEqual(["pending", "processing"]);
  });
});
