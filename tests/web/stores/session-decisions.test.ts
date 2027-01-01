import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useSessionDecisionsStore } from "../../../apps/web/src/stores/session-decisions.js";
import { useWorkKnowledgePendingStore } from "../../../apps/web/src/stores/work-knowledge-pending.js";
import { createStoreHarness, jsonResponse, type StoreRequest } from "../helpers/store-harness.js";
import { letPass } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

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
      await letPass(5, "the reviews overlap, so their peak can be counted");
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
    await letPass(20, "the first reads of the list are done before they are counted");
    const before = harness.count("/api/session-decisions");

    await store.reviewDecisions(inputs(6));
    await letPass(20, "a second refresh of the list would have been asked for");

    expect(harness.count("/api/session-decisions") - before).toBe(1);
  });
});

describe("work knowledge pending store", () => {
  const path = "/api/knowledge/waiting";
  const waiting = (total: number, putAway = 0) => ({
    outcome: "waiting_knowledge",
    total,
    decisions: {
      listed: total,
      putAway: Array.from({ length: putAway }, (_, n) => ({ id: `d${n}`, state: "hidden" })),
    },
    candidates: { listed: 2, putAway: [] },
    stale: { listed: 1, putAway: [] },
  });

  it("counts every project until one is chosen, and reads nothing while the page is closed", async () => {
    harness.setResponder(({ url }) =>
      url.searchParams.get("projectId") === "project-1" ? waiting(4, 3) : waiting(13),
    );
    const store = useWorkKnowledgePendingStore();
    await letPass(20, "a read made while the page is closed would have been sent");
    expect(harness.count(path)).toBe(0);

    store.scope = { projectId: "" };
    expect(store.tabTotal).toBeUndefined();
    expect(store.tabListed).toBeUndefined();
    await eventually(() => expect(store.tabTotal).toBe(13));
    expect(harness.count(path)).toBe(1);

    store.scope = { projectId: "project-1" };
    await eventually(() => expect(store.tabTotal).toBe(4));
    expect(store.tabLists?.decisions.putAway).toHaveLength(3);
    // The reader steps through what is put away too: 4 + 2 + 1.
    expect(store.tabListed).toBe(7);
  });

  it("shows no number while it cannot be read", async () => {
    harness.setResponder(() => jsonResponse({ error: "boom" }, 500));
    const failed = useWorkKnowledgePendingStore();
    failed.scope = { projectId: "" };
    await eventually(() => expect(harness.count(path)).toBeGreaterThan(0));
    await letPass(20, "the failed answer is applied, and nothing changes");
    expect(failed.tabTotal).toBeUndefined();
  });

  it("knows the lists that are counted while the total is not", async () => {
    harness.setResponder(() => ({ ...waiting(5, 2), total: undefined, stale: undefined }));
    const store = useWorkKnowledgePendingStore();
    store.scope = { projectId: "" };
    await eventually(() => expect(store.tabLists?.decisions.putAway).toHaveLength(2));
    expect(store.tabTotal).toBeUndefined();
    expect(store.tabListed).toBeUndefined();
  });

  it("counts a project that is not tracked as nothing waiting", async () => {
    harness.setResponder(({ url }) =>
      url.searchParams.has("projectId")
        ? { outcome: "skipped", projectId: "project-2", projectStatus: "paused", reason: "paused" }
        : waiting(1),
    );
    const store = useWorkKnowledgePendingStore();
    store.scope = { projectId: "project-2" };
    await eventually(() => expect(store.tabTotal).toBe(0));
    expect(store.tabLists).toBeUndefined();
  });
});

describe("session decisions store list", () => {
  it.each([
    { listed: 200, total: 201 },
    { listed: 200, total: 200 },
    { listed: 0, total: 0 },
  ])(
    "takes the server's total of $total with $listed listed, and none before the answer",
    async ({ listed, total }) => {
      harness.setResponder(() => ({
        outcome: "session_decisions",
        items: Array.from({ length: listed }, (_, index) => ({ id: `decision-${index}` })),
        pendingCount: total + 5,
        total,
      }));
      const store = useSessionDecisionsStore();
      expect(store.decisionsTotal).toBeUndefined();
      store.setListActive(true);
      await eventually(() => expect(store.decisionsTotal).toBe(total));
      expect(store.decisions).toHaveLength(listed);
    },
  );
});
