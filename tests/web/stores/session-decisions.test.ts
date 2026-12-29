import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionDecisionsStore } from "../../../apps/web/src/stores/session-decisions.js";
import { useWorkKnowledgePendingStore } from "../../../apps/web/src/stores/work-knowledge-pending.js";
import { useKnowledgeStore } from "../../../apps/web/src/stores/knowledge.js";
import { waitingKnowledge } from "../../../apps/web/src/utils/waiting-knowledge.js";
import { createStoreHarness, jsonResponse, type StoreRequest } from "../helpers/store-harness.js";

let harness: ReturnType<typeof createStoreHarness>;

function reviewed(id: string) {
  return { outcome: "session_decision_reviewed", decision: { id, reviewStatus: "confirmed" }, duplicate: false };
}

function inputs(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    decisionId: `decision-${index}`,
    projectRoot: "/work/orchard",
    reviewStatus: "confirmed" as const,
  }));
}

beforeEach(() => {
  harness = createStoreHarness(({ url }: StoreRequest) => {
    if (url.pathname.endsWith("/review")) return reviewed(url.pathname.split("/")[3]!);
    return { outcome: "session_decisions", items: [], pendingCount: 0 };
  });
});
afterEach(async () => harness.cleanup());

describe("session decisions store batch review", () => {
  it("reviews every decision with at most four requests in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    harness.setResponder(async ({ url }) => {
      if (!url.pathname.endsWith("/review")) return { outcome: "session_decisions", items: [], pendingCount: 0 };
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return reviewed(url.pathname.split("/")[3]!);
    });

    const result = await useSessionDecisionsStore().reviewDecisions(inputs(10));

    expect(result.reviewedIds).toHaveLength(10);
    expect(result.failure).toBeUndefined();
    expect(peak).toBe(4);
    expect(
      harness.calls.filter((call) => call.url.pathname.endsWith("/review")).map((call) => call.body),
    ).toContainEqual({ projectRoot: "/work/orchard", reviewStatus: "confirmed" });
  });

  it("counts a decision the API no longer knows as skipped", async () => {
    harness.setResponder(({ url }) =>
      url.pathname === "/api/session-decisions/decision-1/review"
        ? { outcome: "not_found", decisionId: "decision-1" }
        : url.pathname.endsWith("/review")
          ? reviewed("x")
          : { outcome: "session_decisions", items: [], pendingCount: 0 },
    );

    const result = await useSessionDecisionsStore().reviewDecisions(inputs(3));

    expect(result.skippedIds).toEqual(["decision-1"]);
    expect(result.reviewedIds).toEqual(["decision-0", "decision-2"]);
  });

  it("stops starting new reviews after a failure and keeps what was already applied", async () => {
    harness.setResponder(({ url }) =>
      url.pathname === "/api/session-decisions/decision-1/review"
        ? jsonResponse({ error: "Server error.", code: "internal_error" }, 500)
        : url.pathname.endsWith("/review")
          ? reviewed("x")
          : { outcome: "session_decisions", items: [], pendingCount: 0 },
    );

    const result = await useSessionDecisionsStore().reviewDecisions(inputs(12));

    expect(result.failedIds).toEqual(["decision-1"]);
    expect(result.failure?.message).toBe("Server error.");
    expect(result.reviewedIds).toContain("decision-0");
    expect(harness.calls.filter((call) => call.url.pathname.endsWith("/review")).length).toBeLessThan(12);
  });

  it("refreshes the decision lists once for the whole run", async () => {
    const store = useSessionDecisionsStore();
    store.setListActive(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const before = harness.count("/api/session-decisions");

    await store.reviewDecisions(inputs(6));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(harness.count("/api/session-decisions") - before).toBe(1);
  });
});

