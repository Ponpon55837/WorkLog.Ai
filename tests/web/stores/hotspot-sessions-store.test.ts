import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { useHotspotSessionsStore } from "../../../apps/web/src/stores/hotspot-sessions.js";
import { letPass } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

const PATH = "/api/insights/hotspots/sessions";
let harness: ReturnType<typeof createStoreHarness>;
/** Answers by cursor; "" is the first page. */
let pages: Record<string, unknown[]> = {};

const session = (id: string) => ({ id, title: id, completedAt: "2030-06-01T00:00:00.000Z" });
const listed = (ids: string[], completeness: object = { state: "complete" }) => ({
  outcome: "hotspot_sessions",
  items: ids.map(session),
  completeness,
});
const more = (nextCursor: string) => ({ state: "partial", reason: "page_limit", nextCursor });
const pending = (reason: string, nextCursor?: string) => ({
  state: "pending",
  projection: "session_paths",
  reason,
  ...(nextCursor ? { nextCursor } : {}),
});

function responder({ url }: StoreRequest): unknown {
  const answers = pages[url.searchParams.get("cursor") ?? ""]!;
  return answers.length > 1 ? answers.shift() : answers[0];
}

const target = {
  projectId: "p1",
  projectName: "Orchard",
  path: "src/a.ts",
  sessionCount: 3,
  from: "2030-04-02",
  timeZone: "Asia/Taipei",
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2030, 5, 30, 12));
  pages = {};
  harness = createStoreHarness(responder);
});

afterEach(async () => {
  useHotspotSessionsStore().close();
  vi.useRealTimers();
  await harness.cleanup();
});

