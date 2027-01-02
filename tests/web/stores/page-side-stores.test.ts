import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KNOWLEDGE_KINDS } from "../../../packages/core/src/index.js";
import { useKnowledgeKindCountsStore } from "../../../apps/web/src/stores/knowledge-kind-counts.js";
import { useSessionDayInsightsStore } from "../../../apps/web/src/stores/session-day-insights.js";
import { useSourceSessionStore } from "../../../apps/web/src/stores/source-session.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

let harness: ReturnType<typeof createStoreHarness>;

beforeEach(() => {
  harness = createStoreHarness();
});

afterEach(async () => {
  await harness.cleanup();
});

const params = (path: string) =>
  harness.calls.filter(({ url }) => url.pathname === path).map(({ url }) => Object.fromEntries(url.searchParams));

describe("Knowledge kind counts", () => {
  const SEARCH = "/api/knowledge";

  it("asks for nothing until a scope is set, then holds each kind's total", async () => {
    harness.setResponder(({ url }) => ({
      outcome: "knowledge",
      items: [],
      pageInfo: { total: KNOWLEDGE_KINDS.indexOf(url.searchParams.get("kind") as never) + 1 },
    }));
    const store = useKnowledgeKindCountsStore();
    expect([store.counts, store.loading, harness.calls.length]).toEqual([null, false, 0]);

    store.scope = { projectId: "", status: "active" };
    await eventually(() =>
      expect(store.counts).toEqual(Object.fromEntries(KNOWLEDGE_KINDS.map((kind, index) => [kind, index + 1]))),
    );
    expect(params(SEARCH)).toEqual(
      KNOWLEDGE_KINDS.map((kind) => ({ kind, status: "active", page: "1", pageSize: "1" })),
    );
  });

  it("holds no counts for a scope that is not tracked, rather than zeros", async () => {
    harness.setResponder(() => ({ outcome: "skipped", reason: "" }));
    const store = useKnowledgeKindCountsStore();
    store.scope = { projectId: "p1", status: "active" };
    await eventually(() => expect(harness.calls.length).toBeGreaterThan(0));
    await eventually(() => expect(store.loading).toBe(false));
    expect(store.counts).toBeNull();
    expect(params(SEARCH)[0]).toMatchObject({ projectId: "p1" });
  });
});

describe("day summaries of the Session list", () => {
  it("asks for the page's days with the smallest stream and keeps each day's totals", async () => {
    harness.setResponder(() => ({
      outcome: "timeline",
      totals: { days: [{ date: "2026-03-02", sessions: 3, passed: 2, failed: 1, partial: 0 }] },
    }));
    const store = useSessionDayInsightsStore();
    expect([store.insights, harness.calls.length]).toEqual([null, 0]);

    store.scope = { projectId: "", from: "2026-03-01", to: "2026-03-02" };
    await eventually(() =>
      expect(store.insights?.days.get("2026-03-02")).toEqual({ total: 3, passed: 2, failed: 1, partial: 0 }),
    );
    expect(params("/api/insights/timeline")).toEqual([
      { from: "2026-03-01", to: "2026-03-02", limit: "1", timeZone: expect.any(String) },
    ]);
  });
});

describe("the Session an open item came from", () => {
  it("reads it once, and never shows the previous one under a new choice", async () => {
    harness.setResponder(({ url }) => {
      const id = url.pathname.split("/").at(-1);
      return id === "slow" ? new Promise(() => undefined) : { session: { id } };
    });
    const store = useSourceSessionStore();
    expect([store.session, harness.calls.length]).toEqual([undefined, 0]);

    store.setSource("s1");
    await eventually(() => expect(store.session).toEqual({ id: "s1" }));
    store.setSource("slow");
    expect(store.session).toBeUndefined();
    await eventually(() => expect(harness.count("/api/sessions/slow")).toBe(1));
    store.setSource("s1");
    await eventually(() => expect(store.session).toEqual({ id: "s1" }));
    expect(harness.count("/api/sessions/s1")).toBe(1);
  });
});
