// #632: previous and next of a Session opened from the Sessions list cross its pages.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { letPass } from "../../helpers/waits.js";

vi.mock("../../../apps/web/src/composables/useToast", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const ids = Array.from({ length: 12 }, (_, index) => `s${index + 1}`);
let harness: ReturnType<typeof createStoreHarness>;
let listed: string[];
let skipped: number;

/** Answers the list by page and the neighbors over all of `listed`, as the server does. */
function respond({ url }: StoreRequest): unknown {
  if (url.pathname === "/api/sessions") {
    const page = Number(url.searchParams.get("page") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize"));
    const items = listed.slice((page - 1) * pageSize, page * pageSize).map((id) => ({ id }));
    return {
      outcome: "sessions",
      items,
      pageInfo: { page, pageSize, total: listed.length, totalPages: Math.ceil(listed.length / pageSize) },
    };
  }
  const [, id, adjacent] = /^\/api\/sessions\/([^/]+?)(\/adjacent)?$/.exec(url.pathname) ?? [];
  if (!id) return {};
  if (!adjacent) return ids.includes(id) ? { session: { id } } : jsonResponse({ error: "gone" }, 404);
  const index = listed.indexOf(id);
  if (index < 0) return { outcome: "not_found" };
  return {
    outcome: "adjacent",
    previousId: listed[index - 1] ?? null,
    nextId: listed[index + 1] ?? null,
    position: index + 1,
    total: listed.length,
    ...(skipped ? { searchSkippedRecords: skipped } : {}),
  };
}

beforeEach(() => {
  listed = [...ids];
  skipped = 0;
  harness = createStoreHarness(respond);
});

afterEach(async () => harness.cleanup());

async function openFromList(sessionId: string) {
  const store = useSessionsStore();
  store.sessionPageSize = 10;
  store.searchTerm = "review";
  store.setSessionsListActive(true);
  await vi.waitFor(() => expect(store.sessions).toHaveLength(10));
  await store.openListedSession(sessionId);
  return store;
}

const shown = (store: ReturnType<typeof useSessionsStore>) => store.selectedDetail?.session.id;
const adjacentCalls = () => harness.calls.filter(({ url }) => url.pathname.endsWith("/adjacent"));

describe("previous and next of a listed Session", () => {
  it("opens the Session when its neighbors cannot be read, and asks for them again", async () => {
    let failed = false;
    harness.setResponder((request) => {
      if (failed || !request.url.pathname.endsWith("/adjacent")) return respond(request);
      failed = true;
      return jsonResponse({ error: "unavailable" }, 500);
    });
    const store = await openFromList("s10");
    expect(shown(store)).toBe("s10");
    await vi.waitFor(() => expect(store.position).toEqual({ index: 9, total: 12 }));
    expect(failed).toBe(true);
  });

  it("crosses the page boundary under the list's filters, without its page", async () => {
    const store = await openFromList("s10");
    expect(store.position).toEqual({ index: 9, total: 12 });
    store.openAdjacentSession(1);
    await vi.waitFor(() => expect(shown(store)).toBe("s11"));
    expect(store.position).toEqual({ index: 10, total: 12 });
    store.openAdjacentSession(-1);
    await vi.waitFor(() => expect(shown(store)).toBe("s10"));
    for (const { url } of adjacentCalls()) {
      expect(url.searchParams.get("q")).toBe("review");
      expect(url.searchParams.has("page")).toBe(false);
      expect(url.searchParams.has("pageSize")).toBe(false);
    }
  });

  it("closes on the page of the Session read last", async () => {
    const store = await openFromList("s10");
    store.openAdjacentSession(1);
    await vi.waitFor(() => expect(shown(store)).toBe("s11"));
    store.closeSessionDetail();
    await vi.waitFor(() => expect(store.sessionPage).toBe(2));
    expect(store.searchTerm).toBe("review");
  });

  it("moves one Session however fast the key repeats, and drops the answers that came too late", async () => {
    const store = await openFromList("s5");
    const held: Array<() => void> = [];
    harness.setResponder(async (request) => {
      if (request.url.pathname.endsWith("/adjacent")) await new Promise<void>((resolve) => held.push(resolve));
      return respond(request);
    });
    for (let press = 0; press < 3; press += 1) store.openAdjacentSession(1);
    await vi.waitFor(() => expect(held).toHaveLength(3));
    // The last request answers first; the earlier ones answer after it and change nothing.
    held.pop()!();
    await vi.waitFor(() => expect(held).toHaveLength(3));
    for (const release of held.splice(0)) release();
    await vi.waitFor(() => expect(shown(store)).toBe("s6"));
    await letPass(20, "nothing signals that a request was not made");
    expect(shown(store)).toBe("s6");
    expect(harness.count("/api/sessions/s7")).toBe(0);
  });

  it("does not move on after the panel is closed", async () => {
    const store = await openFromList("s5");
    store.openAdjacentSession(1);
    store.dismissSessionDetail();
    await letPass(20, "nothing signals that a request was not made");
    expect(shown(store)).toBeUndefined();
  });

  it("stops both ways and leaves the page when the shown Session left the filter", async () => {
    const store = await openFromList("s10");
    listed = listed.filter((id) => id !== "s10");
    store.openAdjacentSession(1);
    await vi.waitFor(() => expect(store.leftFilter).toBe(true));
    expect(store.position.index).toBe(-1);
    expect(shown(store)).toBe("s10");
    store.closeSessionDetail();
    await letPass(20, "a page change after closing would have been made");
    expect(store.sessionPage).toBe(1);
  });

  it("marks the position as a lower bound when the search skipped records", async () => {
    skipped = 1;
    const store = await openFromList("s2");
    expect(store.positionIsLowerBound).toBe(true);
  });

  it("keeps a fixed list to its own ids and asks no neighbors for it", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("s10", { origin: { kind: "list", ids: ["s10", "s2"] } });
    expect(store.position).toEqual({ index: 0, total: 2 });
    store.openAdjacentSession(1);
    await vi.waitFor(() => expect(shown(store)).toBe("s2"));
    store.closeSessionDetail();
    expect(adjacentCalls()).toHaveLength(0);
  });
});
