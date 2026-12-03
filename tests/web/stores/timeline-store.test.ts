import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useGraphStore } from "../../../apps/web/src/stores/graph.js";
import { useTimelineStore } from "../../../apps/web/src/stores/timeline.js";

let harness: ReturnType<typeof createStoreHarness>;

function responder({ url }: StoreRequest): unknown {
  if (url.pathname === "/api/insights/timeline") {
    return url.searchParams.get("projectId") === "paused"
      ? { outcome: "skipped", reason: "此專案已暫停記錄。" }
      : {
          outcome: "timeline",
          from: url.searchParams.get("from"),
          to: url.searchParams.get("to"),
          projects: [],
          sessions: [],
          knowledgeEvents: [],
          links: [],
          truncated: false,
        };
  }
  if (url.pathname === "/api/graph/path") {
    return {
      outcome: "graph_path",
      found: true,
      steps: [{ edge: { id: "edge-1" }, reason: "step" }],
      searchedNodes: 2,
    };
  }
  if (url.pathname === "/api/graph") {
    return { outcome: "graph", projects: [], nodes: [], edges: [], sourceProjectIds: [], sourceSessionIds: [] };
  }
  return {};
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2031, 2, 20, 12));
  harness = createStoreHarness(responder);
});

afterEach(async () => {
  vi.useRealTimers();
  await harness.cleanup();
});

describe("timeline store", () => {
  it("requests the chosen range up to today and reports a skipped project", async () => {
    const store = useTimelineStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.timeline).not.toBeNull());
    expect(store.timeline).toMatchObject({ from: "2031-02-19", to: "2031-03-20" });

    store.range = "7";
    await vi.waitFor(() => expect(store.timeline?.from).toBe("2031-03-14"));

    store.projectId = "paused";
    await vi.waitFor(() => expect(store.timelineError).toBe("此專案已暫停記錄。"));
    expect(store.timeline).toBeNull();
  });
});

describe("timeline pages", () => {
  it("reads the first page whole and appends later pages of the stream, with each link on the page of its older end", async () => {
    const session = (id: string, completedAt: string) => ({
      id,
      projectId: "p",
      title: id,
      completedAt,
      verificationStatus: "passed",
    });
    const link = { sessionId: "s-new", relatedSessionId: "s-old", relation: "related" };
    harness.setResponder((input) => {
      if (input.url.pathname !== "/api/insights/timeline") return responder(input);
      const base = { outcome: "timeline", from: "2031-02-19", to: "2031-03-20", projects: [], knowledgeEvents: [] };
      return input.url.searchParams.get("cursor") === "page-2"
        ? {
            ...base,
            sessions: [session("s-old", "2031-03-01T00:00:00.000Z")],
            links: [link],
            completeness: { state: "complete" },
            truncated: false,
          }
        : {
            ...base,
            sessions: [session("s-new", "2031-03-19T00:00:00.000Z")],
            links: [],
            completeness: { state: "partial", reason: "page_limit", nextCursor: "page-2" },
            truncated: true,
            totals: {
              // One Session completed in the range's days and one after them: the total counts both.
              days: [{ date: "2031-03-01", sessions: 1, passed: 1, failed: 0, partial: 0 }],
              completedAfterRange: { sessions: 1, passed: 1, failed: 0, partial: 0 },
              knowledgeEvents: { created: 0, confirmed: 0, contradicted: 0, superseded: 0 },
            },
          };
    });
    const store = useTimelineStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.timelineHasMore).toBe(true));
    expect(
      harness.calls.find((call) => call.url.pathname === "/api/insights/timeline")?.url.searchParams.get("limit"),
    ).toBe("500");
    expect(store.timelineSessionTotal).toBe(2);
    await store.loadMoreTimeline();
    expect(store.timeline?.sessions.map((entry) => entry.id)).toEqual(["s-new", "s-old"]);
    expect(store.timeline?.links).toEqual([link]);
    expect(store.timelineHasMore).toBe(false);
  });
});

describe("graph path", () => {
  it("finds a path between two nodes, highlights its edges, and clears it", async () => {
    const store = useGraphStore();
    store.findGraphPath("session:a", "file:p:b");
    await vi.waitFor(() => expect(store.graphPath?.found).toBe(true));
    expect([...store.graphPathEdgeIds]).toEqual(["edge-1"]);
    const request = harness.calls.find((call) => call.url.pathname === "/api/graph/path");
    expect(request?.url.searchParams.get("from")).toBe("session:a");

    store.graphShowDerived = true;
    await vi.waitFor(() =>
      expect(harness.calls.some((call) => call.url.searchParams.get("includeDerived") === "true")).toBe(true),
    );
    store.clearGraphPath();
    expect(store.graphPath).toBeNull();
    expect(store.graphPathEdgeIds.size).toBe(0);
  });
});
