// Gate B rows B10 and the Web half of B8 (review-r6.md, R3 as revised in r6b): one action of the person is one
// request, a page that lists nothing says so and offers to continue, and the server's change event starts the
// accumulated pages over.
import { useQueryCache } from "@pinia/colada";
import { watch } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { invalidateActiveQueries, refresh } from "../../../apps/web/src/composables/useAppRefresh.js";
import { useTimelineStore } from "../../../apps/web/src/stores/timeline.js";
import { timelineEntryTotal } from "../../../apps/web/src/utils/timeline-entries.js";
import { eventually } from "../../helpers/eventually.js";

const TIMELINE = "/api/insights/timeline";
let harness: ReturnType<typeof createStoreHarness>;

const session = (id: string, completedAt: string) => ({
  id,
  projectId: "p",
  title: id,
  completedAt,
  verificationStatus: "passed",
});

function page(
  sessions: ReturnType<typeof session>[],
  next: string | undefined,
  links: { sessionId: string; relatedSessionId: string; relation: string }[] = [],
  total = 2,
) {
  return {
    outcome: "timeline",
    from: "2031-02-19",
    to: "2031-03-20",
    projects: [],
    knowledgeEvents: [],
    sessions,
    links,
    completeness: next ? { state: "partial", reason: "candidate_limit", nextCursor: next } : { state: "complete" },
    truncated: Boolean(next),
    totals: {
      days: [{ date: "2031-03-01", sessions: total }],
      completedAfterRange: { sessions: 0 },
      knowledgeEvents: {},
    },
  };
}

/** Pages by cursor; the first page answers a request without one. */
function pages(byCursor: Record<string, unknown>) {
  harness.setResponder(({ url }: StoreRequest) => {
    if (url.pathname !== TIMELINE) return {};
    return byCursor[url.searchParams.get("cursor") ?? "first"];
  });
}

const timelineRequests = () => harness.calls.filter((call) => call.url.pathname === TIMELINE);
const cursorsSent = () => timelineRequests().map((call) => call.url.searchParams.get("cursor"));

async function openTimeline() {
  const store = useTimelineStore();
  store.setActive(true);
  await eventually(() => expect(store.timeline).not.toBeNull());
  return store;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2031, 2, 20, 12));
  harness = createStoreHarness();
});

afterEach(async () => {
  vi.useRealTimers();
  await harness.cleanup();
});

describe("the total of the period", () => {
  it("is the period's from the first page on, and the newest page's once another is read", async () => {
    pages({
      first: page([session("a", "2031-03-19T00:00:00.000Z")], "c2", [], 3),
      // A Session was recorded between the two reads: the second page's snapshot counts it.
      c2: page([session("b", "2031-03-18T00:00:00.000Z")], "c3", [], 4),
    });
    const store = await openTimeline();
    expect(timelineEntryTotal(store.timeline!.totals)).toBe(3);
    await store.loadMoreTimeline();
    expect(timelineEntryTotal(store.timeline!.totals)).toBe(4);
  });
});

describe("B10: one action is one request", () => {
  it("hub, empty page, older Session: each load more sends exactly one request and the empty page says so", async () => {
    const hubLinks = [{ sessionId: "hub", relatedSessionId: "far", relation: "related" }];
    pages({
      first: page([session("hub", "2031-03-19T00:00:00.000Z")], "c2", hubLinks),
      c2: page([], "c3"),
      c3: page([session("older", "2031-03-01T00:00:00.000Z")], undefined),
    });
    const store = await openTimeline();
    expect(timelineRequests()).toHaveLength(1);
    expect(store.timelineCheckedNothing).toBe(false);

    await store.loadMoreTimeline();
    expect(cursorsSent()).toEqual([null, "c2"]);
    expect(store.timelineCheckedNothing).toBe(true);
    expect(store.timelineHasMore).toBe(true);
    expect(store.timeline?.sessions.map((entry) => entry.id)).toEqual(["hub"]);

    await store.loadMoreTimeline();
    expect(cursorsSent()).toEqual([null, "c2", "c3"]);
    expect(store.timeline?.sessions.map((entry) => entry.id)).toEqual(["hub", "older"]);
    expect(store.timeline?.links).toEqual(hubLinks);
    expect(store.timelineCheckedNothing).toBe(false);
    expect(store.timelineHasMore).toBe(false);
  });

  it("40 empty pages in a row: 40 actions, 40 requests, none without an action, the cursor later after each", async () => {
    const byCursor: Record<string, unknown> = { first: page([session("hub", "2031-03-19T00:00:00.000Z")], "e1") };
    for (let index = 1; index <= 40; index += 1) byCursor[`e${index}`] = page([], `e${index + 1}`);
    byCursor.e41 = page([session("older", "2031-03-01T00:00:00.000Z")], undefined);
    pages(byCursor);
    const store = await openTimeline();
    for (let action = 1; action <= 40; action += 1) {
      await store.loadMoreTimeline();
      expect(timelineRequests()).toHaveLength(action + 1);
      expect(cursorsSent().at(-1)).toBe(`e${action}`);
      expect(store.timelineCheckedNothing).toBe(true);
    }
    await Promise.resolve();
    expect(timelineRequests()).toHaveLength(41);
    await store.loadMoreTimeline();
    expect(cursorsSent().at(-1)).toBe("e41");
    expect(store.timeline?.sessions.map((entry) => entry.id)).toEqual(["hub", "older"]);
  });

  it("a page holding only link rows is progress", async () => {
    pages({
      first: page([session("hub", "2031-03-19T00:00:00.000Z")], "c2"),
      c2: page([], "c3", [{ sessionId: "hub", relatedSessionId: "x", relation: "related" }]),
    });
    const store = await openTimeline();
    await store.loadMoreTimeline();
    expect(store.timelineCheckedNothing).toBe(false);
    expect(store.timeline?.links).toHaveLength(1);
    expect(timelineRequests()).toHaveLength(2);
  });

  it("an action cancelled in flight leaves the cursor where it was, and the next action sends it again", async () => {
    let hold = true;
    harness.setResponder(({ url, signal }: StoreRequest) => {
      if (url.pathname !== TIMELINE) return {};
      const cursor = url.searchParams.get("cursor");
      if (!cursor) return page([session("hub", "2031-03-19T00:00:00.000Z")], "c2");
      if (hold)
        return new Promise((_, reject) =>
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
        );
      return page([session("older", "2031-03-01T00:00:00.000Z")], undefined);
    });
    const store = await openTimeline();
    const action = store.loadMoreTimeline();
    await eventually(() => expect(timelineRequests()).toHaveLength(2));
    await useQueryCache().cancelQueries();
    await action;
    expect(store.timelineMoreError).toBe("");
    expect(store.timelineHasMore).toBe(true);
    hold = false;
    await store.loadMoreTimeline();
    expect(cursorsSent()).toEqual([null, "c2", "c2"]);
    expect(store.timeline?.sessions.map((entry) => entry.id)).toEqual(["hub", "older"]);
  });

  it("a first page with no rows and a cursor shows the same state and sends nothing by itself", async () => {
    pages({ first: page([], "c2"), c2: page([session("older", "2031-03-01T00:00:00.000Z")], undefined) });
    const store = await openTimeline();
    await Promise.resolve();
    expect(timelineRequests()).toHaveLength(1);
    expect(store.timelineCheckedNothing).toBe(true);
    await store.loadMoreTimeline();
    expect(timelineRequests()).toHaveLength(2);
    expect(store.timeline?.sessions.map((entry) => entry.id)).toEqual(["older"]);
  });
});

