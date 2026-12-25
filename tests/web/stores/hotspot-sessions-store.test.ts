import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useHotspotSessionsStore } from "../../../apps/web/src/stores/hotspot-sessions.js";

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
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(harness.count(PATH)).toBe(0);

    store.open(target);
    await vi.waitFor(() => expect(store.sessions.map((item) => item.id)).toEqual(["a"]));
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
    await vi.waitFor(() => expect(store.hasMore).toBe(true));
    await store.loadMore();
    expect([store.pending, store.pageError, store.hasMore]).toEqual(["newer_version", "", true]);
    await store.loadMore();
    expect(store.sessions.map((item) => item.id)).toEqual(["a", "b"]);
    expect(store.pending).toBeUndefined();
  });

  it("asks again while the index is being built, and only while open", async () => {
    pages = { "": [listed([], pending("rebuilding")), listed(["a"])] };
    const store = useHotspotSessionsStore();
    store.open(target);
    await vi.waitFor(() => expect(store.pending).toBe("rebuilding"));
    await vi.waitFor(() => expect(store.sessions).toHaveLength(1), { timeout: 3_000 });
    expect(store.pending).toBeUndefined();

    pages = { "": [listed([], pending("behind"))] };
    store.open({ ...target, path: "src/b.ts" });
    await vi.waitFor(() => expect(store.pending).toBe("behind"));
    store.close();
    const asked = harness.count(PATH);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(harness.count(PATH)).toBe(asked);
  }, 15_000);

  it("says why a list was refused", async () => {
    pages = { "": [{ outcome: "skipped", reason: "此專案已暫停記錄。" }] };
    const store = useHotspotSessionsStore();
    store.open(target);
    await vi.waitFor(() => expect(store.error).toBe("此專案已暫停記錄。"));
    expect(store.sessions).toEqual([]);
  });
});
