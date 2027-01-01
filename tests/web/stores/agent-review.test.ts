import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAgentReviewStore } from "../../../apps/web/src/stores/agent-review.js";
import { useSessionDecisionsStore } from "../../../apps/web/src/stores/session-decisions.js";
import { createStoreHarness, type StoreRequest } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const request = {
  id: "review-1",
  projectId: "project-1",
  status: "pending",
  requestedAt: "2026-10-01T00:00:00Z",
  itemCount: 3,
  omittedCount: 0,
  decisionCount: 2,
  candidateCount: 1,
  knowledgeCount: 2,
  appliedCount: 0,
  skippedCount: 0,
  openCount: 3,
};
const pageInfo = { page: 1, pageSize: 1, total: 1, totalPages: 1, from: 1, to: 1, hasPrevious: false, hasNext: false };
let harness: ReturnType<typeof createStoreHarness>;
let requestStatus = "pending";

function responder({ url, method }: StoreRequest): unknown {
  if (url.pathname === "/api/agent-review-pending")
    return {
      outcome: "agent_review_pending",
      projects: [
        { projectId: "project-1", projectName: "Orchard", decisionCount: 2, candidateCount: 1, knowledgeCount: 2 },
      ],
    };
  if (url.pathname === "/api/agent-review-requests" && method === "GET") {
    const asked = url.searchParams.get("status") ?? requestStatus;
    const requests = asked === requestStatus ? [{ ...request, status: requestStatus }] : [];
    return { outcome: "agent_review_requests", requests, pageInfo };
  }
  if (url.pathname === "/api/agent-review-requests" && method === "POST")
    return { outcome: "agent_review_request", request, duplicate: false };
  if (url.pathname === "/api/knowledge/candidates")
    return { outcome: "knowledge_candidates", items: [], openRequests: [], backlog: [] };
  if (url.pathname === "/api/session-decisions") return { outcome: "session_decisions", items: [], pendingCount: 0 };
  if (url.pathname === "/api/agent-review-knowledge")
    return { outcome: "agent_reviewed_knowledge", items: [], completeness: { state: "complete" }, total: 0 };
  return { outcome: "agent_review_overturned", itemKind: "decision" };
}

beforeEach(() => {
  requestStatus = "pending";
  harness = createStoreHarness(responder);
});
afterEach(async () => harness.cleanup());

