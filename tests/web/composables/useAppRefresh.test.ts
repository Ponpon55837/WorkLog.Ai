import { useQueryCache } from "@pinia/colada";
import { getActivePinia } from "pinia";
import { nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENT_STREAM_RETRY_SECONDS } from "../../../packages/core/src/index.js";
import { invalidateActiveQueries, startAppRefreshEvents } from "../../../apps/web/src/composables/useAppRefresh.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";
import { useRelatedWorkStore } from "../../../apps/web/src/stores/related-work.js";
import { updateApiConnection, useApiConnection } from "../../../apps/web/src/composables/useApiConnection.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { letPass } from "../../helpers/waits.js";

class EventSourceMock {
  public static readonly CONNECTING = 0;
  public static readonly OPEN = 1;
  public static readonly CLOSED = 2;
  public static instance: EventSourceMock | undefined;
  public static opened = 0;
  public readyState = EventSourceMock.CONNECTING;
  public readonly listeners = new Map<string, EventListener[]>();

  public constructor() {
    EventSourceMock.instance = this;
    EventSourceMock.opened += 1;
  }

  public addEventListener(name: string, listener: EventListener): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }

  public emit(name: string): void {
    this.listeners.get(name)?.forEach((listener) => listener(new Event(name)));
  }

  public open(): void {
    this.readyState = EventSourceMock.OPEN;
    this.emit("open");
  }

  /** What a browser does with an answer that is no event stream (a 503, or a proxy's 500): it never tries again. */
  public refuse(): void {
    this.readyState = EventSourceMock.CLOSED;
    this.emit("error");
  }

  public close(): void {
    this.readyState = EventSourceMock.CLOSED;
  }
}

const RETRY_MS = EVENT_STREAM_RETRY_SECONDS * 1_000;

let cleanup: (() => Promise<void>) | undefined;
let stopRefreshEvents: (() => void) | undefined;