describe("work knowledge pending store", () => {
  /** Knowledge that may be out of date: `total` of it, whatever the page asks for. */
  const stale = (total: number) => ({ outcome: "knowledge", projects: [], items: [], pageInfo: { total } });

  it("adds pending decisions, proposed candidates and Knowledge that may be out of date, across all projects", async () => {
    harness.setResponder(({ url }) => {
      if (url.pathname === "/api/knowledge") {
        expect(Object.fromEntries(url.searchParams)).toMatchObject({ status: "active", possiblyStale: "true" });
        expect(url.searchParams.get("pageSize")).toBe("1");
        return stale(4);
      }
      if (url.pathname === "/api/session-decisions")
        return { outcome: "session_decisions", items: [], pendingCount: 7 };
      // The count is the list's total, not the length of the one row asked for.
      expect(url.searchParams.get("limit")).toBe("1");
      return {
        outcome: "knowledge_candidates",
        items: [{ id: "c1" }],
        completeness: { state: "partial", reason: "page_limit", nextCursor: "next" },
        total: 2,
        openRequests: [],
        backlog: [],
      };
    });
    const store = useWorkKnowledgePendingStore();
    expect(store.pendingTotal).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(store.pendingTotal).toBe(13);
    const read = harness.calls.find((call) => call.url.pathname === "/api/session-decisions");
    expect(read?.url.searchParams.get("status")).toBe("pending");
    expect(read?.url.searchParams.has("projectRoot")).toBe(false);
  });

  it("is the number the tab counts from its own lists when no project is chosen", async () => {
    harness.setResponder(({ url }) => {
      if (url.pathname === "/api/knowledge") return stale(60);
      if (url.pathname === "/api/session-decisions")
        return { outcome: "session_decisions", items: [], pendingCount: 201 };
      return { outcome: "knowledge_candidates", items: [], completeness: { state: "complete" }, total: 51 };
    });
    const decisions = useSessionDecisionsStore();
    const knowledge = useKnowledgeStore();
    decisions.setListActive(true);
    knowledge.setStaleKnowledgeActive(true, "");
    void knowledge.loadCandidates();
    const tab = () =>
      waitingKnowledge({
        decisions: decisions.decisionsAnswer,
        candidates: knowledge.candidatesAnswer,
        stale: knowledge.staleAnswer,
      });
    await vi.waitFor(() => expect(tab()).toBe(312));
    await vi.waitFor(() => expect(useWorkKnowledgePendingStore().pendingTotal).toBe(tab()));
  });

  it("shows no number while one of the three cannot be read", async () => {
    harness.setResponder(({ url }) => {
      if (url.pathname === "/api/knowledge") return jsonResponse({ error: "boom" }, 500);
      if (url.pathname === "/api/session-decisions")
        return { outcome: "session_decisions", items: [], pendingCount: 7 };
      return { outcome: "knowledge_candidates", items: [], completeness: { state: "complete" }, total: 2 };
    });
    const store = useWorkKnowledgePendingStore();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.count("/api/knowledge")).toBeGreaterThan(0);
    expect(store.pendingTotal).toBeUndefined();
  });

  it("counts a skipped answer as nothing waiting", async () => {
    harness.setResponder(({ url }) => {
      if (url.pathname === "/api/knowledge") return stale(0);
      return url.pathname === "/api/session-decisions"
        ? { outcome: "skipped", projectRoot: "", projectStatus: "unknown", reason: "off" }
        : {
            outcome: "knowledge_candidates",
            items: [{ id: "c1" }],
            completeness: { state: "complete" },
            total: 1,
            openRequests: [],
            backlog: [],
          };
    });
    const store = useWorkKnowledgePendingStore();

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(store.pendingTotal).toBe(1);
  });
});

describe("session decisions store list", () => {
  it.each([
    { listed: 200, waiting: 201, partial: true },
    { listed: 200, waiting: 200, partial: false },
    { listed: 3, waiting: 3, partial: false },
  ])("knows that $listed listed of $waiting leaves some unread: $partial", async ({ listed, waiting, partial }) => {
    harness.setResponder(() => ({
      outcome: "session_decisions",
      items: Array.from({ length: listed }, (_, index) => ({ id: `decision-${index}` })),
      pendingCount: waiting,
    }));
    const store = useSessionDecisionsStore();
    store.setListActive(true);
    await vi.waitFor(() => expect(store.decisions).toHaveLength(listed));
    expect(store.decisionsPartial).toBe(partial);
  });
});