describe("agent review store", () => {
  it("shows the latest open request for the project and hides cancelled ones", async () => {
    const store = useAgentReviewStore();
    store.setScope("project-1", "/work/orchard");
    store.setActive(true);
    await eventually(() => expect(store.requestLoaded).toBe(true));
    expect(store.shownRequest?.id).toBe("review-1");
    expect(store.hasOpenRequest).toBe(true);
    expect(harness.calls.some((call) => call.url.search === "?projectId=project-1&page=1&pageSize=1")).toBe(true);

    requestStatus = "cancelled";
    store.setScope("project-1", "/work/orchard");
    await store.createRequest("project-1");
    await eventually(() => expect(store.shownRequest).toBeUndefined());
  });

  it("keeps the latest completed request apart from a newer open one", async () => {
    const completed = { ...request, id: "review-0", status: "completed", knowledgePages: [] };
    harness.setResponder((input) =>
      input.url.pathname === "/api/agent-review-requests" && input.url.searchParams.get("status") === "completed"
        ? { outcome: "agent_review_requests", requests: [completed], pageInfo }
        : responder(input),
    );
    const store = useAgentReviewStore();
    store.setScope("project-1", "/work/orchard");
    store.setActive(true);
    await eventually(() => expect(store.latestCompletedRequest?.id).toBe("review-0"));
    expect(store.shownRequest?.id).toBe("review-1");
    expect(store.latestCompletedRequest?.knowledgePages).toEqual([]);
  });

  it("shows the request this computer can work on, not a newer one of another computer", async () => {
    const newer = { ...request, id: "review-2", status: "elsewhere", requestedAt: "2026-10-02T00:00:00Z" };
    let workable: object[] = [request];
    harness.setResponder((input) => {
      if (input.url.pathname !== "/api/agent-review-requests" || input.method !== "GET") return responder(input);
      const status = input.url.searchParams.get("status");
      const requests = status === null ? [newer] : status === "pending" ? workable : [];
      return { outcome: "agent_review_requests", requests, pageInfo };
    });
    const store = useAgentReviewStore();
    store.setScope("project-1", "/work/orchard");
    store.setActive(true);
    await eventually(() => expect(store.requestLoaded).toBe(true));
    expect(store.shownRequest?.id).toBe("review-1");
    expect(store.hasOpenRequest).toBe(true);

    workable = [];
    await store.cancelRequest("review-1");
    await eventually(() => expect(store.shownRequest?.id).toBe("review-2"));
    expect(store.hasOpenRequest).toBe(false);
  });

  it("does not query a single project's latest request without one", async () => {
    const store = useAgentReviewStore();
    store.setActive(true);
    await eventually(() => expect(store.pendingLoaded).toBe(true));
    expect(harness.calls.some((call) => call.url.searchParams.has("projectId"))).toBe(false);
  });

  it("lists pending items per project and every open request without choosing a project", async () => {
    harness.setResponder((input) => {
      const status = input.url.searchParams.get("status");
      if (input.url.pathname !== "/api/agent-review-requests" || input.method !== "GET") return responder(input);
      const requests =
        status === "pending"
          ? [{ ...request, id: "review-1", requestedAt: "2026-10-01T00:00:00Z" }]
          : status === "failed"
            ? [
                {
                  ...request,
                  id: "review-2",
                  projectId: "project-2",
                  status: "failed",
                  requestedAt: "2026-10-02T00:00:00Z",
                },
              ]
            : [];
      return { outcome: "agent_review_requests", requests, pageInfo };
    });
    const store = useAgentReviewStore();
    store.setActive(true);
    await eventually(() => expect(store.openRequests).toHaveLength(2));
    expect(store.openRequests.map((item) => item.id)).toEqual(["review-2", "review-1"]);
    expect(store.pendingProjects).toEqual([expect.objectContaining({ projectId: "project-1", decisionCount: 2 })]);
    expect(
      harness.calls
        .filter((call) => call.url.searchParams.has("status"))
        .map((call) => call.url.searchParams.get("status"))
        .sort(),
    ).toEqual(["failed", "pending", "processing"]);
  });

  it("refreshes the pending counts after a request is created or cancelled", async () => {
    const store = useAgentReviewStore();
    store.setActive(true);
    await eventually(() => expect(store.pendingLoaded).toBe(true));
    const loads = harness.count("/api/agent-review-pending");

    await store.createRequest("project-1");
    await eventually(() => expect(harness.count("/api/agent-review-pending")).toBeGreaterThan(loads));
    const afterCreate = harness.count("/api/agent-review-pending");

    await store.cancelRequest("review-1");
    await eventually(() => expect(harness.count("/api/agent-review-pending")).toBeGreaterThan(afterCreate));
  });

  it("keeps one idempotency key per project while a create is retried", async () => {
    const store = useAgentReviewStore();
    harness.setResponder((input) => {
      if (input.method === "POST") throw new Error("offline");
      return responder(input);
    });
    await expect(store.createRequest("project-1")).rejects.toThrow();
    await expect(store.createRequest("project-2")).rejects.toThrow();
    await expect(store.createRequest("project-1")).rejects.toThrow();
    const keys = harness.calls
      .filter((call) => call.method === "POST")
      .map((call) => call.body as { projectId: string; idempotencyKey: string });
    expect(keys[0]?.idempotencyKey).toBe(keys[2]?.idempotencyKey);
    expect(keys[1]?.idempotencyKey).not.toBe(keys[0]?.idempotencyKey);
    expect(keys.map((key) => key.projectId)).toEqual(["project-1", "project-2", "project-1"]);
  });

  it("reuses the idempotency key until a request is created", async () => {
    const store = useAgentReviewStore();
    store.setScope("project-1", "/work/orchard");
    harness.setResponder((input) => {
      if (input.method === "POST") throw new Error("offline");
      return responder(input);
    });
    await expect(store.createRequest("project-1")).rejects.toThrow();
    harness.setResponder(responder);
    await store.createRequest("project-1");
    const keys = harness.calls
      .filter((call) => call.method === "POST")
      .map((call) => (call.body as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("loads Agent-processed lists only for the agent filter", async () => {
    const store = useAgentReviewStore();
    const decisions = useSessionDecisionsStore();
    decisions.setListActive(true, "/work/orchard");
    store.setActive(true);
    await eventually(() => expect(harness.count("/api/session-decisions")).toBe(1));
    expect(harness.calls.find((call) => call.url.pathname === "/api/session-decisions")?.url.search).toContain(
      "status=pending",
    );
    expect(harness.calls.some((call) => call.url.searchParams.get("reviewedBy") === "agent")).toBe(false);

    store.filter = "agent";
    await eventually(() =>
      expect(
        harness.calls.some(
          (call) =>
            call.url.pathname === "/api/session-decisions" && call.url.searchParams.get("status") === "agent_reviewed",
        ),
      ).toBe(true),
    );
    await eventually(() => expect(store.reviewedCandidatesLoaded).toBe(true));
    expect(harness.calls.some((call) => call.url.searchParams.get("reviewedBy") === "agent")).toBe(true);
  });

  it("refreshes decisions and candidates after an overturn", async () => {
    const store = useAgentReviewStore();
    const decisions = useSessionDecisionsStore();
    decisions.setListActive(true, "/work/orchard");
    await eventually(() => expect(harness.count("/api/session-decisions")).toBe(1));
    const result = await store.overturn({
      projectRoot: "/work/orchard",
      itemKind: "decision",
      itemId: "d1",
      expectedRequestId: "r1",
    });
    expect(result.outcome).toBe("agent_review_overturned");
    expect(harness.count("/api/session-decisions/d1/overturn", "POST")).toBe(1);
    await eventually(() => expect(harness.count("/api/session-decisions")).toBeGreaterThan(1));
  });

  it("loads Agent-processed Knowledge only while the list is active, keyed by project root", async () => {
    const store = useAgentReviewStore();
    store.setActive(true);
    await Promise.resolve();
    expect(harness.count("/api/agent-review-knowledge")).toBe(0);

    store.setScope("project-1", "/work/orchard");
    store.setKnowledgeActive(true);
    await eventually(() => expect(store.reviewedKnowledgeLoaded).toBe(true));
    expect(harness.calls.find((call) => call.url.pathname === "/api/agent-review-knowledge")?.url.search).toBe(
      "?projectRoot=%2Fwork%2Forchard",
    );

    store.setScope("project-2", "/work/harbour");
    await eventually(() =>
      expect(
        harness.calls.some(
          (call) =>
            call.url.pathname === "/api/agent-review-knowledge" &&
            call.url.searchParams.get("projectRoot") === "/work/harbour",
        ),
      ).toBe(true),
    );
    expect(harness.count("/api/agent-review-knowledge")).toBe(2);
  });

  it("loads later pages of Agent-processed Knowledge by cursor and counts the total", async () => {
    const reviewed = (id: string) => ({
      knowledge: { id, projectId: "project-1", title: id },
      verdict: "confirm",
      reason: "Still holds.",
      reviewedAt: "2026-10-01T00:00:00Z",
      requestId: "review-1",
    });
    harness.setResponder((input) => {
      if (input.url.pathname !== "/api/agent-review-knowledge") return responder(input);
      return input.url.searchParams.get("cursor") === "next-1"
        ? {
            outcome: "agent_reviewed_knowledge",
            items: [reviewed("k-2")],
            completeness: { state: "complete" },
            total: 2,
          }
        : {
            outcome: "agent_reviewed_knowledge",
            items: [reviewed("k-1")],
            completeness: { state: "partial", reason: "page_limit", nextCursor: "next-1" },
            total: 2,
          };
    });
    const store = useAgentReviewStore();
    store.setScope("project-1", "/work/orchard");
    store.setActive(true);
    store.setKnowledgeActive(true);
    await eventually(() => expect(store.reviewedKnowledgeHasMore).toBe(true));
    expect(store.reviewedKnowledgeTotal).toBe(2);
    await store.loadMoreReviewedKnowledge();
    expect(store.reviewedKnowledge.map((item) => item.knowledge.id)).toEqual(["k-1", "k-2"]);
    expect(store.reviewedKnowledgeHasMore).toBe(false);
    expect(
      harness.calls
        .find((call) => call.url.searchParams.get("cursor") === "next-1")
        ?.url.searchParams.get("projectRoot"),
    ).toBe("/work/orchard");
  });

  it("refreshes the Agent-processed Knowledge list after overturning Knowledge", async () => {
    const store = useAgentReviewStore();
    store.setScope("project-1", "/work/orchard");
    store.setActive(true);
    store.setKnowledgeActive(true);
    await eventually(() => expect(harness.count("/api/agent-review-knowledge")).toBe(1));
    harness.setResponder((input) =>
      input.method === "POST" ? { outcome: "agent_review_overturned", itemKind: "knowledge" } : responder(input),
    );
    await store.overturn({
      projectRoot: "/work/orchard",
      itemKind: "knowledge",
      itemId: "k1",
      expectedRequestId: "r1",
      expectedKnowledgeRevision: "5",
    });
    expect(harness.count("/api/knowledge/k1/overturn", "POST")).toBe(1);
    await eventually(() => expect(harness.count("/api/agent-review-knowledge")).toBeGreaterThan(1));
  });
});
