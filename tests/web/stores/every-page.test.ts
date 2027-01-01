import { afterEach, describe, expect, it } from "vitest";
import { useAgentReviewStore } from "../../../apps/web/src/stores/agent-review.js";
import { useAttentionStore } from "../../../apps/web/src/stores/attention.js";
import { useKnowledgeStore } from "../../../apps/web/src/stores/knowledge.js";
import { createStoreHarness, type StoreRequest } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

/** The page of `rows` a request asked for, cut the way the server cuts it: never more than `most` rows. */
function page<Row>(rows: Row[], { url }: StoreRequest, most: number) {
  const pageSize = Math.min(Number(url.searchParams.get("pageSize")), most);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const number = Math.min(Number(url.searchParams.get("page") ?? 1), totalPages);
  const pageInfo = { page: number, pageSize, total: rows.length, totalPages, hasNext: number < totalPages };
  return { rows: rows.slice((number - 1) * pageSize, number * pageSize), pageInfo };
}

const twoDigits = (value: number) => String(value).padStart(2, "0");
const RULES = Array.from({ length: 101 }, (_, index) => ({
  id: `rule-${index}`,
  projectId: `project-${Math.floor(index / 5)}`,
}));
const REVIEWS = Array.from({ length: 21 }, (_, index) => ({
  id: `review-${index}`,
  projectId: `project-${index}`,
  status: "pending",
  requestedAt: `2026-10-${twoDigits(30 - index)}T00:00:00Z`,
  decisionCount: 1,
}));

let reviews = REVIEWS;
let harness: ReturnType<typeof createStoreHarness> | undefined;

function answer(request: StoreRequest): unknown {
  const { url } = request;
  if (url.pathname === "/api/knowledge") {
    const { rows, pageInfo } = page(url.searchParams.get("convention") ? RULES : [], request, 100);
    return { outcome: "knowledge", items: rows, pageInfo };
  }
  if (url.pathname === "/api/agent-review-requests") {
    const { rows, pageInfo } = page(url.searchParams.get("status") === "pending" ? reviews : [], request, 20);
    return { outcome: "agent_review_requests", requests: rows, pageInfo };
  }
  if (url.pathname === "/api/agent-review-pending") return { outcome: "agent_review_pending", projects: [] };
  return { outcome: "skipped", reason: "Not part of this test." };
}

afterEach(async () => {
  reviews = REVIEWS;
  await harness?.cleanup();
});

describe("a list the page counts from", () => {
  it("counts every project's conventions past the first hundred", async () => {
    harness = createStoreHarness(answer);
    const store = useKnowledgeStore();
    store.setConventionsActive(true);
    await eventually(() => expect(Object.keys(store.conventionCounts)).not.toHaveLength(0));
    expect(Object.values(store.conventionCounts).reduce((sum, count) => sum + count, 0)).toBe(101);
    expect(store.conventionCounts["project-20"]).toBe(1);
  });

  it("lists every open Agent review, newest first, past the first twenty", async () => {
    harness = createStoreHarness(answer);
    const store = useAgentReviewStore();
    store.setActive(true);
    await eventually(() => expect(store.openRequestsLoaded).toBe(true));
    expect(store.openRequests.map(({ id }) => id)).toEqual(REVIEWS.map(({ id }) => id));
  });

  it("knows a decision waits for the Agent in every project that has an open review", async () => {
    harness = createStoreHarness(answer);
    const store = useAttentionStore();
    store.setActive(true);
    await eventually(() => expect(store.openDecisionRequestAt.size).toBeGreaterThan(0));
    expect(store.openDecisionRequestAt.size).toBe(21);
  });

  it("lists a review once when a newer one moves it to the next page meanwhile", async () => {
    const newer = { ...REVIEWS[0]!, id: "review-new", projectId: "project-new", requestedAt: "2026-10-31T00:00:00Z" };
    harness = createStoreHarness((request) => {
      if (request.url.searchParams.get("page") === "2") reviews = [newer, ...REVIEWS];
      return answer(request);
    });
    const store = useAgentReviewStore();
    store.setActive(true);
    await eventually(() => expect(store.openRequestsLoaded).toBe(true));
    expect(store.openRequests.map(({ id }) => id)).toEqual(REVIEWS.map(({ id }) => id));
  });
});