afterEach(async () => {
  stopRefreshEvents?.();
  stopRefreshEvents = undefined;
  updateApiConnection(true);
  await cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function startRefreshEventsHarness() {
  EventSourceMock.opened = 0;
  const harness = createStoreHarness();
  cleanup = harness.cleanup;
  vi.stubGlobal("EventSource", EventSourceMock as unknown as typeof EventSource);
  vi.stubGlobal("document", {
    visibilityState: "visible",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  const pinia = getActivePinia();
  if (!pinia) throw new Error("The test did not activate its Pinia instance.");
  const invalidateQueries = vi.spyOn(useQueryCache(pinia), "invalidateQueries");
  stopRefreshEvents = startAppRefreshEvents();
  return invalidateQueries;
}

function setVisibility(visibilityState: "visible" | "hidden"): void {
  const page = document as unknown as { visibilityState: string; addEventListener: ReturnType<typeof vi.fn> };
  page.visibilityState = visibilityState;
  const [, onVisibilityChange] = page.addEventListener.mock.calls.find(([name]) => name === "visibilitychange")!;
  onVisibilityChange();
}

describe("App refresh SSE events", () => {
  it("invalidates only Agent read queries for the audit event and all active queries for changed", () => {
    const invalidateQueries = startRefreshEventsHarness();

    EventSourceMock.instance?.emit("agent-reads-changed");
    expect(invalidateQueries).toHaveBeenCalledOnce();
    expect(invalidateQueries).toHaveBeenNthCalledWith(1, { key: queryKeys.agentReads.all });

    EventSourceMock.instance?.emit("changed");
    expect(invalidateQueries).toHaveBeenNthCalledWith(2);
  });

  it("invalidates active queries after the API reconnects", async () => {
    const invalidateQueries = startRefreshEventsHarness();

    EventSourceMock.instance?.emit("error");
    await nextTick();
    EventSourceMock.instance?.emit("open");
    await nextTick();

    expect(invalidateQueries).toHaveBeenCalledOnce();
    expect(invalidateQueries).toHaveBeenCalledWith();
  });
});

describe("one read that cannot reach the API while the others do", () => {
  /** Two active reads; the project list never reaches the API, the related work always does. */
  async function startWithUnreachableProjects() {
    const harness = createStoreHarness(async ({ url }) => {
      // An answer that takes no time would leave an endless round no place to stop at.
      await letPass(1, "an answer that takes no time would leave an endless round no place to stop at");
      if (url.pathname === "/api/projects") throw new TypeError("Fictional network failure");
      return { outcome: "related_work", sessionId: "s1", coverage: { partial: false } };
    });
    cleanup = harness.cleanup;
    vi.stubGlobal("EventSource", EventSourceMock as unknown as typeof EventSource);
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    stopRefreshEvents = startAppRefreshEvents();
    useRelatedWorkStore().setSource("s1");
    await useProjectsStore()
      .loadProjects()
      .catch(() => undefined);
    return harness;
  }

  it.each([
    ["open", () => EventSourceMock.instance!.open()],
    ["given up", () => EventSourceMock.instance!.refuse()],
  ])("does not ask everything again without end while the stream is %s", async (_state, enter) => {
    const harness = await startWithUnreachableProjects();
    enter();
    harness.calls.length = 0;
    EventSourceMock.instance!.emit("changed");
    await letPass(200, "an endless round would have asked far more often");
    // Once for the change, once more for an outage of the stream, and the unreachable one for each of the two.
    expect(harness.calls.length).toBeLessThanOrEqual(6);
    expect(useProjectsStore().initialDataFailed).toBe(true);
    expect(useRelatedWorkStore().data?.sessionId).toBe("s1");
  });

  it("is asked again, alone, by the next answer that arrives", async () => {
    const harness = await startWithUnreachableProjects();
    EventSourceMock.instance!.open();
    await nextTick();
    harness.setResponder(() => []);
    harness.calls.length = 0;
    updateApiConnection(false);
    await nextTick();
    updateApiConnection(true);
    await vi.waitFor(() => expect(harness.count("/api/projects")).toBe(1));
    expect(harness.calls).toHaveLength(1);
  });
});

describe("an outage of the whole API during which the data changed", () => {
  async function startBeforeOutage() {
    const api = { down: false, changed: false };
    const harness = createStoreHarness(() => {
      if (api.down) throw new TypeError("Fictional network failure");
      return { outcome: "related_work", sessionId: "s1", coverage: { partial: api.changed } };
    });
    cleanup = harness.cleanup;
    vi.stubGlobal("EventSource", EventSourceMock as unknown as typeof EventSource);
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    stopRefreshEvents = startAppRefreshEvents();
    EventSourceMock.instance!.open();
    const related = useRelatedWorkStore();
    related.setSource("s1");
    await vi.waitFor(() => expect(related.data?.coverage.partial).toBe(false));
    harness.calls.length = 0;
    return { api, harness, related };
  }

  it("shows the changed data once the stream is back, asked for once", async () => {
    const { api, harness, related } = await startBeforeOutage();
    Object.assign(api, { down: true, changed: true });
    EventSourceMock.instance!.emit("error");
    await nextTick();
    expect(harness.calls).toHaveLength(0);
    api.down = false;
    EventSourceMock.instance!.open();
    await vi.waitFor(() => expect(related.data?.coverage.partial).toBe(true));
    expect(harness.calls).toHaveLength(1);
  });

  it("shows the changed data when a read failed in the outage and another answer ends it first", async () => {
    const { api, related } = await startBeforeOutage();
    Object.assign(api, { down: true, changed: true });
    await invalidateActiveQueries().catch(() => undefined);
    EventSourceMock.instance!.emit("error");
    await nextTick();
    api.down = false;
    updateApiConnection(true);
    await vi.waitFor(() => expect(related.data?.coverage.partial).toBe(true));
  });

  it.each(["before the page was hidden", "while the page was hidden"])(
    "shows the changed data to a page shown again after an outage that began %s",
    async (began) => {
      const { api, related } = await startBeforeOutage();
      if (began === "before the page was hidden") EventSourceMock.instance!.emit("error");
      await nextTick();
      setVisibility("hidden");
      api.changed = true;
      updateApiConnection(true);
      await nextTick();
      expect(related.data?.coverage.partial).toBe(false);
      setVisibility("visible");
      EventSourceMock.instance!.open();
      await vi.waitFor(() => expect(related.data?.coverage.partial).toBe(true));
    },
  );
});

describe("an event stream the browser has given up", () => {
  it("is opened again after the wait the server asks for, and every active query is asked once", async () => {
    vi.useFakeTimers();
    const invalidateQueries = startRefreshEventsHarness();
    EventSourceMock.instance!.open();
    EventSourceMock.instance!.refuse();
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
    expect(EventSourceMock.opened).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(EventSourceMock.opened).toBe(2);
    expect(invalidateQueries).not.toHaveBeenCalled();
    EventSourceMock.instance!.open();
    await nextTick();
    expect(invalidateQueries).toHaveBeenCalledOnce();

    EventSourceMock.instance!.emit("changed");
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10 * RETRY_MS);
    expect(EventSourceMock.opened).toBe(2);
  });

  it("asks once on the reconnect too when an API answer had ended the offline notice before it", async () => {
    vi.useFakeTimers();
    const invalidateQueries = startRefreshEventsHarness();
    EventSourceMock.instance!.refuse();
    await nextTick();
    updateApiConnection(true);
    await nextTick();
    expect(invalidateQueries).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    EventSourceMock.instance!.open();
    await nextTick();
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
  });

  it("asks everything on a reconnect that ends a second offline notice of the same outage", async () => {
    vi.useFakeTimers();
    const invalidateQueries = startRefreshEventsHarness();
    EventSourceMock.instance!.refuse();
    for (const online of [true, false]) {
      await nextTick();
      updateApiConnection(online);
    }
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    invalidateQueries.mockClear();
    EventSourceMock.instance!.open();
    await nextTick();
    expect(invalidateQueries.mock.calls).toEqual([[]]);
  });

  it("says the API is offline at the first failure and not again at the retries", async () => {
    vi.useFakeTimers();
    const invalidateQueries = startRefreshEventsHarness();
    const { isApiOffline } = useApiConnection();
    EventSourceMock.instance!.refuse();
    expect(isApiOffline.value).toBe(true);
    await nextTick();
    updateApiConnection(true);
    await nextTick();
    for (let retry = 0; retry < 3; retry += 1) {
      await vi.advanceTimersByTimeAsync(RETRY_MS);
      EventSourceMock.instance!.refuse();
      expect(isApiOffline.value).toBe(false);
    }
    expect(EventSourceMock.opened).toBe(4);
    expect(invalidateQueries).toHaveBeenCalledOnce();
  });

  it("leaves a stream the browser itself is reconnecting alone", async () => {
    vi.useFakeTimers();
    startRefreshEventsHarness();
    EventSourceMock.instance!.emit("error");
    await vi.advanceTimersByTimeAsync(10 * RETRY_MS);
    expect(EventSourceMock.opened).toBe(1);
  });

  it("is not opened while the page is hidden, and once when it is shown again", async () => {
    vi.useFakeTimers();
    const invalidateQueries = startRefreshEventsHarness();
    EventSourceMock.instance!.refuse();
    setVisibility("hidden");
    await vi.advanceTimersByTimeAsync(10 * RETRY_MS);
    expect(EventSourceMock.opened).toBe(1);
    setVisibility("visible");
    expect(invalidateQueries).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10 * RETRY_MS);
    expect(EventSourceMock.opened).toBe(2);
  });

  it("is not opened after the refresh was stopped", async () => {
    vi.useFakeTimers();
    startRefreshEventsHarness();
    EventSourceMock.instance!.refuse();
    stopRefreshEvents!();
    await vi.advanceTimersByTimeAsync(10 * RETRY_MS);
    expect(EventSourceMock.opened).toBe(1);
  });
});

describe("App refresh button", () => {
  it("rejects with the failure of a read it asked again, and resolves when every read answers", async () => {
    let fail = false;
    const harness = createStoreHarness(() => (fail ? jsonResponse({ error: "Fictional outage" }, 503) : []));
    cleanup = harness.cleanup;
    await useProjectsStore().loadProjects();

    await expect(invalidateActiveQueries()).resolves.not.toThrow();

    fail = true;
    await expect(invalidateActiveQueries()).rejects.toThrow("Fictional outage");
  });

  it("asks again a question whose first answer is still on its way, and shows the later answer", async () => {
    const answers: ((partial: boolean) => void)[] = [];
    const harness = createStoreHarness(
      () =>
        new Promise((resolve) => {
          answers.push((partial) => resolve({ outcome: "related_work", sessionId: "s1", coverage: { partial } }));
        }),
    );
    cleanup = harness.cleanup;
    const related = useRelatedWorkStore();
    related.setSource("s1");
    await vi.waitFor(() => expect(answers).toHaveLength(1));

    const refreshed = invalidateActiveQueries();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!(false);
    answers[0]!(true);
    await refreshed;
    expect(related.data?.coverage.partial).toBe(false);
  });
});
