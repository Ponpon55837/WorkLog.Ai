// #632: previous and next of a Session opened from the Sessions list go past the rows on screen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { OPEN_NEXT_STEP, useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { letPass } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

vi.mock("../../../apps/web/src/composables/useToast", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const ids = Array.from({ length: 60 }, (_, index) => `s${index + 1}`);
let harness: ReturnType<typeof createStoreHarness>;
let listed: string[];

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
  };
}

beforeEach(() => {
  listed = [...ids];
  harness = createStoreHarness(respond);
});

afterEach(async () => harness.cleanup());

async function openFromList(sessionId: string) {
  const store = useSessionsStore();
  store.searchTerm = "review";
  store.setSessionsListActive(true);
  await eventually(() => expect(store.sessions).toHaveLength(50));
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
    const store = await openFromList("s50");
    expect(shown(store)).toBe("s50");
    await eventually(() => expect(store.position).toEqual({ index: 49, total: 60 }));
    expect(failed).toBe(true);
  });

  it("goes past the loaded rows under the list's filters, without its page", async () => {
    const store = await openFromList("s50");
    expect(store.position).toEqual({ index: 49, total: 60 });
    store.openAdjacentSession(1);
    await eventually(() => expect(shown(store)).toBe("s51"));
    expect(store.position).toEqual({ index: 50, total: 60 });
    store.openAdjacentSession(-1);
    await eventually(() => expect(shown(store)).toBe("s50"));
    for (const { url } of adjacentCalls()) {
      expect(url.searchParams.get("q")).toBe("review");
      expect(url.searchParams.has("page")).toBe(false);
      expect(url.searchParams.has("pageSize")).toBe(false);
    }
  });

  it("closes on a list long enough to hold the Session read last", async () => {
    const store = await openFromList("s50");
    store.openAdjacentSession(1);
    await eventually(() => expect(shown(store)).toBe("s51"));
    store.closeSessionDetail();
    await eventually(() => expect(store.sessionRows).toBe(100));
    expect(store.closedFromList).toBe("s51");
    expect(store.searchTerm).toBe("review");
  });

  it("goes through the work with an open next step alone, and closes on that list again", async () => {
    const store = useSessionsStore();
    store.verificationFilter = OPEN_NEXT_STEP;
    store.setSessionsListActive(true);
    await eventually(() => expect(store.sessions).toHaveLength(50));
    await store.openListedSession("s50");
    store.openAdjacentSession(1);
    await eventually(() => expect(shown(store)).toBe("s51"));
    for (const { url } of adjacentCalls()) expect(url.searchParams.get("openItems")).toBe("only");
    store.verificationFilter = "failed";
    store.closeSessionDetail();
    await eventually(() => expect(store.closedFromList).toBe("s51"));
    expect(store.verificationFilter).toBe(OPEN_NEXT_STEP);
  });

  it("moves one Session however fast the key repeats, and drops the answers that came too late", async () => {
    const store = await openFromList("s5");
    const held: Array<() => void> = [];
    harness.setResponder(async (request) => {
      if (request.url.pathname.endsWith("/adjacent")) await new Promise<void>((resolve) => held.push(resolve));
      return respond(request);
    });
    for (let press = 0; press < 3; press += 1) store.openAdjacentSession(1);
    await eventually(() => expect(held).toHaveLength(3));
    // The last request answers first; the earlier ones answer after it and change nothing.
    held.pop()!();
    await eventually(() => expect(held).toHaveLength(3));
    for (const release of held.splice(0)) release();
    await eventually(() => expect(shown(store)).toBe("s6"));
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

  it("stops both ways and leaves the list when the shown Session left the filter", async () => {
    const store = await openFromList("s50");
    listed = listed.filter((id) => id !== "s50");
    store.openAdjacentSession(1);
    await eventually(() => expect(store.leftFilter).toBe(true));
    expect(store.position.index).toBe(-1);
    expect(shown(store)).toBe("s50");
    store.closeSessionDetail();
    await letPass(20, "a page change after closing would have been made");
    expect(store.sessionRows).toBe(50);
  });

  it("keeps a fixed list to its own ids and asks no neighbors for it", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("s50", { origin: { kind: "list", ids: ["s50", "s2"] } });
    expect(store.position).toEqual({ index: 0, total: 2 });
    store.openAdjacentSession(1);
    await eventually(() => expect(shown(store)).toBe("s2"));
    store.closeSessionDetail();
    expect(adjacentCalls()).toHaveLength(0);
  });
});