describe("B8 (Web): the server's change event reads the loaded pages again", () => {
  it("after the event the accumulated timeline equals a fresh read", async () => {
    const a = session("a", "2031-03-10T00:00:00.000Z");
    const m = session("m", "2031-03-12T00:00:00.000Z");
    const n = session("n", "2031-03-15T00:00:00.000Z");
    pages({ first: page([m], "c2"), c2: page([a], undefined) });
    const store = await openTimeline();
    await store.loadMoreTimeline();
    expect(store.timeline?.sessions.map((entry) => entry.id)).toEqual(["m", "a"]);

    // Another writer adds N, completed after M and linked to A; the server sends its change event.
    const linkNA = { sessionId: "n", relatedSessionId: "a", relation: "related" };
    pages({ first: page([n], "d2"), d2: page([m], "d3"), d3: page([a], undefined, [linkNA]) });
    await invalidateActiveQueries();
    // Design change: the one later page that was loaded is read again, so the list does not fall back to page one.
    await eventually(() => expect(store.timeline?.sessions.map((entry) => entry.id)).toEqual(["n", "m"]));
    expect(cursorsSent().slice(-2)).toEqual([null, "d2"]);
    while (store.timelineHasMore) await store.loadMoreTimeline();
    expect(cursorsSent().slice(-3)).toEqual([null, "d2", "d3"]);
    expect(store.timeline?.sessions.map((entry) => entry.id)).toEqual(["n", "m", "a"]);
    expect(store.timeline?.links).toEqual([linkNA]);
  });

  it("shows what it read back while changes keep coming, never less, and the newest once they stop", async () => {
    const held: Array<() => void> = [];
    let version = 0;
    harness.setResponder(({ url }: StoreRequest) => {
      if (url.pathname !== TIMELINE) return {};
      const cursor = url.searchParams.get("cursor");
      const [top, below] = [
        session(`top${version}`, "2031-03-12T00:00:00.000Z"),
        session("below", "2031-03-10T00:00:00.000Z"),
      ];
      // The cursor is a position in the list, so a write does not refuse it.
      if (!cursor) return page([top], "after-top");
      const answer = page([{ ...below, id: `below${version}` }], undefined);
      return new Promise((resolve) => held.push(() => resolve(answer)));
    });
    const answerPage = async () => {
      await eventually(() => expect(held).toHaveLength(1));
      held.shift()!();
    };
    const store = await openTimeline();
    const shown = () => store.timeline!.sessions.map(({ id }) => id);
    void store.loadMoreTimeline();
    await answerPage();
    await eventually(() => expect(shown()).toEqual(["top0", "below0"]));

    const seen: string[][] = [];
    const errors: string[] = [];
    const stops = [
      watch(shown, (ids) => seen.push(ids), { flush: "sync" }),
      watch(
        () => store.timelineMoreError,
        (error) => errors.push(error),
        { flush: "sync" },
      ),
    ];
    for (version = 1; version <= 3; version += 1) {
      await refresh();
      await eventually(() => expect(held).toHaveLength(1));
    }
    version = 3;
    expect(shown()).toEqual(["top0", "below0"]);
    await answerPage();
    // The reading that three changes came in on the way of is shown, not given up.
    await eventually(() => expect(shown()).toEqual(["top1", "below1"]));
    await answerPage();
    await eventually(() => expect(shown()).toEqual(["top3", "below3"]));
    stops.forEach((stop) => stop());

    expect(seen.every((ids) => ids.length === 2)).toBe(true);
    expect(errors).toEqual([]);
    expect(cursorsSent()).toEqual([null, "after-top", null, "after-top", null, null, "after-top"]);
    expect(harness.calls.filter(({ signal }) => signal?.aborted)).toHaveLength(0);
  });
});