describe("hotspot Sessions store", () => {
  it("reads nothing until opened, then pages with the dates it was opened with", async () => {
    pages = { "": [listed(["a"], more("c1"))], c1: [listed(["b"], more("c2"))], c2: [listed(["c"])] };
    const store = useHotspotSessionsStore();
    await letPass(50, "nothing signals that a request was not made");
    expect(harness.count(PATH)).toBe(0);

    store.open(target);
    await eventually(() => expect(store.sessions.map((item) => item.id)).toEqual(["a"]));
    // Days later the list is still of the same dates.
    vi.setSystemTime(new Date(2030, 6, 9, 12));
    await store.loadMore();
    await store.loadMore();
    expect(store.sessions.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(store.hasMore).toBe(false);
    for (const call of harness.calls) {
      expect([call.url.searchParams.get("from"), call.url.searchParams.get("timeZone")]).toEqual([
        "2030-04-02",
        "Asia/Taipei",
      ]);
    }
  });

  it("keeps the cursor of a page the index could not be read for", async () => {
    pages = { "": [listed(["a"], more("c1"))], c1: [listed([], pending("newer_version", "c1")), listed(["b"])] };
    const store = useHotspotSessionsStore();
    store.open(target);
    await eventually(() => expect(store.hasMore).toBe(true));
    await store.loadMore();
    expect([store.pending, store.pageError, store.hasMore]).toEqual(["newer_version", "", true]);
    await store.loadMore();
    expect(store.sessions.map((item) => item.id)).toEqual(["a", "b"]);
    expect(store.pending).toBeUndefined();
  });

  it("asks again on the server's change event only, and only while open", async () => {
    pages = { "": [listed([], pending("rebuilding")), listed(["a"])] };
    const store = useHotspotSessionsStore();
    store.open(target);
    await eventually(() => expect(store.pending).toBe("rebuilding"));
    await letPass(2_500, "longer than any timer the store could ask again by");
    expect(harness.count(PATH)).toBe(1);
    await harness.invalidateAll();
    await eventually(() => expect(store.sessions).toHaveLength(1));
    expect(store.pending).toBeUndefined();

    pages = { "": [listed([], pending("behind"))] };
    store.open({ ...target, path: "src/b.ts" });
    await eventually(() => expect(store.pending).toBe("behind"));
    store.close();
    const asked = harness.count(PATH);
    await harness.invalidateAll();
    expect(harness.count(PATH)).toBe(asked);
  }, 10_000);

  it("forgets that a later page was behind once the list was read again, and keeps its length", async () => {
    pages = { "": [listed(["a"], more("c1"))], c1: [listed(["b"], pending("behind")), listed(["b"])] };
    const store = useHotspotSessionsStore();
    store.open(target);
    await eventually(() => expect(store.hasMore).toBe(true));
    await store.loadMore();
    expect([store.pending, store.sessions.length]).toEqual(["behind", 2]);
    for (let event = 0; event < 3; event += 1) {
      await harness.invalidateAll();
      await eventually(() => expect(store.pending).toBeUndefined());
      await eventually(() => expect(store.loadingMore).toBe(false));
      expect(store.sessions.map((item) => item.id)).toEqual(["a", "b"]);
    }
  });

  it("does not show a later page's answer under a first page that came while it was read", async () => {
    const later: ((result: unknown) => void)[] = [];
    pages = { "": [listed(["a"], more("c1"))] };
    harness.setResponder((request) =>
      request.url.searchParams.has("cursor") ? new Promise((resolve) => later.push(resolve)) : responder(request),
    );
    const store = useHotspotSessionsStore();
    store.open(target);
    await eventually(() => expect(store.hasMore).toBe(true));
    const reading = store.loadMore();
    await eventually(() => expect(later).toHaveLength(1));
    store.reload();
    // The page asked for meanwhile is asked for again from the new first page.
    await eventually(() => expect(later).toHaveLength(2));
    later[0]!(listed(["b"], pending("behind")));
    await letPass(20, "the answer that came too late would have been applied");
    expect([store.pending, store.sessions.length]).toEqual([undefined, 1]);
    later[1]!(listed(["c"]));
    await reading;
    expect(store.sessions.map((item) => item.id)).toEqual(["a", "c"]);
    expect(store.pending).toBeUndefined();
  });

  it("shows only the failure when the repeated read fails", async () => {
    pages = { "": [listed(["a"], pending("behind"))] };
    const store = useHotspotSessionsStore();
    store.open(target);
    await eventually(() => expect(store.pending).toBe("behind"));
    harness.setResponder(() => jsonResponse({ error: "Fictional outage" }, 503));
    await harness.invalidateAll();
    await eventually(() => expect(store.error).not.toBe(""));
    expect(store.pending).toBeUndefined();
  });

  it("says why a list was refused", async () => {
    pages = { "": [{ outcome: "skipped", reason: "此專案已暫停記錄。" }] };
    const store = useHotspotSessionsStore();
    store.open(target);
    await eventually(() => expect(store.error).toBe("此專案已暫停記錄。"));
    expect(store.sessions).toEqual([]);
  });

  it("shows a new first page only with the pages after it, so no Session is listed twice meanwhile", async () => {
    pages = { "": [listed(["b", "c"], more("c1"))], c1: [listed(["d"])] };
    const store = useHotspotSessionsStore();
    store.open(target);
    await eventually(() => expect(store.sessions).toHaveLength(2));
    await store.loadMore();
    const ids = () => store.sessions.map((item) => item.id);
    expect(ids()).toEqual(["b", "c", "d"]);

    // A Session was added at the top: what ended the first page now starts the next one.
    pages = { "": [listed(["a", "b"], more("c2"))], c2: [listed(["c", "d"])] };
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    harness.setResponder(async (request) => {
      if (request.url.searchParams.get("cursor")) await held;
      return responder(request);
    });
    store.reload();
    await eventually(() => expect(harness.count(PATH)).toBe(4));
    expect(ids()).toEqual(["b", "c", "d"]);
    release();
    await eventually(() => expect(ids()).toEqual(["a", "b", "c", "d"]));
  });
});
